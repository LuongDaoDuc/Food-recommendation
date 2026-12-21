import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DataExportService, EXPORTED_MODELS, NOT_EXPORTED_MODELS } from './data-export.service';
import { HEALTH_SHARING_TEXT_VERSION } from './health-sharing';
import { HealthSharingService } from './health-sharing.service';

const USER = 'b0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-19T08:00:00.000Z');

describe('chapter 130: consent to share health data (U1)', () => {
  function setup(active: { id: string; grantedAt: Date } | null = null, open = active ? 1 : 0) {
    const tx = {
      healthSharingConsent: {
        findFirst: jest.fn(async () => active),
        updateMany: jest.fn(async () => ({ count: open })),
        create: jest.fn(async (_args: { data: Record<string, unknown> }) => ({})),
      },
      auditEvent: { create: jest.fn(async (_args: { data: Record<string, unknown> }) => ({})) },
    };
    const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)) };
    return { tx, prisma, service: new HealthSharingService(prisma as never) };
  }

  it('is off when there is no consent', async () => {
    await expect(setup().service.get(USER)).resolves.toEqual({ sharing: false, since: null, textVersion: HEALTH_SHARING_TEXT_VERSION });
  });

  it('records the text version, the time and an audit event', async () => {
    const { service, tx } = setup();
    await service.grant(USER, HEALTH_SHARING_TEXT_VERSION, NOW);
    expect(tx.healthSharingConsent.create.mock.calls[0][0].data).toMatchObject({
      userId: USER, textVersion: HEALTH_SHARING_TEXT_VERSION, grantedAt: NOW,
    });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({ eventType: 'privacy.health_sharing_granted', actorUserId: USER });
  });

  it('refuses a consent to another text than the current one', async () => {
    const { service, prisma } = setup();
    const error = await service.grant(USER, '2025-01-01').catch((e) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'consent_text_changed' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a second grant changes nothing; withdrawing twice is audited once', async () => {
    const again = setup({ id: 'c', grantedAt: NOW });
    await again.service.grant(USER, HEALTH_SHARING_TEXT_VERSION);
    expect(again.tx.healthSharingConsent.create).not.toHaveBeenCalled();
    await again.service.withdraw(USER, NOW);
    expect(again.tx.healthSharingConsent.updateMany).toHaveBeenCalledWith({ where: { userId: USER, withdrawnAt: null }, data: { withdrawnAt: NOW } });
    expect(again.tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({ eventType: 'privacy.health_sharing_withdrawn' });
    const none = setup();
    await none.service.withdraw(USER);
    expect(none.tx.auditEvent.create).not.toHaveBeenCalled();
  });
});

describe('chapter 130: download of my data (U8)', () => {
  it('every table that belongs to a person is either in the file or left out on purpose', () => {
    const models = Prisma.dmmf.datamodel.models.filter((model) => model.fields.some((field) => field.type === 'User')).map((model) => model.name);
    expect([...Object.keys(EXPORTED_MODELS), ...NOT_EXPORTED_MODELS].sort()).toEqual(models.sort());
  });

  function setup(account: Record<string, unknown> | null) {
    const read = (value: unknown) => jest.fn(async (_args: unknown) => value);
    const prisma = {
      user: { findUnique: read(account) },
      userProfile: { findUnique: read(null) }, healthProfile: { findUnique: read(null) },
      healthSharingConsent: { findMany: read([]) }, mealPlan: { findMany: read([]) }, recipeRating: { findMany: read([]) },
      userRecipeMark: { findMany: read([]) }, userRecipeNote: { findMany: read([]) }, recipeReport: { findMany: read([]) },
      supportTicket: { findMany: read([]) }, session: { findMany: read([]) },
      notification: { findMany: read([]) }, announcementRead: { findMany: read([]) }, planFeedback: { findMany: read([]) }, planShare: { findMany: read([]) },
      subscription: { findMany: read([]) }, planUsage: { findMany: read([]) }, payment: { findMany: read([]) }, sponsoredOptOut: { findUnique: read(null) }, emailPreference: { findUnique: read(null) },
      auditEvent: {
        findMany: read([
          { occurredAt: NOW, eventType: 'auth.login', outcome: 'success', actorUserId: USER, metadata: {} },
          { occurredAt: NOW, eventType: 'admin.health_viewed', outcome: 'success', actorUserId: 'admin-id', metadata: { reason: 'plan check' } },
        ]),
        create: jest.fn(async (_args: { data: Record<string, unknown> }) => ({})),
      },
      $transaction: jest.fn(async (all: Promise<unknown>[]) => Promise.all(all)),
    };
    return { prisma, service: new DataExportService(prisma as never) };
  }

  it('has every part, names the person "you", hides ids of administrators and asks for no secret', async () => {
    const { service, prisma } = setup({ id: USER, emailDisplay: 'A@example.com', emailNormalized: 'a@example.com', role: 'user' });
    const file = await service.export(USER, NOW);
    expect(Object.keys(file)).toEqual(expect.arrayContaining(Object.values(EXPORTED_MODELS)));
    expect(file).toMatchObject({ format: 1, exportedAt: NOW.toISOString(), account: { email: 'A@example.com' } });
    expect((file.accountActivity as Array<{ by: string }>).map((event) => event.by)).toEqual(['you', 'administrator']);
    expect(JSON.stringify(file)).not.toContain('admin-id');
    const asked = JSON.stringify([prisma.user.findUnique.mock.calls, prisma.session.findMany.mock.calls]);
    expect(asked).not.toMatch(/passwordHash|refreshTokenHash|authVersion/);
    expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({ eventType: 'privacy.data_exported', targetUserId: USER });
  });

  it('a deleted account gets 401', async () => {
    await expect(setup(null).service.export(USER)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
