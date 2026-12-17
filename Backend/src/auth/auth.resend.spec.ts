import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, RESEND_COOLDOWN_MS } from './auth.service';
import { EmailVerificationOutbox, VerificationEmailMessage } from './email-verification-outbox';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';

const NOW = new Date('2026-11-25T12:00:00.000Z');
const GENERIC = 'If the address belongs to an unverified account, check it for next steps.';

describe('AuthService.resendVerification', () => {
  let tx: {
    user: { findUnique: jest.Mock };
    emailVerificationToken: { findFirst: jest.Mock; updateMany: jest.Mock; create: jest.Mock };
  };
  let outbox: { ensureAvailable: jest.Mock; enqueueVerification: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'u1', emailDisplay: 'Alice@Example.com', isActive: true, emailVerifiedAt: null,
        }),
      },
      emailVerificationToken: {
        findFirst: jest.fn().mockResolvedValue({ createdAt: new Date(NOW.getTime() - RESEND_COOLDOWN_MS - 1) }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({}),
      },
    };
    outbox = { ensureAvailable: jest.fn(), enqueueVerification: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      $transaction: jest.fn((cb: (t: Prisma.TransactionClient) => Promise<unknown>) =>
        cb(tx as unknown as Prisma.TransactionClient)),
    };
    service = new AuthService(
      prisma as unknown as PrismaService,
      {} as PasswordHasher,
      {} as JwtTokenService,
      outbox as unknown as EmailVerificationOutbox,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('revokes earlier tokens and issues a new one, storing only its digest', async () => {
    const result = await service.resendVerification('  ALICE@example.com ');

    expect(result.message).toBe(GENERIC);
    expect(tx.user.findUnique.mock.calls[0][0].where).toEqual({ emailNormalized: 'alice@example.com' });
    expect(tx.emailVerificationToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', consumedAt: null, revokedAt: null },
      data: { revokedAt: NOW },
    });
    const message = outbox.enqueueVerification.mock.calls[0][1] as VerificationEmailMessage;
    expect(message.recipient).toBe('Alice@Example.com');
    const stored = tx.emailVerificationToken.create.mock.calls[0][0].data;
    expect(Buffer.from(stored.tokenHash)).toEqual(createHash('sha256').update(message.rawToken).digest());
    expect(stored.outboxId).toBe(message.id);
    expect(stored.expiresAt.getTime() - NOW.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(message.language).toBeUndefined(); // English
  });

  it('passes the language of the page on to the e-mail (ch.95)', async () => {
    await service.resendVerification('alice@example.com', 'vi');
    const message = outbox.enqueueVerification.mock.calls[0][1] as VerificationEmailMessage;
    expect(message.language).toBe('vi');
  });

  it.each([
    ['unknown address', null],
    ['verified account', { id: 'u1', emailDisplay: null, isActive: true, emailVerifiedAt: NOW }],
    ['disabled account', { id: 'u1', emailDisplay: null, isActive: false, emailVerifiedAt: null }],
  ])('returns the same response and sends nothing for an %s', async (_label, user) => {
    tx.user.findUnique.mockResolvedValue(user);
    const result = await service.resendVerification('alice@example.com');

    expect(result.message).toBe(GENERIC);
    expect(outbox.enqueueVerification).not.toHaveBeenCalled();
    expect(tx.emailVerificationToken.create).not.toHaveBeenCalled();
  });

  it('applies a per-account cooldown with the same response', async () => {
    tx.emailVerificationToken.findFirst.mockResolvedValue({ createdAt: new Date(NOW.getTime() - 10_000) });
    const result = await service.resendVerification('alice@example.com');

    expect(result.message).toBe(GENERIC);
    expect(tx.emailVerificationToken.updateMany).not.toHaveBeenCalled();
    expect(outbox.enqueueVerification).not.toHaveBeenCalled();
  });

  it('fails closed when e-mail delivery is not configured', async () => {
    outbox.ensureAvailable.mockImplementation(() => {
      throw new ServiceUnavailableException();
    });
    await expect(service.resendVerification('alice@example.com')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(tx.user.findUnique).not.toHaveBeenCalled();
  });
});
