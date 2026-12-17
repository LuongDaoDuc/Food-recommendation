import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { validateEnvironment } from '../config/environment.validation';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuthService,
  PASSWORD_RESET_TTL_MS,
  RESEND_COOLDOWN_MS,
} from './auth.service';
import { VerificationEmailMessage } from './email-verification-outbox';
import { AuditCleanupService } from './audit-cleanup.service';
import { GuestCleanupService } from './guest-cleanup.service';
import { DAY_MS, GuestSessionService } from './guest-session.service';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';

const NOW = new Date('2026-11-26T08:00:00.000Z');
const UID = 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2';
const GID = '6f0b3c1e-2d4a-4b8c-9e7f-1a2b3c4d5e6f';
const sha = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());
const RESET_GENERIC = 'If the address belongs to an active account, check it for a password reset link.';

function makeTx() {
  return {
    $queryRaw: jest.fn(),
    session: { create: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    user: {
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
    passwordResetToken: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
  };
}

describe('chapter 35: forgot/reset/change password', () => {
  let tx: ReturnType<typeof makeTx>;
  let prisma: { $transaction: jest.Mock; user: { findUnique: jest.Mock; update: jest.Mock }; auditEvent: { create: jest.Mock } };
  let hasher: { verify: jest.Mock; hash: jest.Mock };
  let outbox: { ensureAvailable: jest.Mock; enqueueVerification: jest.Mock; enqueuePasswordReset: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    tx = makeTx();
    prisma = {
      $transaction: jest.fn((cb: (t: unknown) => Promise<unknown>) => cb(tx)),
      user: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({ failedLoginCount: 1 }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    hasher = { verify: jest.fn().mockResolvedValue(true), hash: jest.fn().mockResolvedValue('$argon2id$new') };
    outbox = {
      ensureAvailable: jest.fn(),
      enqueueVerification: jest.fn(),
      enqueuePasswordReset: jest.fn().mockResolvedValue(undefined),
    };
    const jwt = {
      assertConfigured: jest.fn(),
      createAccessToken: jest.fn(() => ({ token: 'access', expiresIn: 900, expiresAt: new Date(NOW.getTime() + 900_000) })),
    };
    service = new AuthService(
      prisma as unknown as PrismaService,
      hasher as unknown as PasswordHasher,
      jwt as unknown as JwtTokenService,
      outbox as never,
    );
  });

  afterEach(() => jest.useRealTimers());

  describe('forgotPassword', () => {
    beforeEach(() => {
      tx.user.findUnique.mockResolvedValue({ id: UID, emailDisplay: 'Alice@Example.com', isActive: true, emailVerifiedAt: NOW });
    });

    it('revokes older tokens and stores only the digest of a 30-minute token', async () => {
      const result = await service.forgotPassword(' ALICE@example.com ');

      expect(result.message).toBe(RESET_GENERIC);
      expect(tx.passwordResetToken.updateMany).toHaveBeenCalledWith({
        where: { userId: UID, consumedAt: null, revokedAt: null },
        data: { revokedAt: NOW },
      });
      const message = outbox.enqueuePasswordReset.mock.calls[0][1] as VerificationEmailMessage;
      const stored = tx.passwordResetToken.create.mock.calls[0][0].data;
      expect(Buffer.from(stored.tokenHash)).toEqual(Buffer.from(sha(message.rawToken)));
      expect(stored.createdAt).toEqual(NOW);
      expect(stored.expiresAt.getTime() - NOW.getTime()).toBe(PASSWORD_RESET_TTL_MS);
      expect(PASSWORD_RESET_TTL_MS).toBe(30 * 60 * 1000);
    });

    it('passes the language of the page on to the e-mail (ch.95)', async () => {
      await service.forgotPassword('alice@example.com', 'vi');
      const message = outbox.enqueuePasswordReset.mock.calls[0][1] as VerificationEmailMessage;
      expect(message.language).toBe('vi');
    });

    it.each([
      ['unknown address', null],
      ['unverified account', { id: UID, emailDisplay: null, isActive: true, emailVerifiedAt: null }],
      ['disabled account', { id: UID, emailDisplay: null, isActive: false, emailVerifiedAt: NOW }],
    ])('answers the same and sends nothing for an %s', async (_label, found) => {
      tx.user.findUnique.mockResolvedValue(found);
      expect((await service.forgotPassword('a@b.co')).message).toBe(RESET_GENERIC);
      expect(outbox.enqueuePasswordReset).not.toHaveBeenCalled();
    });

    it('applies the 60 s cooldown silently', async () => {
      tx.passwordResetToken.findFirst.mockResolvedValue({ createdAt: new Date(NOW.getTime() - RESEND_COOLDOWN_MS + 1000) });
      expect((await service.forgotPassword('a@b.co')).message).toBe(RESET_GENERIC);
      expect(outbox.enqueuePasswordReset).not.toHaveBeenCalled();
    });

    it('fails closed (503) without e-mail delivery', async () => {
      outbox.ensureAvailable.mockImplementation(() => {
        throw new ServiceUnavailableException();
      });
      await expect(service.forgotPassword('a@b.co')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('resetPassword', () => {
    const TOKEN = 'r'.repeat(43);

    beforeEach(() => {
      tx.passwordResetToken.findUnique.mockResolvedValue({ id: 't1', userId: UID, user: { isActive: true } });
    });

    it('consumes the token, sets the hash, unlocks, bumps auth_version and revokes every session', async () => {
      await service.resetPassword(TOKEN, 'new password 123');

      expect(Buffer.from(tx.passwordResetToken.findUnique.mock.calls[0][0].where.tokenHash)).toEqual(Buffer.from(sha(TOKEN)));
      expect(tx.passwordResetToken.updateMany.mock.calls[0][0]).toEqual({
        where: { id: 't1', consumedAt: null, revokedAt: null, expiresAt: { gt: NOW } },
        data: { consumedAt: NOW },
      });
      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: UID },
        data: {
          passwordHash: '$argon2id$new', passwordChangedAt: NOW, authVersion: { increment: 1 },
          failedLoginCount: 0, lockedUntil: null,
        },
      });
      expect(tx.session.updateMany).toHaveBeenCalledWith({
        where: { userId: UID, revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'password_reset' },
      });
      expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
        eventType: 'auth.password_reset', metadata: { sessionsRevoked: 2 },
      });
    });

    it.each([
      ['unknown', () => tx.passwordResetToken.findUnique.mockResolvedValue(null)],
      ['used, revoked or expired', () => tx.passwordResetToken.updateMany.mockResolvedValueOnce({ count: 0 })],
      ['of a disabled account', () =>
        tx.passwordResetToken.findUnique.mockResolvedValue({ id: 't1', userId: UID, user: { isActive: false } })],
    ])('rejects a token that is %s with 400 and changes nothing', async (_label, arrange) => {
      arrange();
      await expect(service.resetPassword(TOKEN, 'new password 123')).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.user.update).not.toHaveBeenCalled();
      expect(tx.session.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    const principal = { id: UID, sessionId: GID };

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue({ passwordHash: '$argon2id$old', lockedUntil: null });
    });

    it('swaps the hash, bumps auth_version and revokes every session (password_change)', async () => {
      await service.changePassword(principal, 'old password 123', 'new password 123');

      expect(tx.user.updateMany).toHaveBeenCalledWith({
        where: { id: UID, passwordHash: '$argon2id$old' },
        data: {
          passwordHash: '$argon2id$new', passwordChangedAt: NOW, authVersion: { increment: 1 }, failedLoginCount: 0,
        },
      });
      expect(tx.session.updateMany).toHaveBeenCalledWith({
        where: { userId: UID, revokedAt: null },
        data: { revokedAt: NOW, revokeReason: 'password_change' },
      });
    });

    it('rejects a wrong current password with 400 invalid_current_password and audits the failure', async () => {
      hasher.verify.mockResolvedValue(false);
      const error = await service.changePassword(principal, 'wrong', 'new password 123').catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'invalid_current_password' });
      expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({
        eventType: 'auth.password_change', outcome: 'failure',
      });
      expect(tx.user.updateMany).not.toHaveBeenCalled();
    });

    it('wrong passwords count toward the lockout; a locked account is refused with the right one', async () => {
      hasher.verify.mockResolvedValueOnce(false);
      prisma.user.update.mockResolvedValueOnce({ failedLoginCount: 5 });
      await service.changePassword(principal, 'wrong', 'new password 123').catch(() => undefined);
      expect(prisma.user.update.mock.calls.map((c) => c[0].data)).toEqual([
        { failedLoginCount: { increment: 1 } },
        { failedLoginCount: 0, lockedUntil: new Date(NOW.getTime() + 15 * 60_000) },
      ]);

      prisma.user.update.mockClear();
      prisma.user.findUnique.mockResolvedValue({
        passwordHash: '$argon2id$old', lockedUntil: new Date(NOW.getTime() + 1000),
      });
      const error = await service.changePassword(principal, 'old password 123', 'new password 123').catch((e) => e);
      expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'invalid_current_password' });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(tx.user.updateMany).not.toHaveBeenCalled();
      expect(prisma.auditEvent.create.mock.calls.at(-1)![0].data).toMatchObject({
        eventType: 'auth.password_change', outcome: 'blocked', metadata: { reason: 'locked' },
      });
    });

    it('rejects an unchanged password', async () => {
      const error = await service.changePassword(principal, 'same password 1', 'same password 1').catch((e) => e);
      expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'password_unchanged' });
    });
  });
});

