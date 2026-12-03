import { UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { hashRateLimitKey, RateLimiter, SharedRateLimiter } from '../common/rate-limit';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, parseRefreshToken } from './auth.service';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';
import { SessionValidator } from './session-validator.service';

const NOW = new Date('2026-11-25T12:00:00.000Z');
const SID = '6f0b3c1e-2d4a-4b8c-9e7f-1a2b3c4d5e6f';
const UID = 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2';
const TOKEN = `${SID}.${'a'.repeat(43)}`;
const sha = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());

function session(overrides: Record<string, unknown> = {}) {
  return {
    userId: UID,
    refreshTokenHash: sha(TOKEN),
    revokedAt: null,
    absoluteExpiresAt: new Date(NOW.getTime() + 3_600_000),
    user: {
      emailNormalized: 'alice@example.com', emailDisplay: 'Alice@Example.com', role: 'user',
      isActive: true, emailVerifiedAt: NOW, authVersion: 3,
    },
    ...overrides,
  };
}

describe('refresh-token sessions', () => {
  let tx: {
    session: { findUnique: jest.Mock; updateMany: jest.Mock };
    auditEvent: { create: jest.Mock };
  };
  let jwt: { assertConfigured: jest.Mock; createAccessToken: jest.Mock };
  let prisma: { $transaction: jest.Mock; user: { findUnique: jest.Mock } };
  let service: AuthService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    tx = {
      session: {
        findUnique: jest.fn().mockResolvedValue(session()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    jwt = {
      assertConfigured: jest.fn(),
      createAccessToken: jest.fn(() => ({ token: 'access', expiresIn: 900, expiresAt: new Date(NOW.getTime() + 900_000) })),
    };
    prisma = {
      $transaction: jest.fn((cb: (t: Prisma.TransactionClient) => Promise<unknown>) => cb(tx as never)),
      user: { findUnique: jest.fn() },
    };
    service = new AuthService(prisma as unknown as PrismaService, {} as PasswordHasher,
      jwt as unknown as JwtTokenService, {} as never);
  });

  afterEach(() => jest.useRealTimers());

  it('parses only "<uuid>.<43-char secret>" tokens', () => {
    expect(parseRefreshToken(TOKEN)).toEqual({ sessionId: SID });
    for (const bad of ['', 'abc', `${SID}.short`, `not-a-uuid.${'a'.repeat(43)}`, 42, null]) {
      expect(parseRefreshToken(bad)).toBeNull();
    }
  });

  it('rotates: new refresh token for the same session, compare-and-swap on the old hash', async () => {
    const result = await service.refresh(TOKEN);

    expect(result.refreshToken).not.toBe(TOKEN);
    expect(parseRefreshToken(result.refreshToken)).toEqual({ sessionId: SID });
    const cas = tx.session.updateMany.mock.calls[0][0];
    expect(cas.where).toEqual({ id: SID, refreshTokenHash: sha(TOKEN), revokedAt: null });
    expect(Buffer.from(cas.data.refreshTokenHash)).toEqual(Buffer.from(sha(result.refreshToken)));
    expect(jwt.createAccessToken).toHaveBeenCalledWith(UID, NOW, { sid: SID, av: 3 });
    expect(result.user).toEqual({ email: 'Alice@Example.com', role: 'user' });
  });

  it('revokes the whole session when an already-rotated token is replayed', async () => {
    tx.session.findUnique.mockResolvedValue(session({ refreshTokenHash: sha('the newer token') }));

    await expect(service.refresh(TOKEN)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { id: SID, revokedAt: null },
      data: { revokedAt: NOW, revokeReason: 'refresh_reuse' },
    });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'auth.refresh_reuse_detected', outcome: 'blocked', sessionId: SID,
    });
    expect(jwt.createAccessToken).not.toHaveBeenCalled();
  });

  it('treats a lost compare-and-swap (concurrent refresh) as reuse', async () => {
    tx.session.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 1 });
    await expect(service.refresh(TOKEN)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tx.session.updateMany.mock.calls[1][0].data.revokeReason).toBe('refresh_reuse');
    // Audited like a replay, flagged as concurrent (found in the ch.36 live run).
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'auth.refresh_reuse_detected', outcome: 'blocked', sessionId: SID, metadata: { concurrent: true },
    });
  });

  it.each([
    ['unknown session', null],
    ['revoked session', session({ revokedAt: NOW })],
    ['expired session', session({ absoluteExpiresAt: NOW })],
  ])('rejects a %s without issuing tokens', async (_label, row) => {
    tx.session.findUnique.mockResolvedValue(row);
    await expect(service.refresh(TOKEN)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tx.session.updateMany).not.toHaveBeenCalled();
    expect(jwt.createAccessToken).not.toHaveBeenCalled();
  });

  it('revokes the session of a disabled account', async () => {
    tx.session.findUnique.mockResolvedValue(session({ user: { ...session().user, isActive: false } }));
    await expect(service.refresh(TOKEN)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tx.session.updateMany.mock.calls[0][0].data.revokeReason).toBe('account_disabled');
  });

  it('logout revokes only a matching live session and is silent otherwise', async () => {
    tx.session.findUnique.mockResolvedValue({ userId: UID });
    await service.logout(TOKEN);
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { id: SID, refreshTokenHash: sha(TOKEN), revokedAt: null },
      data: { revokedAt: NOW, revokeReason: 'logout' },
    });
    expect(tx.auditEvent.create.mock.calls[0][0].data.eventType).toBe('auth.logout');

    prisma.$transaction.mockClear();
    await expect(service.logout('garbage')).resolves.toBeUndefined();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('me returns an account summary without secrets', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: UID, emailNormalized: 'alice@example.com', emailDisplay: null, role: 'admin',
      emailVerifiedAt: NOW, createdAt: NOW, lastLoginAt: null,
    });
    await expect(service.me(UID)).resolves.toEqual({
      id: UID, email: 'alice@example.com', role: 'admin', emailVerified: true,
      createdAt: NOW.toISOString(), lastLoginAt: null,
    });
  });
});

