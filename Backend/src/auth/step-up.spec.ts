import { BadRequestException, ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHmac } from 'node:crypto';
import { AdminController } from '../admin/admin.controller';
import { PrismaService } from '../prisma/prisma.service';
import { ACCESS_KEY, AuthenticatedRequest, STEP_UP_KEY, STEP_UP_MAX_AGE_SECONDS } from './access';
import { AccessGuard } from './access.guard';
import { AuthService, LOCKOUT_MS, MAX_FAILED_LOGINS } from './auth.service';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';
import { SessionValidator } from './session-validator.service';

const SECRET = 'test-only-jwt-secret-with-at-least-32-bytes';
const UID = 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2';
const SID = '6f0b3c1e-2d4a-4b8c-9e7f-1a2b3c4d5e6f';
const NOW = new Date('2026-11-26T08:00:00.000Z');

const jwtService = () => new JwtTokenService({ get: jest.fn().mockReturnValue(SECRET) } as never);

function sign(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

describe('chapter 46: step-up claim in the access token', () => {
  it('carries "sua" only when a step-up time is given', () => {
    const jwt = jwtService();
    const plain = jwt.createAccessToken(UID, NOW, { sid: SID, av: 2 });
    const stepped = jwt.createAccessToken(UID, NOW, { sid: SID, av: 2, stepUpAt: NOW });
    const at = new Date(NOW.getTime() + 1000);
    expect(jwt.verifyAccessToken(plain.token, at)).toEqual({ sub: UID, sid: SID, av: 2 });
    expect(jwt.verifyAccessToken(stepped.token, at)).toEqual({ sub: UID, sid: SID, av: 2, sua: NOW.getTime() / 1000 });
  });

  it('drops a malformed or future "sua" but keeps the token valid', () => {
    const jwt = jwtService();
    const iat = NOW.getTime() / 1000;
    const base = { sub: UID, sid: SID, av: 1, iat, exp: iat + 900 };
    for (const sua of ['now', 1.5, -1, iat + 60]) {
      expect(jwt.verifyAccessToken(sign({ ...base, sua }), NOW)).toEqual({ sub: UID, sid: SID, av: 1 });
    }
  });

  it('SessionValidator exposes the claim as stepUpAt', async () => {
    const prisma = {
      session: {
        findUnique: jest.fn().mockResolvedValue({
          userId: UID, revokedAt: null, absoluteExpiresAt: new Date(NOW.getTime() + 3_600_000),
          user: { isActive: true, authVersion: 1, role: 'admin' },
        }),
      },
    };
    const validator = new SessionValidator(prisma as never);
    const sua = NOW.getTime() / 1000;
    await expect(validator.validate({ sub: UID, sid: SID, av: 1, sua }, NOW)).resolves.toEqual({
      id: UID, role: 'admin', sessionId: SID, stepUpAt: NOW,
    });
    await expect(validator.validate({ sub: UID, sid: SID, av: 1 }, NOW)).resolves.toEqual({
      id: UID, role: 'admin', sessionId: SID,
    });
  });
});

describe('chapter 46: AccessGuard with @RequireStepUp()', () => {
  function run(opts: { role: string; stepUpAt?: Date; levels?: string[]; stepUp?: boolean }) {
    const request = { headers: { authorization: 'Bearer t' } } as unknown as AuthenticatedRequest;
    const ctx = {
      getType: () => 'http',
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    const reflector = {
      getAllAndOverride: (key: string) =>
        key === ACCESS_KEY ? (opts.levels ?? ['admin']) : key === STEP_UP_KEY ? (opts.stepUp ?? true) : undefined,
    } as unknown as Reflector;
    const jwt = { verifyAccessToken: () => ({ sub: UID, sid: SID, av: 1 }) };
    const sessions = {
      validate: async () => ({ id: UID, role: opts.role, sessionId: SID, ...(opts.stepUpAt ? { stepUpAt: opts.stepUpAt } : {}) }),
    };
    return new AccessGuard(reflector, jwt as never, sessions as never, {} as never).canActivate(ctx);
  }
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
  const code = async (p: Promise<unknown>) => {
    const e = await p.catch((x) => x);
    return e instanceof ForbiddenException ? (e.getResponse() as { code: string }).code : e;
  };

  it('allows an admin whose step-up is within 5 minutes', async () => {
    await expect(run({ role: 'admin', stepUpAt: ago(10) })).resolves.toBe(true);
    await expect(run({ role: 'admin', stepUpAt: ago(STEP_UP_MAX_AGE_SECONDS - 1) })).resolves.toBe(true);
  });

  it('403 step_up_required without a step-up, when it is too old, or in the future', async () => {
    expect(await code(run({ role: 'admin' }))).toBe('step_up_required');
    expect(await code(run({ role: 'admin', stepUpAt: ago(STEP_UP_MAX_AGE_SECONDS + 1) }))).toBe('step_up_required');
    expect(await code(run({ role: 'admin', stepUpAt: ago(-60) }))).toBe('step_up_required');
    const error = (await run({ role: 'admin' }).catch((x) => x)) as ForbiddenException;
    expect(error.getResponse()).toMatchObject({ details: { maxAgeSeconds: 300 } });
  });

  it('a non-admin still gets admin_required (role check comes first)', async () => {
    expect(await code(run({ role: 'user', stepUpAt: ago(1) }))).toBe('admin_required');
  });

  it('routes without @RequireStepUp() are unaffected', async () => {
    await expect(run({ role: 'admin', stepUp: false })).resolves.toBe(true);
    await expect(run({ role: 'user', levels: ['user'], stepUp: false })).resolves.toBe(true);
  });

  it('exactly the admin changes and viewing health data require a step-up; other reads do not', () => {
    const marked = Object.getOwnPropertyNames(AdminController.prototype)
      .filter((name) => name !== 'constructor')
      .filter((name) => Reflect.getMetadata(STEP_UP_KEY, (AdminController.prototype as never)[name]) === true)
      .sort();
    expect(marked).toEqual([
      'createDiscountCode', 'createSponsor', 'createSponsorCampaign', 'createSponsoredProduct', 'disableDiscountCode',
      'disableSponsorCampaign', 'hideRecipe', 'publishAnnouncement', 'refundPayment', 'resendEmail',
      'resolveRecipeReport', 'revokeSessions', 'setRole', 'setSponsorCampaignImage', 'setSponsorLogo', 'setSponsoredProductImage', 'setStatus', 'settleRefund',
      'supportClose', 'supportReply', 'unhideRecipe', 'unlock',
      'updateServicePlan', 'updateSponsor', 'updateSponsorCampaign', 'updateSponsoredProduct', 'viewHealth', 'withdrawAnnouncement',
    ]);
  });
});

describe('chapter 46: AuthService.stepUp', () => {
  const stored = (over: Record<string, unknown> = {}) => ({
    userId: UID,
    revokedAt: null,
    absoluteExpiresAt: new Date(NOW.getTime() + 3_600_000),
    user: {
      passwordHash: '$argon2id$h', lockedUntil: null, authVersion: 3, isActive: true, role: 'admin',
      emailDisplay: null, emailNormalized: 'admin@example.com', ...over,
    },
  });
  let tx: { user: { updateMany: jest.Mock }; auditEvent: { create: jest.Mock } };
  let prisma: {
    $transaction: jest.Mock;
    session: { findUnique: jest.Mock };
    user: { update: jest.Mock };
    auditEvent: { create: jest.Mock };
  };
  let hasher: { verify: jest.Mock };
  let jwt: { assertConfigured: jest.Mock; createAccessToken: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    tx = { user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }, auditEvent: { create: jest.fn() } };
    prisma = {
      $transaction: jest.fn((cb: (t: unknown) => Promise<unknown>) => cb(tx)),
      session: { findUnique: jest.fn().mockResolvedValue(stored()) },
      user: { update: jest.fn().mockResolvedValue({ failedLoginCount: 1 }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    hasher = { verify: jest.fn().mockResolvedValue(true) };
    jwt = {
      assertConfigured: jest.fn(),
      createAccessToken: jest.fn(() => ({ token: 'stepped', expiresIn: 900, expiresAt: new Date(NOW.getTime() + 900_000) })),
    };
    service = new AuthService(
      prisma as unknown as PrismaService,
      hasher as unknown as PasswordHasher,
      jwt as unknown as JwtTokenService,
      {} as never,
    );
  });
  afterEach(() => jest.useRealTimers());

  it('issues a token for the same session with the step-up time and audits it', async () => {
    const result = await service.stepUp({ id: UID, sessionId: SID }, 'right');
    expect(jwt.createAccessToken).toHaveBeenCalledWith(UID, NOW, { sid: SID, av: 3, stepUpAt: NOW });
    expect(result).toEqual({
      accessToken: 'stepped', tokenType: 'Bearer', expiresIn: 900,
      expiresAt: new Date(NOW.getTime() + 900_000).toISOString(),
      stepUpExpiresAt: new Date(NOW.getTime() + 300_000).toISOString(),
      user: { email: 'admin@example.com', role: 'admin' },
    });
    expect(result).not.toHaveProperty('refreshToken');
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: UID, failedLoginCount: { gt: 0 } }, data: { failedLoginCount: 0 },
    });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'auth.step_up', outcome: 'success', actorUserId: UID, sessionId: SID,
    });
  });

  it('a wrong password is 400 and counts toward the login lockout', async () => {
    hasher.verify.mockResolvedValue(false);
    const error = await service.stepUp({ id: UID, sessionId: SID }, 'wrong').catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ code: 'invalid_current_password' });
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: { failedLoginCount: { increment: 1 } } }));
    expect(prisma.auditEvent.create.mock.calls.at(-1)[0].data).toMatchObject({
      eventType: 'auth.step_up', outcome: 'failure', sessionId: SID,
    });
    expect(jwt.createAccessToken).not.toHaveBeenCalled();
  });

  it(`the ${MAX_FAILED_LOGINS}th wrong password locks the account for ${LOCKOUT_MS / 60000} minutes`, async () => {
    hasher.verify.mockResolvedValue(false);
    prisma.user.update.mockResolvedValueOnce({ failedLoginCount: MAX_FAILED_LOGINS });
    await service.stepUp({ id: UID, sessionId: SID }, 'wrong').catch(() => undefined);
    expect(prisma.user.update).toHaveBeenLastCalledWith({
      where: { id: UID },
      data: { failedLoginCount: 0, lockedUntil: new Date(NOW.getTime() + LOCKOUT_MS) },
    });
    const types = prisma.auditEvent.create.mock.calls.map((c) => c[0].data);
    expect(types).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventType: 'auth.account_locked', metadata: expect.objectContaining({ source: 'auth.step_up' }) }),
    ]));
  });

  it('while locked even the right password is refused with the same 400', async () => {
    prisma.session.findUnique.mockResolvedValue(stored({ lockedUntil: new Date(NOW.getTime() + 60_000) }));
    const error = await service.stepUp({ id: UID, sessionId: SID }, 'right').catch((e) => e);
    expect(error.getResponse()).toMatchObject({ code: 'invalid_current_password' });
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({ eventType: 'auth.step_up', outcome: 'blocked' });
    expect(jwt.createAccessToken).not.toHaveBeenCalled();
  });

  it('a revoked, foreign or expired session, or a disabled account, is 401 session_invalid', async () => {
    for (const row of [
      null,
      { ...stored(), revokedAt: NOW },
      { ...stored(), userId: SID },
      { ...stored(), absoluteExpiresAt: NOW },
      stored({ isActive: false }),
    ]) {
      prisma.session.findUnique.mockResolvedValueOnce(row);
      const error = await service.stepUp({ id: UID, sessionId: SID }, 'right').catch((e) => e);
      expect(error).toBeInstanceOf(UnauthorizedException);
    }
    expect(hasher.verify).not.toHaveBeenCalled();
  });
});