describe('GUEST_RETENTION_DAYS validation', () => {
  it('defaults to 7 and accepts 0–365 integers only', () => {
    expect(validateEnvironment({}).GUEST_RETENTION_DAYS).toBe(7);
    expect(validateEnvironment({ GUEST_RETENTION_DAYS: '30' }).GUEST_RETENTION_DAYS).toBe(30);
    for (const bad of ['-1', '366', '1.5', 'abc']) {
      expect(() => validateEnvironment({ GUEST_RETENTION_DAYS: bad })).toThrow('GUEST_RETENTION_DAYS');
    }
  });
});

describe('audit retention (chapter 77)', () => {
  it('AUDIT_RETENTION_DAYS defaults to 180 and accepts 30–3650 integers only', () => {
    expect(validateEnvironment({}).AUDIT_RETENTION_DAYS).toBe(180);
    expect(validateEnvironment({ AUDIT_RETENTION_DAYS: '365' }).AUDIT_RETENTION_DAYS).toBe(365);
    for (const bad of ['', '0', '29', '3651', '90.5', 'abc']) {
      expect(() => validateEnvironment({ AUDIT_RETENTION_DAYS: bad })).toThrow('AUDIT_RETENTION_DAYS');
    }
  });

  it('deletes only older events and never throws', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 4 });
    const config = { get: (_key: string, fallback: unknown) => fallback };
    const cleanup = new AuditCleanupService({ auditEvent: { deleteMany } } as never, config as never);
    expect(await cleanup.runOnce(NOW)).toBe(4);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { occurredAt: { lt: new Date(NOW.getTime() - 180 * DAY_MS) } },
    });
    deleteMany.mockRejectedValueOnce(new Error('db down'));
    await expect(cleanup.runOnce(NOW)).resolves.toBe(0);
  });
});

describe('guest retention cleanup', () => {
  it('deletes guest sessions expired more than GUEST_RETENTION_DAYS ago', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 3 });
    const guests = new GuestSessionService({ guestSession: { deleteMany } } as unknown as PrismaService);
    const config = { get: jest.fn(() => 30) };
    const cleanup = new GuestCleanupService(guests, config as never);

    expect(await cleanup.runOnce(NOW)).toBe(3);
    expect(deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: new Date(NOW.getTime() - 30 * DAY_MS) } } });
  });

  it('deletes them 7 days after they expired by default (chapter 82)', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
    const guests = new GuestSessionService({ guestSession: { deleteMany } } as unknown as PrismaService);
    const config = { get: (_key: string, fallback: unknown) => fallback };
    await new GuestCleanupService(guests, config as never).runOnce(NOW);
    expect(deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: new Date(NOW.getTime() - 7 * DAY_MS) } } });
  });

  it('never throws when the database is unavailable', async () => {
    const guests = { purgeExpired: jest.fn().mockRejectedValue(new Error('db down')) };
    const cleanup = new GuestCleanupService(guests as never, { get: () => 30 } as never);
    await expect(cleanup.runOnce(NOW)).resolves.toBe(0);
  });
});
