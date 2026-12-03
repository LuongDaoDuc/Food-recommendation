import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { AdminController } from '../admin/admin.controller';
import { HealthController } from '../health/health.controller';
import { MealPlansController } from '../meal-plans/meal-plans.controller';
import { NutritionController } from '../nutrition/nutrition.controller';
import { ProfilesController } from '../profiles/profiles.controller';
import { RecipesController } from '../recipes/recipes.controller';
import { RecommendationsController } from '../recommendations/recommendations.controller';
import { ACCESS_KEY, AccessLevel, AuthenticatedRequest } from './access';
import { AccessGuard } from './access.guard';
import { AuthController } from './auth.controller';
import { GuestController } from './guest.controller';

const UID = '33333333-3333-4333-8333-333333333333';
const GID = '44444444-4444-4444-8444-444444444444';

function context(levels: AccessLevel[] | undefined, headers: Record<string, string>) {
  const request = { headers } as unknown as AuthenticatedRequest;
  const ctx = {
    getType: () => 'http',
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const reflector = { getAllAndOverride: () => levels } as unknown as Reflector;
  return { ctx, request, reflector };
}

function guard(
  reflector: Reflector,
  opts: { role?: string | null; guest?: 'ok' | 'expired' | 'invalid' } = {},
) {
  const jwt = { verifyAccessToken: jest.fn(() => (opts.role ? { sub: UID, sid: 's', av: 1 } : null)) };
  const sessions = { validate: jest.fn(async () => (opts.role ? { id: UID, role: opts.role, sessionId: 's' } : null)) };
  const guests = {
    validate: jest.fn(async () =>
      opts.guest === 'ok' || opts.guest === 'expired'
        ? { status: opts.guest, id: GID, expiresAt: new Date() }
        : { status: 'invalid' }),
  };
  return new AccessGuard(reflector, jwt as never, sessions as never, guests as never);
}

const BEARER = { authorization: 'Bearer token' };
const GUEST = { 'x-guest-token': 'guest-token' };

describe('AccessGuard decision table', () => {
  // [route levels, caller, expected]
  const cases: Array<[AccessLevel[], string, Record<string, string>, { role?: string; guest?: 'ok' | 'expired' }, string]> = [
    [['public'], 'anonymous', {}, {}, 'allow'],
    [['public'], 'expired guest', GUEST, { guest: 'expired' }, 'allow'],
    [['guest', 'user'], 'anonymous', {}, {}, '401'],
    [['guest', 'user'], 'guest', GUEST, { guest: 'ok' }, 'allow'],
    [['guest', 'user'], 'expired guest', GUEST, { guest: 'expired' }, '403 guest_expired'],
    [['guest', 'user'], 'user', BEARER, { role: 'user' }, 'allow'],
    [['guest', 'user'], 'admin', BEARER, { role: 'admin' }, 'allow'],
    [['user'], 'guest', GUEST, { guest: 'ok' }, '403 account_required'],
    [['user'], 'user', BEARER, { role: 'user' }, 'allow'],
    [['user'], 'admin', BEARER, { role: 'admin' }, 'allow'],
    [['admin'], 'user', BEARER, { role: 'user' }, '403 admin_required'],
    [['admin'], 'admin', BEARER, { role: 'admin' }, 'allow'],
    [['admin'], 'guest', GUEST, { guest: 'ok' }, '403 account_required'],
    [['guest'], 'user', BEARER, { role: 'user' }, '403 guest_only'],
    [['user'], 'revoked session', BEARER, {}, '401'],
  ];

  it.each(cases)('%j called by %s', async (levels, _caller, headers, opts, expected) => {
    const { ctx, reflector } = context(levels, headers);
    const g = guard(reflector, opts);
    if (expected === 'allow') {
      await expect(g.canActivate(ctx)).resolves.toBe(true);
    } else if (expected === '401') {
      await expect(g.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    } else {
      const error = await g.canActivate(ctx).catch((e) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ code: expected.split(' ')[1] });
    }
  });

  it('denies a route without an access policy (default deny)', async () => {
    const { ctx, reflector } = context(undefined, BEARER);
    await expect(guard(reflector, { role: 'admin' }).canActivate(ctx)).rejects.toThrow('No access policy');
  });

  it('attaches the principal for the controllers', async () => {
    const asUser = context(['user'], BEARER);
    await guard(asUser.reflector, { role: 'user' }).canActivate(asUser.ctx);
    expect(asUser.request.user).toEqual({ id: UID, role: 'user', sessionId: 's' });
    const asGuest = context(['guest'], GUEST);
    await guard(asGuest.reflector, { guest: 'ok' }).canActivate(asGuest.ctx);
    expect(asGuest.request.guest?.id).toBe(GID);
  });
});

describe('access policy coverage', () => {
  const controllers = [
    AuthController, GuestController, HealthController, NutritionController, ProfilesController,
    RecipesController, RecommendationsController, MealPlansController, AdminController,
  ];

  it('every route declares @Access (method or controller)', () => {
    const missing: string[] = [];
    for (const controller of controllers) {
      const classLevels = Reflect.getMetadata(ACCESS_KEY, controller);
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = (controller.prototype as unknown as Record<string, unknown>)[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue; // not a route
        if (!Reflect.getMetadata(ACCESS_KEY, handler) && !classLevels) missing.push(`${controller.name}.${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
