import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, getSessionUser, guestToken, refreshSession, setSession, TokenResponse } from './client';
import { authApi } from './endpoints';

const tokens = (access: string): TokenResponse => ({
  accessToken: access, tokenType: 'Bearer', expiresIn: 900, expiresAt: new Date().toISOString(),
  user: { email: 'a@example.com', role: 'user' },
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Call = { url: string; init: RequestInit };
let calls: Call[];
const headersOf = (call: Call) => call.init.headers as Record<string, string>;

beforeEach(() => {
  calls = [];
  localStorage.clear();
  setSession(null);
});
afterEach(() => vi.unstubAllGlobals());

function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  }));
}

describe('api client', () => {
  it('shares one refresh between concurrent callers (single-flight)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    stubFetch(async () => {
      await gate;
      return json(200, tokens('new'));
    });
    const all = Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    release();
    expect(await all).toEqual([true, true, true]);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(headersOf(calls[0])['X-Auth-Transport']).toBe('cookie');
    expect(calls[0].init.body).toBeUndefined(); // token travels only in the HttpOnly cookie
  });

  it('refreshes once on 401 and retries the request with the new token', async () => {
    setSession(tokens('old'));
    stubFetch((url, init) => {
      if (url.endsWith('/auth/refresh')) return json(200, tokens('new'));
      const auth = (init.headers as Record<string, string>).Authorization;
      return auth === 'Bearer new' ? json(200, { ok: true }) : json(401, { error: { code: 'unauthorized', message: 'x' } });
    });
    const results = await Promise.all([api('/me/profile'), api('/meal-plans')]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('signs out when the refresh fails and surfaces the original 401', async () => {
    setSession(tokens('old'));
    stubFetch((url) =>
      url.endsWith('/auth/refresh')
        ? json(401, { error: { code: 'unauthorized', message: 'Session is no longer valid' } })
        : json(401, { error: { code: 'unauthorized', message: 'expired' } }));
    await expect(api('/me/profile')).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    // No second refresh once signed out.
    await expect(api('/me/profile')).rejects.toBeInstanceOf(ApiError);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it.each([429, 500, 503])('keeps the session when the refresh answers %i, and reports that error', async (status) => {
    setSession(tokens('old'));
    stubFetch((url) =>
      url.endsWith('/auth/refresh')
        ? json(status, { error: { code: 'temporary', message: 'x' } })
        : json(401, { error: { code: 'unauthorized', message: 'expired' } }));
    await expect(api('/me/profile')).rejects.toMatchObject({ status, code: 'temporary' });
    expect(getSessionUser()).toEqual({ email: 'a@example.com', role: 'user' });
    // The next request may try again (the failed refresh is not remembered).
    await expect(api('/me/profile')).rejects.toMatchObject({ status });
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(2);
  });

  it('keeps the session when the refresh cannot reach the server', async () => {
    setSession(tokens('old'));
    stubFetch(() => { throw new TypeError('Failed to fetch'); });
    await expect(refreshSession()).rejects.toBeInstanceOf(TypeError);
    expect(getSessionUser()?.email).toBe('a@example.com');
  });

  it('never repeats a request as another account', async () => {
    setSession(tokens('old'));
    const other = { ...tokens('other'), user: { email: 'b@example.com', role: 'user' } };
    stubFetch((url) => (url.endsWith('/auth/refresh')
      ? json(200, other)
      : json(401, { error: { code: 'session_invalid', message: 'x' } })));
    const results = await Promise.allSettled([
      api('/me/health-profile', { method: 'PUT', body: { weightKg: 55 } }),
      api('/me/profile'),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'account_changed' } });
    }
    const sent = calls.filter((c) => !c.url.endsWith('/auth/refresh'));
    expect(sent).toHaveLength(2);
    expect(sent.every((c) => headersOf(c).Authorization === 'Bearer old')).toBe(true);
  });

  it('does not hand an answer for the previous account to the new one', async () => {
    setSession(tokens('old'));
    stubFetch(() => {
      setSession({ ...tokens('other'), user: { email: 'b@example.com', role: 'user' } });
      return json(200, { weightKg: 55 });
    });
    await expect(api('/me/health-profile')).rejects.toMatchObject({ code: 'account_changed' });
  });

  it('signs out only after a running refresh has finished', async () => {
    setSession(tokens('old'));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    stubFetch(async (url) => {
      if (!url.endsWith('/auth/refresh')) return new Response(null, { status: 204 });
      await gate;
      return json(200, tokens('new'));
    });
    const refresh = refreshSession();
    const logout = authApi.logout();
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/auth/refresh']);
    release();
    await Promise.all([refresh, logout]);
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/auth/refresh', '/api/v1/auth/logout']);
    expect(getSessionUser()).toBeNull();
  });

  it('reads the Backend error envelope including validation details', async () => {
    stubFetch(() => json(400, {
      statusCode: 400,
      error: { code: 'validation_failed', message: 'Validation failed.', details: [{ field: 'days', messages: ['max 7'] }] },
    }));
    const error = await api('/meal-plans', { method: 'POST', body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'validation_failed', details: [{ field: 'days', messages: ['max 7'] }] });
  });

  it('sends X-Guest-Token for guests but not with a signed-in account', async () => {
    guestToken.set('guest-123');
    stubFetch(() => json(200, {}));
    await api('/meal-plans', { guest: true });
    expect(headersOf(calls[0])['X-Guest-Token']).toBe('guest-123');
    setSession(tokens('acc'));
    await api('/me/profile');
    expect(headersOf(calls[1])['X-Guest-Token']).toBeUndefined();
    expect(headersOf(calls[1]).Authorization).toBe('Bearer acc');
  });

  it('never sends the trial with a sign-in, and pauses it (ch.82)', async () => {
    guestToken.set('guest-123');
    stubFetch((url) => (url.endsWith('/auth/login') ? json(200, tokens('acc')) : json(200, {})));
    await authApi.login('a@example.com', 'pw');
    await api('/meal-plans', { guest: true });
    expect(calls.map((c) => headersOf(c)['X-Guest-Token'])).toEqual([undefined, undefined]);
    expect([guestToken.get(), guestToken.trial()]).toEqual([null, 'paused']);

    setSession(null);
    await api('/recipes');
    expect(headersOf(calls[2])['X-Guest-Token']).toBeUndefined();
    guestToken.resume();
    await api('/meal-plans', { guest: true });
    expect(headersOf(calls[3])['X-Guest-Token']).toBe('guest-123');
  });

  it('keeps the trial in use when the sign-in fails', async () => {
    guestToken.set('guest-123');
    stubFetch(() => json(401, { error: { code: 'invalid_credentials', message: 'x' } }));
    await expect(authApi.login('a@example.com', 'pw')).rejects.toMatchObject({ status: 401 });
    expect(guestToken.trial()).toBe('active');
  });

  it('does not hand a late Guest answer to the account that signed in', async () => {
    guestToken.set('guest-123');
    stubFetch(() => {
      setSession(tokens('acc'));
      return json(200, { id: 'guest-plan' });
    });
    await expect(api('/meal-plans', { method: 'POST', body: {}, guest: true }))
      .rejects.toMatchObject({ code: 'account_changed' });
  });

  it('builds query strings without empty values', async () => {
    stubFetch(() => json(200, {}));
    await api('/recommendations', { query: { limit: 12, category: '', calorieAware: undefined } });
    expect(calls[0].url).toBe('/api/v1/recommendations?limit=12');
  });
});
