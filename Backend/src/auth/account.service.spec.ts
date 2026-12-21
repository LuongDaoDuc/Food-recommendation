import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AccountService } from './account.service';
import { PasswordHasher } from './password-hasher.service';

const NOW = new Date('2026-11-26T12:00:00.000Z');
const UID = 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2';
const SID = '6f0b3c1e-2d4a-4b8c-9e7f-1a2b3c4d5e6f';
const OTHER = '0d3a7f52-8c41-4b6e-a0f9-3e5d2c1b4a98';
const principal = { id: UID, role: 'user', sessionId: SID };

describe('AccountService (devices + account deletion)', () => {
  let tx: Record<string, Record<string, jest.Mock>>;
  let prisma: Record<string, unknown> & { $transaction: jest.Mock };
  let hasher: { verify: jest.Mock };
  let service: AccountService;
  const calls: string[] = [];

  beforeEach(() => {
    calls.length = 0;
    const track = (name: string, value: unknown) => jest.fn(async () => { calls.push(name); return value; });
    tx = {
      session: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), count: jest.fn().mockResolvedValue(3) },
      user: {
        findFirst: jest.fn().mockResolvedValue({ role: 'user', isActive: true }),
        count: jest.fn().mockResolvedValue(0),
        delete: track('user.delete', {}),
      },
      mealPlan: { count: jest.fn().mockResolvedValue(2) },
      payment: { findFirst: jest.fn().mockResolvedValue(null) },
      recipeRating: { count: jest.fn().mockResolvedValue(5) },
      healthProfile: { count: jest.fn().mockResolvedValue(1) },
      emailVerificationToken: { deleteMany: track('emailVerificationToken.deleteMany', { count: 1 }) },
      passwordResetToken: { deleteMany: track('passwordResetToken.deleteMany', { count: 0 }) },
      emailOutbox: { deleteMany: track('emailOutbox.deleteMany', { count: 1 }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma = {
      $transaction: jest.fn((cb: (t: Prisma.TransactionClient) => Promise<unknown>) => cb(tx as never)),
      session: {
        findMany: jest.fn().mockResolvedValue([
          { id: SID, deviceLabel: 'Chrome · Windows', createdAt: NOW, lastUsedAt: NOW, absoluteExpiresAt: NOW },
          { id: OTHER, deviceLabel: null, createdAt: NOW, lastUsedAt: NOW, absoluteExpiresAt: NOW },
        ]),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ passwordHash: 'stored-hash', lockedUntil: null }),
        update: jest.fn().mockResolvedValue({ failedLoginCount: 1 }),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    hasher = { verify: jest.fn().mockResolvedValue(true) };
    service = new AccountService(prisma as unknown as PrismaService, hasher as unknown as PasswordHasher);
  });

  it('lists only active sessions of the caller and marks the current one', async () => {
    const items = await service.listSessions(principal, NOW);
    const query = (prisma.session as { findMany: jest.Mock }).findMany.mock.calls[0][0];
    expect(query.where).toEqual({ userId: UID, revokedAt: null, absoluteExpiresAt: { gt: NOW } });
    expect(query.select).not.toHaveProperty('refreshTokenHash');
    expect(items.map((i) => [i.id, i.current])).toEqual([[SID, true], [OTHER, false]]);
    expect(items[0].deviceLabel).toBe('Chrome · Windows');
  });

  it('revokes another session of the caller with user_revoke and audits it', async () => {
    await service.revokeSession(principal, OTHER, NOW);
    const update = tx.session.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: OTHER, userId: UID, revokedAt: null, absoluteExpiresAt: { gt: NOW } });
    expect(update.data).toEqual({ revokedAt: NOW, revokeReason: 'user_revoke' });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'auth.session_revoked', sessionId: SID, metadata: { revokedSessionId: OTHER },
    });
  });

  it('refuses the current session (400) and unknown or foreign sessions (404)', async () => {
    await expect(service.revokeSession(principal, SID.toUpperCase(), NOW)).rejects.toMatchObject({
      response: { code: 'current_session' },
    });
    expect(tx.session.updateMany).not.toHaveBeenCalled();

    tx.session.updateMany.mockResolvedValueOnce({ count: 0 });
    const error = await service.revokeSession(principal, OTHER, NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'session_not_found' });
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it('revoke-others keeps the current session', async () => {
    tx.session.updateMany.mockResolvedValueOnce({ count: 2 });
    await expect(service.revokeOtherSessions(principal, NOW)).resolves.toBe(2);
    expect(tx.session.updateMany.mock.calls[0][0].where).toEqual({
      userId: UID, revokedAt: null, id: { not: SID },
    });
  });

  it('deletes the account: tokens before outbox before user, audit without identifiers', async () => {
    const summary = await service.deleteAccount(principal, 'correct horse battery');
    expect(summary).toEqual({ mealPlans: 2, ratings: 5, sessions: 3 });
    expect(calls).toEqual([
      'emailVerificationToken.deleteMany',
      'passwordResetToken.deleteMany',
      'emailOutbox.deleteMany',
      'user.delete',
    ]);
    expect(tx.user.findFirst.mock.calls[0][0].where).toEqual({ id: UID, passwordHash: 'stored-hash' });
    const audit = tx.auditEvent.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      eventType: 'auth.account_deleted', outcome: 'success',
      actorUserId: null, targetUserId: null, sessionId: null,
      metadata: { role: 'user', mealPlans: 2, ratings: 5, sessions: 3, healthProfile: true },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain(UID);
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({ isolationLevel: 'Serializable' });
  });

  it('wrong password: 400 invalid_current_password, counted and audited, nothing deleted', async () => {
    hasher.verify.mockResolvedValueOnce(false);
    const error = await service.deleteAccount(principal, 'wrong').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'invalid_current_password' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect((prisma.user as { update: jest.Mock }).update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { failedLoginCount: { increment: 1 } } }),
    );
    expect((prisma.auditEvent as { create: jest.Mock }).create.mock.calls[0][0].data).toMatchObject({
      eventType: 'auth.account_delete', outcome: 'failure', targetUserId: UID,
    });
  });

  it('the 5th wrong password locks; while locked even the right one gets the same 400', async () => {
    const user = prisma.user as { findUnique: jest.Mock; update: jest.Mock };
    const audits = () => (prisma.auditEvent as { create: jest.Mock }).create.mock.calls.map((c) => c[0].data);
    hasher.verify.mockResolvedValueOnce(false);
    user.update.mockResolvedValueOnce({ failedLoginCount: 5 });
    await service.deleteAccount(principal, 'wrong').catch(() => undefined);
    expect(user.update.mock.calls[1][0].data).toEqual({ failedLoginCount: 0, lockedUntil: expect.any(Date) });
    expect(audits()[0]).toMatchObject({ eventType: 'auth.account_locked', metadata: { source: 'auth.account_delete' } });

    user.update.mockClear();
    user.findUnique.mockResolvedValueOnce({ passwordHash: 'stored-hash', lockedUntil: new Date(Date.now() + 60_000) });
    const error = await service.deleteAccount(principal, 'right').catch((e: unknown) => e);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'invalid_current_password' });
    expect(user.update).not.toHaveBeenCalled(); // the lock is not extended
    expect(audits().at(-1)).toMatchObject({ eventType: 'auth.account_delete', outcome: 'blocked' });
    expect(prisma.$transaction).not.toHaveBeenCalled();

    user.findUnique.mockResolvedValueOnce({ passwordHash: 'stored-hash', lockedUntil: new Date(Date.now() - 1) });
    await expect(service.deleteAccount(principal, 'right')).resolves.toBeDefined();
  });

  it('the last admin who can sign in cannot delete itself (409 last_admin)', async () => {
    tx.user.findFirst.mockResolvedValueOnce({ role: 'admin', isActive: true });
    tx.user.count.mockResolvedValueOnce(0);
    const error = await service.deleteAccount({ ...principal, role: 'admin' }, 'pw').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'last_admin' });
    // An unverified admin cannot sign in, so it does not count.
    expect(tx.user.count).toHaveBeenCalledWith({
      where: { role: 'admin', isActive: true, emailVerifiedAt: { not: null }, id: { not: UID } },
    });
    expect(tx.user.delete).not.toHaveBeenCalled();

    tx.user.findFirst.mockResolvedValueOnce({ role: 'admin', isActive: true });
    tx.user.count.mockResolvedValueOnce(1);
    await expect(service.deleteAccount({ ...principal, role: 'admin' }, 'pw')).resolves.toBeDefined();
  });

  it('a password changed in between gives 401 session_invalid; serialization failure gives 409', async () => {
    tx.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.deleteAccount(principal, 'pw')).rejects.toMatchObject({
      response: { code: 'session_invalid' },
    });
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' }),
    );
    await expect(service.deleteAccount(principal, 'pw')).rejects.toMatchObject({
      response: { code: 'concurrent_change' },
    });
  });

  it('ch.158: refuses while a payment is still open at VNPay, so it cannot be paid with nobody to get Premium', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    (tx.payment as { findFirst: jest.Mock }).findFirst.mockResolvedValueOnce({ expiresAt });
    await expect(service.deleteAccount(principal, 'pw')).rejects.toMatchObject({
      response: { code: 'account_delete_payment_pending', details: { expiresAt: expiresAt.toISOString() } },
    });
    expect(tx.user.delete).not.toHaveBeenCalled();
    const query = (tx.payment as { findFirst: jest.Mock }).findFirst.mock.calls[0][0];
    expect(query.where).toMatchObject({ userId: UID, status: 'pending' });
  });
});