describe('SessionValidator', () => {
  const claims = { sub: UID, sid: SID, av: 2 };
  const row = (o: Record<string, unknown> = {}) => ({
    userId: UID, revokedAt: null, absoluteExpiresAt: new Date(NOW.getTime() + 1000),
    user: { isActive: true, authVersion: 2, role: 'admin' }, ...o,
  });
  const make = (value: unknown) =>
    new SessionValidator({ session: { findUnique: jest.fn().mockResolvedValue(value) } } as never);

  it('accepts a live session and exposes the role', async () => {
    await expect(make(row()).validate(claims, NOW)).resolves.toEqual({ id: UID, role: 'admin', sessionId: SID });
  });

  it.each([
    ['missing session', null],
    ['session of another user', row({ userId: 'someone-else' })],
    ['revoked session (logout)', row({ revokedAt: NOW })],
    ['expired session', row({ absoluteExpiresAt: NOW })],
    ['disabled account', row({ user: { isActive: false, authVersion: 2, role: 'user' } })],
    ['bumped auth_version', row({ user: { isActive: true, authVersion: 3, role: 'user' } })],
  ])('rejects a %s', async (_label, value) => {
    await expect(make(value).validate(claims, NOW)).resolves.toBeNull();
  });
});

describe('RateLimiter', () => {
  it('allows the limit, then blocks until the window ends', () => {
    const limiter = new RateLimiter();
    const t0 = 1_000_000;
    const results = Array.from({ length: 4 }, () => limiter.hit('auth.login:1.2.3.4', 3, 60_000, t0));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[3].retryAfterSeconds).toBe(60);
    expect(limiter.hit('auth.login:5.6.7.8', 3, 60_000, t0).allowed).toBe(true);
    expect(limiter.hit('auth.login:1.2.3.4', 3, 60_000, t0 + 60_000).allowed).toBe(true);
  });
});

describe('SharedRateLimiter', () => {
  const make = (queryRaw: jest.Mock, store: 'postgres' | 'memory' = 'postgres') =>
    new SharedRateLimiter({ $queryRaw: queryRaw } as unknown as PrismaService, new RateLimiter(), store);

  it('uses the database count and window (allowed up to the limit)', async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ count: 3, retry_ms: 41_200 }])
      .mockResolvedValueOnce([{ count: 4, retry_ms: 40_900 }]);
    const limiter = make(queryRaw);
    await expect(limiter.hit('auth.login', '1.2.3.4', 3, 60_000)).resolves.toEqual({ allowed: true, retryAfterSeconds: 42 });
    await expect(limiter.hit('auth.login', '1.2.3.4', 3, 60_000)).resolves.toEqual({ allowed: false, retryAfterSeconds: 41 });
    expect(limiter.fallbackHits).toBe(0);
  });

  it('never sends the raw IP to the database', async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ count: 1, retry_ms: 60_000 }]);
    await make(queryRaw).hit('auth.login', '203.0.113.9', 10, 60_000);
    const values = queryRaw.mock.calls[0].slice(1);
    expect(values).toContain('auth.login');
    expect(values.some((v: unknown) => typeof v === 'string' && v.includes('203.0.113.9'))).toBe(false);
    expect(values.find((v: unknown) => Buffer.isBuffer(v))).toEqual(hashRateLimitKey('203.0.113.9'));
  });

  it('falls back to the in-memory counter when the database fails', async () => {
    const queryRaw = jest.fn().mockRejectedValue(new Error('relation "auth.rate_limit_buckets" does not exist'));
    const limiter = make(queryRaw);
    const results = [];
    for (let i = 0; i < 3; i += 1) results.push(await limiter.hit('auth.login', '1.2.3.4', 2, 60_000));
    expect(results.map((r) => r.allowed)).toEqual([true, true, false]);
    expect(limiter.fallbackHits).toBe(3);
  });

  it('RATE_LIMIT_STORE=memory never touches the database', async () => {
    const queryRaw = jest.fn();
    const limiter = make(queryRaw, 'memory');
    await limiter.hit('auth.login', '1.2.3.4', 2, 60_000);
    await expect(limiter.purgeExpired()).resolves.toBe(0);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
