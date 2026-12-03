import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RateLimiter, RateLimitGuard, RateLimitRule, SharedRateLimiter } from './rate-limit';

describe('RateLimitGuard limits per caller and per address (ch.84)', () => {
  const rule: RateLimitRule = { name: 'ml.test', limit: 2, ipLimit: 5, windowMs: 60_000 };

  function setup(used: RateLimitRule) {
    const memory = new RateLimiter();
    const limiter = {
      hit: async (name: string, key: string, limit: number, windowMs: number) =>
        memory.hit(`${name}:${key}`, limit, windowMs),
    } as unknown as SharedRateLimiter;
    const guard = new RateLimitGuard({ get: () => used } as unknown as Reflector, limiter);
    guard.enabled = true;
    return async (request: object) => {
      const context = {
        getHandler: () => null,
        switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader: () => undefined }) }),
      } as unknown as ExecutionContext;
      return guard.canActivate(context).catch((error: { getStatus(): number }) => error.getStatus());
    };
  }

  it('counts each account and guest session on its own, and then the shared address', async () => {
    const call = setup(rule);
    const anna = { ip: '10.0.0.1', user: { id: 'anna' } };
    const guest = { ip: '10.0.0.1', guest: { id: 'anna' } }; // same id, another kind of caller
    expect([await call(anna), await call(anna), await call(anna)]).toEqual([true, true, 429]);
    expect([await call(guest), await call(guest)]).toEqual([true, true]);
    // Four allowed requests from the address so far: one more caller gets one, the next gets none.
    expect(await call({ ip: '10.0.0.1', guest: { id: 'b' } })).toBe(true);
    expect(await call({ ip: '10.0.0.1', guest: { id: 'c' } })).toBe(429);
    expect(await call({ ip: '10.0.0.2', guest: { id: 'c' } })).toBe(true);
  });

  it('counts per address without ipLimit, also for signed-in callers', async () => {
    const call = setup({ name: 'x', limit: 1, windowMs: 60_000 });
    expect(await call({ ip: '10.0.0.1', user: { id: 'anna' } })).toBe(true);
    expect(await call({ ip: '10.0.0.1', user: { id: 'ben' } })).toBe(429);
  });
});
