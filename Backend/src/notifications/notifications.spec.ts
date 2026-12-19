import { ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { NotificationsController } from './notifications.controller';
import { MarkReadDto, PublishAnnouncementDto } from './dto/notification.dto';
import { MAX_ACTIVE_ANNOUNCEMENTS, MAX_ANNOUNCEMENT_DAYS, notifyInTx } from './notifications';
import { NotificationsService } from './notifications.service';
import { ACCESS_KEY } from '../auth/access';

const USER = 'b0000000-0000-4000-8000-000000000001';
const ADMIN = 'a0000000-0000-4000-8000-000000000001';
const REPORT = 'c0000000-0000-4000-8000-000000000001';
const TICKET = 'e0000000-0000-4000-8000-000000000001';
const ANN = 'f0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-20T08:00:00.000Z');

describe('chapter 133: notifications (U4) and announcements (A5)', () => {
  function setup(opts: { active?: number; announcement?: Record<string, unknown> | null } = {}) {
    const read = (value: unknown) => jest.fn(async (_a?: unknown) => value);
    const announcementRow = {
      id: ANN, titleEn: 'Maintenance', bodyEn: 'Down at 9', titleVi: 'Bảo trì', bodyVi: 'Tạm dừng lúc 9 giờ',
      createdBy: ADMIN, createdAt: NOW, expiresAt: new Date(NOW.getTime() + 86_400_000), withdrawnAt: null,
    };
    const tx = {
      announcement: {
        count: read(opts.active ?? 0),
        create: jest.fn(async (_a: { data: Record<string, unknown> }) => ({})),
        findUnique: read(opts.announcement === undefined ? announcementRow : opts.announcement),
        update: jest.fn(async (_a: unknown) => ({})),
      },
      auditEvent: { create: jest.fn(async (_a: { data: Record<string, unknown> }) => ({})) },
    };
    const prisma = {
      notification: {
        count: read(2),
        findMany: read([
          { id: 'n1', userId: USER, kind: 'report_closed', refId: REPORT, createdAt: NOW, readAt: null },
          { id: 'n2', userId: USER, kind: 'support_answered', refId: TICKET, createdAt: NOW, readAt: NOW },
        ]),
        updateMany: jest.fn(async (_a: unknown) => ({ count: 1 })),
      },
      announcement: {
        ...tx.announcement,
        findMany: read([{ ...announcementRow, reads: [] }]),
      },
      announcementRead: { createMany: jest.fn(async (_a: { data: unknown[]; skipDuplicates: boolean }) => ({ count: 1 })) },
      recipeReport: {
        findMany: read([{ id: REPORT, recipeId: 42, recipeName: 'Soup', status: 'resolved', recipeHidden: true }]),
      },
      supportTicket: { findMany: read([{ id: TICKET, subject: 'Plan too salty' }]) },
      auditEvent: tx.auditEvent,
      $transaction: jest.fn(async (arg: unknown) => (typeof arg === 'function' ? (arg as (t: typeof tx) => unknown)(tx) : Promise.all(arg as unknown[]))),
    };
    return { service: new NotificationsService(prisma as never), prisma, tx };
  }

  it('is for accounts only: guests have no bell', () => {
    expect(Reflect.getMetadata(ACCESS_KEY, NotificationsController)).toEqual(['user']);
  });

  it('notices are added only for accounts, in the caller’s transaction', async () => {
    const tx = { notification: { createMany: jest.fn(async (_a: { data: unknown[] }) => ({ count: 1 })) } };
    expect(await notifyInTx(tx as never, 'report_closed', [{ userId: null, refId: REPORT }], NOW)).toBe(0);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
    expect(await notifyInTx(tx as never, 'support_answered', [{ userId: USER, refId: TICKET }, { userId: null, refId: REPORT }], NOW)).toBe(1);
    expect(tx.notification.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ userId: USER, refId: TICKET })]);
  });

  it('the list tells what each notice is about, from the person’s own rows only', async () => {
    const { service, prisma } = setup();
    const list = await service.list(USER, {}, NOW);
    expect(list.items[0]).toMatchObject({ kind: 'report_closed', title: 'Soup', recipeId: 42, outcome: 'resolved', recipeHidden: true, read: false });
    expect(list.items[1]).toMatchObject({ kind: 'support_answered', title: 'Plan too salty', recipeId: null, outcome: null, read: true });
    expect(prisma.recipeReport.findMany.mock.calls[0][0]).toMatchObject({ where: { userId: USER } });
    expect(prisma.supportTicket.findMany.mock.calls[0][0]).toMatchObject({ where: { userId: USER } });
    expect(list.announcements).toEqual([expect.objectContaining({ id: ANN, titleVi: 'Bảo trì', read: false })]);
    expect(JSON.stringify(list)).not.toContain(ADMIN);
  });

  it('marking read touches only the person’s own notices', async () => {
    const { service, prisma } = setup();
    await service.markRead(USER, { notificationIds: ['n1', 'n1'], announcementIds: [ANN] }, NOW);
    expect(prisma.notification.updateMany.mock.calls[0][0]).toEqual({ where: { id: { in: ['n1'] }, userId: USER, readAt: null }, data: { readAt: NOW } });
    expect(prisma.announcementRead.createMany.mock.calls[0][0]).toMatchObject({ skipDuplicates: true });
  });

  it('publishing needs room, sets the expiry and writes the reason to the audit log', async () => {
    const { service, tx } = setup();
    await service.publish(ADMIN, { titleEn: 'Maintenance', bodyEn: 'Down at 9', titleVi: 'Bảo trì', bodyVi: 'Tạm dừng', days: 3, reason: 'Server move' }, NOW);
    expect(tx.announcement.create.mock.calls[0][0].data).toMatchObject({ createdBy: ADMIN, expiresAt: new Date(NOW.getTime() + 3 * 86_400_000) });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'admin.announcement_published', targetUserId: null, metadata: { reason: 'Server move', days: 3 },
    });
    const full = await setup({ active: MAX_ACTIVE_ANNOUNCEMENTS }).service
      .publish(ADMIN, { titleEn: 'aaa', bodyEn: 'bbbbb', titleVi: 'ccc', bodyVi: 'ddddd', days: 1, reason: 'why' }, NOW).catch((e) => e);
    expect(full).toBeInstanceOf(ConflictException);
    expect(full.getResponse().code).toBe('too_many_announcements');
  });

  it('withdrawing: only a shown announcement; unknown is not found', async () => {
    const { service, tx } = setup();
    await service.withdraw(ADMIN, ANN, 'Done early', NOW);
    expect(tx.announcement.update.mock.calls[0][0]).toEqual({ where: { id: ANN }, data: { withdrawnAt: NOW } });
    const gone = await setup({ announcement: { withdrawnAt: NOW, expiresAt: NOW } }).service.withdraw(ADMIN, ANN, 'again', NOW).catch((e) => e);
    expect(gone.getResponse().code).toBe('announcement_not_active');
    const missing = await setup({ announcement: null }).service.withdraw(ADMIN, ANN, 'x x x', NOW).catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundException);
  });

  it('validation: both languages, 1 to 30 days, a reason; at most 100 ids', () => {
    const ok = { titleEn: 'Maintenance', bodyEn: 'Down at 9', titleVi: 'Bảo trì', bodyVi: 'Tạm dừng', days: 3, reason: 'Server move' };
    const errors = (body: object) => validateSync(plainToInstance(PublishAnnouncementDto, body)).map((e) => e.property);
    expect(errors(ok)).toEqual([]);
    expect(errors({ ...ok, titleVi: '  ' })).toEqual(['titleVi']);
    expect(errors({ ...ok, days: MAX_ANNOUNCEMENT_DAYS + 1 })).toEqual(['days']);
    expect(errors({ ...ok, days: 0 })).toEqual(['days']);
    expect(errors({ ...ok, reason: '' })).toEqual(['reason']);
    const ids = (n: number) => Array.from({ length: n }, () => REPORT);
    expect(validateSync(plainToInstance(MarkReadDto, { notificationIds: ids(101) })).map((e) => e.property)).toEqual(['notificationIds']);
    expect(validateSync(plainToInstance(MarkReadDto, { notificationIds: ['nope'] })).map((e) => e.property)).toEqual(['notificationIds']);
  });
});
