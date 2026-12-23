import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminService, premiumLeft, statusWhere } from './admin.service';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const OTHER_ADMIN = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-25T12:00:00.000Z');

function row(id: string, role: string, isActive = true) {
  return {
    id, emailNormalized: `${id.slice(0, 4)}@example.com`, emailDisplay: null, role, isActive,
    emailVerifiedAt: NOW, lockedUntil: null, createdAt: NOW, lastLoginAt: null, _count: { sessions: 2 }, subscriptions: [],
  };
}

function setup(users: Record<string, { role: string; isActive: boolean; emailVerifiedAt?: Date | null }>, activeAdminsOtherThanTarget = 1) {
  const tx = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        users[where.id] ? { id: where.id, emailVerifiedAt: NOW, ...users[where.id] } : null),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(activeAdminsOtherThanTarget),
    },
    session: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: Prisma.TransactionClient) => Promise<unknown>, opts?: unknown) => {
      expect(opts).toEqual({ isolationLevel: 'Serializable' });
      return fn(tx as never);
    }),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        users[where.id] ? row(where.id, users[where.id].role, users[where.id].isActive) : null),
    },
  };
  return { tx, prisma, service: new AdminService(prisma as unknown as PrismaService) };
}

describe('AdminService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  it('disabling bumps auth_version, revokes every session and audits the reason', async () => {
    const { tx, service } = setup({ [USER]: { role: 'user', isActive: true } });
    await service.setStatus(ADMIN, USER, false, 'spam reports');

    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: USER },
      data: { isActive: false, authVersion: { increment: 1 } },
    });
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { userId: USER, revokedAt: null },
      data: { revokedAt: NOW, revokeReason: 'account_disabled' },
    });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      actorUserId: ADMIN, targetUserId: USER, eventType: 'admin.user_disabled', outcome: 'success',
      metadata: { reason: 'spam reports', sessionsRevoked: 2 },
    });
  });

  it('re-enabling does not revoke sessions', async () => {
    const { tx, service } = setup({ [USER]: { role: 'user', isActive: false } });
    await service.setStatus(ADMIN, USER, true, 'appeal accepted');
    expect(tx.user.update.mock.calls[0][0].data).toEqual({ isActive: true });
    expect(tx.session.updateMany).not.toHaveBeenCalled();
    expect(tx.auditEvent.create.mock.calls[0][0].data.eventType).toBe('admin.user_enabled');
  });

  it('a no-op change writes nothing', async () => {
    const { tx, service } = setup({ [USER]: { role: 'user', isActive: true } });
    await service.setStatus(ADMIN, USER, true, 'nothing to do');
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it('role change revokes sessions with role_changed', async () => {
    const { tx, service } = setup({ [USER]: { role: 'user', isActive: true } });
    await service.setRole(ADMIN, USER, 'admin', 'new moderator');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: USER }, data: { role: 'admin', authVersion: { increment: 1 } },
    });
    expect(tx.session.updateMany.mock.calls[0][0].data.revokeReason).toBe('role_changed');
    expect(tx.auditEvent.create.mock.calls[0][0].data.metadata).toMatchObject({ from: 'user', to: 'admin' });
  });

  it.each([
    ['disable own account', (s: AdminService) => s.setStatus(ADMIN, ADMIN, false, 'oops')],
    ['remove own admin role', (s: AdminService) => s.setRole(ADMIN, ADMIN, 'user', 'oops')],
  ])('refuses to %s', async (_label, act) => {
    const { tx, service } = setup({ [ADMIN]: { role: 'admin', isActive: true } });
    await expect(act(service)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it.each([
    ['disable', (s: AdminService) => s.setStatus(ADMIN, OTHER_ADMIN, false, 'leaving')],
    ['demote', (s: AdminService) => s.setRole(ADMIN, OTHER_ADMIN, 'user', 'leaving')],
  ])('refuses to %s the last admin who can sign in', async (_label, act) => {
    const { tx, service } = setup({ [OTHER_ADMIN]: { role: 'admin', isActive: true } }, 0);
    await expect(act(service)).rejects.toThrow('last admin who can sign in');
    expect(tx.user.count).toHaveBeenCalledWith({
      where: { role: 'admin', isActive: true, emailVerifiedAt: { not: null }, id: { not: OTHER_ADMIN } },
    });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it.each([
    ['disabled', { isActive: false }, 'account_disabled'],
    ['unverified', { isActive: true, emailVerifiedAt: null }, 'not_verified'],
  ])('does not make a(n) %s account an admin (409 admin_ineligible)', async (_label, state, reason) => {
    const { tx, service } = setup({ [USER]: { role: 'user', ...state } });
    const error = await service.setRole(ADMIN, USER, 'admin', 'new moderator').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'admin_ineligible', details: { reason },
    });
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.session.updateMany).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it('an admin who cannot sign in can still be demoted', async () => {
    const { tx, service } = setup({ [OTHER_ADMIN]: { role: 'admin', isActive: false, emailVerifiedAt: null } });
    await service.setRole(ADMIN, OTHER_ADMIN, 'user', 'cleanup');
    expect(tx.user.update.mock.calls[0][0].data).toMatchObject({ role: 'user' });
  });

  it('reports a lock only while it lasts', async () => {
    const { service, prisma } = setup({});
    const at = (ms: number) => ({ ...row(USER, 'user'), lockedUntil: new Date(NOW.getTime() + ms) });
    prisma.user.findUnique.mockResolvedValueOnce(at(1000) as never);
    expect((await service.getUser(USER)).lockedUntil).toBe(new Date(NOW.getTime() + 1000).toISOString());
    for (const ms of [0, -1000]) {
      prisma.user.findUnique.mockResolvedValueOnce(at(ms) as never);
      expect((await service.getUser(USER)).lockedUntil).toBeNull();
    }
  });

  it('status groups: the first of disabled, locked, unverified, active', () => {
    const notLocked = { OR: [{ lockedUntil: null }, { lockedUntil: { lte: NOW } }] };
    expect(statusWhere('disabled', NOW)).toEqual({ isActive: false });
    expect(statusWhere('locked', NOW)).toEqual({ isActive: true, lockedUntil: { gt: NOW } });
    expect(statusWhere('unverified', NOW)).toEqual({ isActive: true, emailVerifiedAt: null, ...notLocked });
    expect(statusWhere('active', NOW)).toEqual({ isActive: true, emailVerifiedAt: { not: null }, ...notLocked });
  });

  it('audit events: pages, total and the e-mail of actor and target', async () => {
    const event = {
      id: USER, occurredAt: NOW, eventType: 'admin.user_disabled', outcome: 'success',
      actorUserId: ADMIN, targetUserId: null, metadata: { reason: 'spam' },
      actorUser: { emailDisplay: 'Boss@Example.com', emailNormalized: 'boss@example.com' }, targetUser: null,
    };
    const auditEvent = { count: jest.fn().mockResolvedValue(41), findMany: jest.fn().mockResolvedValue([event]) };
    const prisma = { auditEvent, $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)) };
    const service = new AdminService(prisma as unknown as PrismaService);

    const page = await service.auditEvents({ page: 3, limit: 20, type: 'admin.', userId: ADMIN });
    const where = { OR: [{ actorUserId: ADMIN }, { targetUserId: ADMIN }], eventType: { startsWith: 'admin.' } };
    expect(auditEvent.count).toHaveBeenCalledWith({ where });
    expect(auditEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where, skip: 40, take: 20, orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
    }));
    expect(page).toEqual({
      page: 3, limit: 20, total: 41,
      items: [{
        id: USER, occurredAt: NOW.toISOString(), eventType: 'admin.user_disabled', outcome: 'success',
        actorUserId: ADMIN, targetUserId: null, metadata: { reason: 'spam' },
        actorEmail: 'Boss@Example.com', targetEmail: null,
      }],
    });
  });

  it('unlock clears the lock and the counter; revoke-sessions uses admin_revoke', async () => {
    const { tx, service } = setup({ [USER]: { role: 'user', isActive: true } });
    await service.unlock(ADMIN, USER, 'phone call');
    expect(tx.user.update.mock.calls[0][0].data).toEqual({ lockedUntil: null, failedLoginCount: 0 });
    await service.revokeSessions(ADMIN, USER, 'lost phone');
    expect(tx.session.updateMany.mock.calls[0][0].data.revokeReason).toBe('admin_revoke');
  });

  it('unknown users give 404; serialization failures give 409', async () => {
    const { service, prisma } = setup({});
    await expect(service.setStatus(ADMIN, USER, false, 'x x x')).rejects.toBeInstanceOf(NotFoundException);
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: '6.19.3' }),
    );
    await expect(service.unlock(ADMIN, USER, 'x x x')).rejects.toThrow('retry');
  });

  it('admin user rows expose account fields only', async () => {
    const { service } = setup({ [USER]: { role: 'user', isActive: true } });
    const dto = await service.getUser(USER);
    expect(Object.keys(dto).sort()).toEqual(
      ['activeSessions', 'createdAt', 'email', 'emailVerified', 'id', 'isActive', 'lastLoginAt', 'lockedUntil', 'premium', 'role', 'sharesHealth', 'tier'],
    );
    expect(dto.premium).toBeNull();
  });

  it('ch.171: says until when Premium lasts and the unused part of the paid periods', () => {
    const now = new Date('2026-12-29T00:00:00Z');
    const month = { startsAt: new Date('2026-12-01T00:00:00Z'), endsAt: new Date('2027-01-01T00:00:00Z'), payments: [{ amountVnd: 49000 }] };
    const ahead = { startsAt: month.endsAt, endsAt: new Date('2027-02-01T00:00:00Z'), payments: [{ amountVnd: 49000 }] };
    const given = { startsAt: ahead.endsAt, endsAt: new Date('2027-03-01T00:00:00Z'), payments: [] };
    // 3 of 31 days unused (4,741) + the period bought ahead in full (49,000); the period given by a script has no payment.
    expect(premiumLeft([month, ahead, given], now)).toEqual({ until: '2027-03-01T00:00:00.000Z', refundableVnd: 4741 + 49000 });
    expect(premiumLeft([], now)).toBeNull();
  });
});
