import { UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';

const FIXED_NOW = new Date('2026-11-25T02:00:00.000Z');
const TEST_USER = {
  id: 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2',
  emailNormalized: 'alice@example.com',
  emailDisplay: 'Alice@Example.com',
  passwordHash: '$argon2id$test-hash',
  role: 'user',
  isActive: true,
  emailVerifiedAt: new Date('2026-11-20T00:00:00.000Z'),
  lockedUntil: null as Date | null,
  authVersion: 1,
};

describe('AuthService.login', () => {
  let service: AuthService;
  let prisma: {
    user: { findUnique: jest.Mock; update: jest.Mock };
    auditEvent: { create: jest.Mock };
    $transaction: jest.Mock;
  };
  let transaction: {
    $queryRaw: jest.Mock;
    session: { create: jest.Mock };
    user: { update: jest.Mock };
    auditEvent: { create: jest.Mock };
  };
  let passwordHasher: { verify: jest.Mock };
  let jwtTokenService: {
    assertConfigured: jest.Mock;
    createAccessToken: jest.Mock;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FIXED_NOW);
    transaction = {
      $queryRaw: jest.fn().mockResolvedValue([TEST_USER]),
      session: { create: jest.fn().mockResolvedValue({}) },
      user: { update: jest.fn().mockResolvedValue({}) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: TEST_USER.id,
          passwordHash: TEST_USER.passwordHash,
          lockedUntil: null,
        }),
        update: jest.fn().mockResolvedValue({ failedLoginCount: 1 }),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    passwordHasher = { verify: jest.fn().mockResolvedValue(true) };
    jwtTokenService = {
      assertConfigured: jest.fn(),
      createAccessToken: jest.fn((_id: string, issuedAt: Date) => ({
        token: 'signed-access-token',
        expiresAt: new Date(
          (Math.floor(issuedAt.getTime() / 1000) + 900) * 1000,
        ),
        expiresIn: 900,
      })),
    };
    service = new AuthService(
      prisma as unknown as PrismaService,
      passwordHasher as unknown as PasswordHasher,
      jwtTokenService as unknown as JwtTokenService,
      { ensureAvailable: jest.fn(), enqueueVerification: jest.fn() } as never,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('normalizes email, verifies the password and persists only a refresh-token hash', async () => {
    const result = await service.login({
      email: '  ALICE@EXAMPLE.COM ',
      password: 'a sufficiently long password',
    } as LoginDto);

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { emailNormalized: 'alice@example.com' },
      select: { id: true, passwordHash: true, lockedUntil: true },
    });
    expect(transaction.user.update).toHaveBeenCalledWith({
      where: { id: TEST_USER.id },
      data: { failedLoginCount: 0, lastLoginAt: FIXED_NOW },
    });
    expect(transaction.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'auth.login',
      outcome: 'success',
      targetUserId: TEST_USER.id,
    });
    // The refresh token names its session: "<sessionId>.<secret>".
    expect(result.refreshToken.split('.')[0]).toBe(transaction.session.create.mock.calls[0][0].data.id);
    expect(jwtTokenService.createAccessToken.mock.calls[0][2]).toEqual({
      sid: transaction.session.create.mock.calls[0][0].data.id,
      av: 1,
    });
    expect(passwordHasher.verify).toHaveBeenCalledWith(
      TEST_USER.passwordHash,
      'a sufficiently long password',
    );
    expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
    expect(transaction.session.create).toHaveBeenCalledTimes(1);

    const session = transaction.session.create.mock.calls[0][0].data;
    const expectedRefreshHash = createHash('sha256')
      .update(result.refreshToken, 'utf8')
      .digest();
    expect(Buffer.from(session.refreshTokenHash)).toEqual(expectedRefreshHash);
    expect(Buffer.from(session.refreshTokenHash)).not.toEqual(
      Buffer.from(result.refreshToken),
    );
    expect(session.absoluteExpiresAt.getTime()).toBe(
      session.createdAt.getTime() + 7 * 24 * 60 * 60 * 1000,
    );
    expect(result).toMatchObject({
      accessToken: 'signed-access-token',
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { email: 'Alice@Example.com', role: 'user' },
    });
    expect(result.expiresAt).toBe(
      new Date((Math.floor(FIXED_NOW.getTime() / 1000) + 900) * 1000)
        .toISOString(),
    );
    expect(JSON.stringify(result)).not.toContain(TEST_USER.id);
    expect(JSON.stringify(result)).not.toContain(TEST_USER.passwordHash);
    expect(JSON.stringify(result)).not.toContain(
      Buffer.from(session.refreshTokenHash).toString('hex'),
    );
    expect(session.deviceLabel).toBeNull(); // no User-Agent given
  });

  it('stores only a coarse device label from the User-Agent (chapter 43)', async () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    await service.login({ email: 'alice@example.com', password: 'a sufficiently long password' } as LoginDto, ua);
    const session = transaction.session.create.mock.calls[0][0].data;
    expect(session.deviceLabel).toBe('Chrome · Windows');
    expect(JSON.stringify(session)).not.toContain('Mozilla');
  });

  it.each([
    ['unknown email', null, false],
    ['wrong password', { id: TEST_USER.id, passwordHash: TEST_USER.passwordHash }, false],
  ])('returns the same generic error for %s', async (_caseName, user, matches) => {
    prisma.user.findUnique.mockResolvedValue(user);
    passwordHasher.verify.mockResolvedValue(matches);

    let response: unknown;
    try {
      await service.login({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as LoginDto);
    } catch (error) {
      response = error instanceof UnauthorizedException ? error.getResponse() : error;
    }

    expect(response).toEqual({
      code: 'invalid_credentials',
      message: 'Invalid email or password.',
    });
    expect(transaction.session.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    if (user === null) {
      expect(passwordHasher.verify).toHaveBeenCalledWith(
        null,
        'a sufficiently long password',
      );
    }
  });

  it.each([
    ['disabled', { ...TEST_USER, isActive: false }],
    ['locked', { ...TEST_USER, lockedUntil: new Date(FIXED_NOW.getTime() + 1000) }],
    ['unverified and disabled', { ...TEST_USER, emailVerifiedAt: null, isActive: false }],
    ['unverified and locked', {
      ...TEST_USER, emailVerifiedAt: null, lockedUntil: new Date(FIXED_NOW.getTime() + 1000),
    }],
    ['removed before session creation', null],
    [
      'password changed before session creation',
      { ...TEST_USER, passwordHash: '$argon2id$new-hash' },
    ],
  ])('does not create a session when the locked user is %s', async (_caseName, lockedUser) => {
    transaction.$queryRaw.mockResolvedValue(
      lockedUser === null ? [] : [lockedUser],
    );

    await expect(
      service.login({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as LoginDto),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(transaction.session.create).not.toHaveBeenCalled();
  });

  it('names an unverified email only after the right password, without a session (L16, ch.84)', async () => {
    transaction.$queryRaw.mockResolvedValue([{ ...TEST_USER, emailVerifiedAt: null }]);
    await expect(
      service.login({ email: 'alice@example.com', password: 'a sufficiently long password' } as LoginDto),
    ).rejects.toMatchObject({ status: 403, response: { code: 'email_not_verified' } });
    expect(transaction.session.create).not.toHaveBeenCalled();
  });

  it('counts wrong passwords and locks the account at the fifth', async () => {
    passwordHasher.verify.mockResolvedValue(false);
    prisma.user.update.mockResolvedValueOnce({ failedLoginCount: 5 });

    await expect(
      service.login({ email: 'alice@example.com', password: 'wrong password 123' } as LoginDto),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(prisma.user.update.mock.calls[0][0]).toEqual({
      where: { id: TEST_USER.id },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    expect(prisma.user.update.mock.calls[1][0].data).toEqual({
      failedLoginCount: 0,
      lockedUntil: new Date(FIXED_NOW.getTime() + 15 * 60 * 1000),
    });
    const events = prisma.auditEvent.create.mock.calls.map((c) => c[0].data.eventType);
    expect(events).toEqual(['auth.account_locked', 'auth.login']);
  });

  it('does not extend a lock with further wrong passwords', async () => {
    passwordHasher.verify.mockResolvedValue(false);
    prisma.user.findUnique.mockResolvedValue({
      id: TEST_USER.id,
      passwordHash: TEST_USER.passwordHash,
      lockedUntil: new Date(FIXED_NOW.getTime() + 60_000),
    });

    await expect(
      service.login({ email: 'alice@example.com', password: 'wrong password 123' } as LoginDto),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({ eventType: 'auth.login', outcome: 'blocked' });
  });

  it('checks JWT configuration before looking up credentials', async () => {
    jwtTokenService.assertConfigured.mockImplementation(() => {
      throw new Error('test configuration error');
    });

    await expect(
      service.login({
        email: 'alice@example.com',
        password: 'a sufficiently long password',
      } as LoginDto),
    ).rejects.toThrow('test configuration error');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });
});
