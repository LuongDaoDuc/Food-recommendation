import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterDto } from './dto/register.dto';
import { AuthService } from './auth.service';
import {
  EmailVerificationOutbox,
  PendingEmailVerificationOutbox,
} from './email-verification-outbox';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';

const FIXED_NOW = new Date('2026-01-02T03:04:05.000Z');
const RAW_TOKEN = 'a'.repeat(43);
const PASSWORD = 'the registered password 1!';

/**
 * Same `meta` as Prisma 7 + adapter-pg on real PostgreSQL (ch.80,
 * unique_violation_before_ch80.json). Prisma 6 used `meta.target` instead.
 */
function prismaError(
  code: string,
  constraint?: { index: string } | { fields: string[] },
) {
  return new Prisma.PrismaClientKnownRequestError('Prisma test error', {
    code,
    clientVersion: '7.10.1',
    meta:
      constraint === undefined
        ? undefined
        : {
            modelName: 'User',
            driverAdapterError: {
              name: 'DriverAdapterError',
              cause: {
                originalCode: '23505',
                kind: 'UniqueConstraintViolation',
                constraint,
              },
            },
          },
  });
}

describe('AuthService', () => {
  let service: AuthService;
  let prisma: { $transaction: jest.Mock };
  let transaction: {
    user: { create: jest.Mock; updateMany: jest.Mock; findUnique: jest.Mock };
    emailVerificationToken: {
      create: jest.Mock;
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      updateMany: jest.Mock;
    };
  };
  let passwordHasher: { hash: jest.Mock; verify: jest.Mock };
  let jwtTokenService: {
    assertConfigured: jest.Mock;
    createAccessToken: jest.Mock;
  };
  let emailOutbox: {
    ensureAvailable: jest.Mock;
    enqueueVerification: jest.Mock;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FIXED_NOW);

    transaction = {
      user: {
        create: jest.fn().mockResolvedValue({ id: 'user-id' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn(),
      },
      emailVerificationToken: {
        create: jest.fn().mockResolvedValue({ id: 'verification-token-id' }),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma = {
      $transaction: jest.fn(
        (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
          callback(transaction as unknown as Prisma.TransactionClient),
      ),
    };
    passwordHasher = {
      hash: jest.fn().mockResolvedValue('$argon2id$test-hash'),
      verify: jest.fn(async (hash: string, password: string) => hash === '$stored' && password === PASSWORD),
    };
    jwtTokenService = {
      assertConfigured: jest.fn(),
      createAccessToken: jest.fn(),
    };
    emailOutbox = {
      ensureAvailable: jest.fn(),
      enqueueVerification: jest.fn().mockResolvedValue(undefined),
    };
    service = new AuthService(
      prisma as unknown as PrismaService,
      passwordHasher as unknown as PasswordHasher,
      jwtTokenService as unknown as JwtTokenService,
      emailOutbox as unknown as EmailVerificationOutbox,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('creates a normalized, unverified user and stores only a token digest', async () => {
    const result = await service.register({
      email: '  Alice.Example@Example.com  ',
      password: 'a sufficiently long password',
    } as RegisterDto);

    expect(result.message).toBe(
      'If the address can be registered, check it for next steps.',
    );
    expect(emailOutbox.ensureAvailable).toHaveBeenCalledTimes(1);
    expect(passwordHasher.hash).toHaveBeenCalledWith(
      'a sufficiently long password',
    );

    const userData = transaction.user.create.mock.calls[0][0].data;
    expect(userData).toMatchObject({
      emailNormalized: 'alice.example@example.com',
      emailDisplay: 'Alice.Example@Example.com',
      passwordHash: '$argon2id$test-hash',
      role: 'user',
      isActive: true,
      emailVerifiedAt: null,
    });
    expect(userData.passwordHash).not.toContain(
      'a sufficiently long password',
    );

    const message = emailOutbox.enqueueVerification.mock.calls[0][1];
    expect(message.rawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(message.expiresAt.getTime()).toBe(
      FIXED_NOW.getTime() + 24 * 60 * 60 * 1000,
    );

    const tokenData =
      transaction.emailVerificationToken.create.mock.calls[0][0].data;
    const expectedHash = createHash('sha256')
      .update(message.rawToken)
      .digest();
    expect(Buffer.from(tokenData.tokenHash)).toEqual(expectedHash);
    expect(tokenData).not.toHaveProperty('token');
    expect(JSON.stringify(tokenData)).not.toContain(message.rawToken);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['index name (PostgreSQL)', { index: 'users_email_normalized_key' }],
    ['column list', { fields: ['email_normalized'] }],
  ])('returns the same accepted response for a registered email: %s', async (_name, constraint) => {
    transaction.user.create.mockRejectedValue(
      prismaError('P2002', constraint),
    );
    transaction.user.updateMany.mockResolvedValue({ count: 0 }); // verified, disabled or Admin

    await expect(
      service.register({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as RegisterDto),
    ).resolves.toEqual({
      message: 'If the address can be registered, check it for next steps.',
    });

    expect(emailOutbox.enqueueVerification).not.toHaveBeenCalled();
    expect(transaction.emailVerificationToken.create).not.toHaveBeenCalled();
  });

  it.each([
    ['another index', { index: 'email_verification_tokens_token_hash_key' }],
    ['another column', { fields: ['token_hash'] }],
    ['no details', undefined],
  ])('does not treat an unrelated unique violation as a duplicate email: %s', async (_name, constraint) => {
    const error = prismaError('P2002', constraint);
    transaction.user.create.mockRejectedValue(error);

    await expect(
      service.register({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as RegisterDto),
    ).rejects.toBe(error);
  });

  it.each([
    ['unknown token', null],
    [
      'expired token',
      {
        id: 'token-id',
        userId: 'user-id',
        expiresAt: new Date(FIXED_NOW.getTime() - 1),
        consumedAt: null,
        revokedAt: null,
      },
    ],
    [
      'consumed token',
      {
        id: 'token-id',
        userId: 'user-id',
        expiresAt: new Date(FIXED_NOW.getTime() + 1000),
        consumedAt: FIXED_NOW,
        revokedAt: null,
      },
    ],
    [
      'revoked token',
      {
        id: 'token-id',
        userId: 'user-id',
        expiresAt: new Date(FIXED_NOW.getTime() + 1000),
        consumedAt: null,
        revokedAt: FIXED_NOW,
      },
    ],
  ])('rejects an %s', async (_caseName, tokenRecord) => {
    transaction.emailVerificationToken.findUnique.mockResolvedValue(
      tokenRecord,
    );

    await expect(service.verifyEmail(RAW_TOKEN, PASSWORD)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(
      transaction.emailVerificationToken.updateMany,
    ).not.toHaveBeenCalled();
    expect(transaction.user.updateMany).not.toHaveBeenCalled();
  });

  it('consumes a valid token and verifies the user in one transaction', async () => {
    transaction.emailVerificationToken.findUnique.mockResolvedValue({
      id: 'token-id',
      userId: 'user-id',
      expiresAt: new Date(FIXED_NOW.getTime() + 1000),
      consumedAt: null,
      revokedAt: null,
      user: { passwordHash: '$stored' },
    });

    await expect(service.verifyEmail(RAW_TOKEN, PASSWORD)).resolves.toBeUndefined();

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(
      transaction.emailVerificationToken.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: 'token-id',
        consumedAt: null,
        revokedAt: null,
        expiresAt: { gt: FIXED_NOW },
      },
      data: { consumedAt: FIXED_NOW },
    });
    expect(transaction.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-id', emailVerifiedAt: null, passwordHash: '$stored' },
      data: { emailVerifiedAt: FIXED_NOW },
    });
  });

  it('keeps the link usable and the account unverified when the password is wrong (L6)', async () => {
    transaction.emailVerificationToken.findUnique.mockResolvedValue({
      id: 'token-id', userId: 'user-id', expiresAt: new Date(FIXED_NOW.getTime() + 1000),
      consumedAt: null, revokedAt: null, user: { passwordHash: '$stored' },
    });
    await expect(service.verifyEmail(RAW_TOKEN, 'another password')).rejects.toMatchObject({
      response: { code: 'verification_password_mismatch' },
    });
    expect(transaction.emailVerificationToken.updateMany).not.toHaveBeenCalled();
    expect(transaction.user.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['sends a new link', null, 1],
    ['sends no second link within a minute', { createdAt: new Date(FIXED_NOW.getTime() - 30_000) }, 0],
  ])('replaces the password of an unverified account registered again and %s (L6)', async (_name, latest, links) => {
    transaction.user.create.mockRejectedValue(prismaError('P2002', { index: 'users_email_normalized_key' }));
    transaction.user.findUnique.mockResolvedValue({
      id: 'user-id', emailDisplay: 'Alice@example.com', isActive: true, emailVerifiedAt: null,
    });
    transaction.emailVerificationToken.findFirst.mockResolvedValue(latest);

    await expect(service.register({ email: 'Alice@example.com', password: 'a new password' } as RegisterDto))
      .resolves.toEqual({ message: 'If the address can be registered, check it for next steps.' });
    expect(transaction.user.updateMany).toHaveBeenCalledWith({
      where: { emailNormalized: 'alice@example.com', role: 'user', isActive: true, emailVerifiedAt: null },
      data: { passwordHash: '$argon2id$test-hash', passwordChangedAt: FIXED_NOW },
    });
    expect(emailOutbox.enqueueVerification).toHaveBeenCalledTimes(links);
  });

  it('rejects a token that loses the concurrent single-use claim', async () => {
    transaction.emailVerificationToken.findUnique.mockResolvedValue({
      id: 'token-id',
      userId: 'user-id',
      expiresAt: new Date(FIXED_NOW.getTime() + 1000),
      consumedAt: null,
      revokedAt: null,
      user: { passwordHash: '$stored' },
    });
    transaction.emailVerificationToken.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(service.verifyEmail(RAW_TOKEN, PASSWORD)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(transaction.user.updateMany).not.toHaveBeenCalled();
  });

  it('returns service unavailable for missing auth tables or database connectivity', async () => {
    const unavailable = prismaError('P2021');
    prisma.$transaction.mockRejectedValue(unavailable);

    await expect(
      service.register({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as RegisterDto),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    await expect(service.verifyEmail(RAW_TOKEN, PASSWORD)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('does not start registration while email delivery is unconfigured', async () => {
    const pendingOutbox = new PendingEmailVerificationOutbox();
    const unavailableService = new AuthService(
      prisma as unknown as PrismaService,
      passwordHasher as unknown as PasswordHasher,
      jwtTokenService as unknown as JwtTokenService,
      pendingOutbox,
    );

    await expect(
      unavailableService.register({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as RegisterDto),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(passwordHasher.hash).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
