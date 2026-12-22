/**
 * Session and trial handling of the whole app (ch.79): the real App,
 * AuthProvider and client.ts on a fake API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, getSessionUser, guestToken, setSession } from './api/client';
import { App } from './App';
import { AuthProvider } from './auth/AuthProvider';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, code: string) => json(status, { error: { code, message: 'x' } });
const noContent = () => new Response(null, { status: 204 });
const tokens = (email: string) => ({
  accessToken: `token-${email}`, tokenType: 'Bearer' as const, expiresIn: 900, expiresAt: '2030-01-01T00:00:00Z',
  user: { email, role: 'user' },
});
const trial = (mealPlans: number) => ({
  remainingSeconds: 90_000, mealPlans, createdAt: '2026-11-30T00:00:00Z', expiresAt: '2026-12-07T00:00:00Z',
});

type Handler = (call: string, auth: string | undefined) => Response | undefined;
let handler: Handler;
let calls: string[];
let where: string;
let ask: ReturnType<typeof vi.fn>;

beforeEach(() => {
  calls = [];
  where = '';
  ask = vi.fn(() => true);
  localStorage.clear();
  sessionStorage.clear();
  setSession(null);
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('confirm', ask);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const call = `${init.method ?? 'GET'} ${url.replace('/api/v1', '')}`;
    calls.push(call);
    return handler(call, (init.headers as Record<string, string>).Authorization) ?? fail(404, 'not_found');
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  const location = useLocation();
  where = location.pathname + location.search;
  return null;
}

function open(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}><AuthProvider><Where /><App /></AuthProvider></MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

// A test here chains several waits of up to 5 s (lazy pages); the default 5 s for the whole test ran out when the
// machine was busy (22/12/2026: "sign in again instead of making them a Guest" took 5.06 s in a full run, 15/15 alone).
vi.setConfig({ testTimeout: 15_000 });

const count = (call: string) => calls.filter((c) => c === call).length;
const button = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 5000 });
/** Sign out is in the account menu of the top bar (ch.139). */
const signOut = async () => {
  fireEvent.click(await button('Account menu'));
  fireEvent.click(await button('Sign out'));
};

describe('another account signs in from another tab (L1)', () => {
  it('drops the cache and the open form, and names the new account', async () => {
    let cookie = 'a@example.com';
    handler = (call, auth) => {
      if (call === 'POST /auth/refresh') return json(200, tokens(cookie));
      if (auth !== `Bearer token-${cookie}`) return fail(401, 'session_invalid');
      if (call === 'GET /auth/me') return json(200, { email: cookie, role: 'user', emailVerified: true });
      return undefined;
    };
    const queryClient = open('/account');
    expect(await screen.findByText('a@example.com', undefined, { timeout: 5000 })).toBeTruthy();
    queryClient.setQueryData(['health-profile'], { weightKg: 55 });
    const passwordField = () => screen.getByLabelText(/^New password/) as HTMLInputElement;
    fireEvent.change(passwordField(), { target: { value: 'typed-by-a' } });

    cookie = 'b@example.com';
    await act(async () => {
      await expect(api('/me/health-profile', { method: 'PUT', body: {} })).rejects.toMatchObject({ code: 'account_changed' });
    });
    expect(count('PUT /me/health-profile')).toBe(1);
    expect((await screen.findByRole('alert')).textContent).toContain('You are now signed in as b@example.com');
    expect(await screen.findByText('b@example.com')).toBeTruthy();
    expect(passwordField().value).toBe('');
    expect(queryClient.getQueryData(['health-profile'])).toBeUndefined();

    // A later refresh of the same account keeps the message until it is dismissed.
    act(() => setSession(tokens(cookie), true));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/You are now signed in as/)).toBeNull();
  });
});

describe('the startup check gets no answer (L2)', () => {
  it.each([[429, 'rate_limited'], [503, 'service_unavailable']])('stays on the page after %i and can check again', async (status, code) => {
    let up = false;
    handler = (call) => {
      if (call === 'POST /auth/refresh') return up ? json(200, tokens('a@example.com')) : fail(status, code);
      return undefined;
    };
    open('/account?page=3');
    const again = await button('Check again');
    expect(where).toBe('/account?page=3');
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();

    up = true;
    fireEvent.click(again);
    expect(await screen.findByRole('heading', { name: 'Account' }, { timeout: 5000 })).toBeTruthy();
    expect(where).toBe('/account?page=3');
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  it('still sends a signed-out visitor to the sign-in page', async () => {
    handler = () => fail(401, 'session_invalid');
    open('/account');
    expect(await screen.findByRole('heading', { name: 'Sign in' }, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  it('does not show Guest data to the account found by checking again', async () => {
    guestToken.set('g');
    let up = false;
    handler = (call) => {
      if (call === 'POST /auth/refresh') return up ? json(200, tokens('a@example.com')) : fail(503, 'service_unavailable');
      if (call === 'GET /guest/session') return json(200, trial(2));
      return undefined;
    };
    const queryClient = open('/');
    const again = await button('Check again');
    queryClient.setQueryData(['meal-plans', 1], { items: ['guest plan'] });
    up = true;
    fireEvent.click(again);
    await button('Account menu');
    expect(queryClient.getQueryData(['meal-plans', 1])).toBeUndefined();
    expect(screen.queryByText(/You are now signed in as/)).toBeNull();
  });
});

describe('signing out (L4)', () => {
  it('says so when it failed, keeps the session, and works when tried again', async () => {
    let up = false;
    handler = (call) => {
      if (call === 'POST /auth/refresh') return json(200, tokens('a@example.com'));
      if (call === 'POST /auth/logout') return up ? noContent() : fail(503, 'service_unavailable');
      return undefined;
    };
    const queryClient = open('/');
    await signOut();
    expect((await screen.findByRole('alert')).textContent).toContain('You are still signed in on this browser.');
    expect(getSessionUser()?.email).toBe('a@example.com');

    queryClient.setQueryData(['health-profile'], { weightKg: 55 });
    up = true;
    await signOut();
    expect(await screen.findByRole('link', { name: 'Register' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(queryClient.getQueryData(['health-profile'])).toBeUndefined();
  });
});

describe('ending or replacing a trial (L5)', () => {
  const guest = (answer: Handler): Handler => (call, auth) =>
    (call === 'POST /auth/refresh' ? fail(401, 'session_invalid') : answer(call, auth));

  beforeEach(() => guestToken.set('old'));

  it('asks before ending the trial', async () => {
    handler = guest((call) => {
      if (call === 'GET /guest/session') return json(200, trial(4));
      return call === 'DELETE /guest/session' ? noContent() : undefined;
    });
    ask.mockReturnValueOnce(false);
    open('/');
    fireEvent.click(await button('End trial'));
    expect(ask.mock.calls[0][0]).toContain('permanently deleted');
    expect(count('DELETE /guest/session')).toBe(0);
    expect(guestToken.get()).toBe('old');

    fireEvent.click(screen.getByRole('button', { name: 'End trial' }));
    await waitFor(() => expect(guestToken.get()).toBeNull());
    expect(count('DELETE /guest/session')).toBe(1);
  });

  it.each([[403, 'guest_expired'], [503, 'service_unavailable']])('keeps the token when ending fails with %i', async (status, code) => {
    handler = guest((call) => {
      if (call === 'DELETE /guest/session') return fail(status, code);
      return call === 'GET /guest/session' ? json(200, trial(1)) : undefined;
    });
    open('/');
    fireEvent.click(await button('End trial'));
    expect((await screen.findByRole('alert')).textContent).toContain('Your trial was not ended.');
    expect(guestToken.get()).toBe('old');
    expect(screen.getByRole('button', { name: 'End trial' })).toBeTruthy();
  });

  it('forgets a token the server does not know', async () => {
    handler = guest(() => fail(401, 'invalid_guest_token'));
    open('/');
    fireEvent.click(await button('End trial'));
    await waitFor(() => expect(guestToken.get()).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks before an expired trial is replaced or discarded', async () => {
    handler = guest((call) => (call === 'GET /guest/session' ? fail(403, 'guest_expired') : undefined));
    ask.mockReturnValue(false);
    open('/');
    fireEvent.click(await button('start a new session'));
    fireEvent.click(await button('discard the old session'));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(count('POST /guest/sessions')).toBe(0);
    expect(guestToken.get()).toBe('old');
  });

  it('reports a failed start and keeps the old token; a new session reloads the page data', async () => {
    let up = false;
    handler = guest((call) => {
      if (call === 'POST /guest/sessions') {
        return up ? json(201, { guestToken: 'new', expiresAt: '2030-01-01T00:00:00Z' }) : fail(429, 'rate_limited');
      }
      if (guestToken.get() === 'old') return fail(403, 'guest_expired');
      if (call === 'GET /guest/session') return json(200, trial(0));
      return call.startsWith('GET /meal-plans') ? json(200, { items: [], page: 1, limit: 20, total: 0 }) : undefined;
    });
    open('/meal-plans');
    const start = await button('start a new session');
    await waitFor(() => expect(calls.some((c) => c.startsWith('GET /meal-plans'))).toBe(true));
    fireEvent.click(start);
    expect(await screen.findByText(/A new session was not started\./)).toBeTruthy();
    expect(guestToken.get()).toBe('old');

    const before = calls.filter((c) => c.startsWith('GET /meal-plans')).length;
    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'start a new session' }));
    expect(await screen.findByText(/You are trying the app as a Guest/)).toBeTruthy();
    expect(guestToken.get()).toBe('new');
    await waitFor(() =>
      expect(calls.filter((c) => c.startsWith('GET /meal-plans')).length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText(/trial session has expired/)).toBeNull());
  });
});

describe('a trial and an account on one browser (ch.82)', () => {
  const PLANS = { items: [], page: 1, limit: 20, total: 0 };
  let guestHeaders: (string | undefined)[];

  beforeEach(() => {
    guestToken.set('g');
    guestHeaders = [];
    handler = (call) => {
      if (call === 'POST /auth/refresh') return fail(401, 'session_invalid');
      if (call === 'POST /auth/login') return json(200, tokens('a@example.com'));
      if (call === 'POST /auth/logout') return noContent();
      if (call === 'GET /guest/session') return json(200, trial(1));
      return call.startsWith('GET /meal-plans') ? json(200, PLANS) : undefined;
    };
    const answer = fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      guestHeaders.push((init.headers as Record<string, string>)['X-Guest-Token']);
      return answer(url, init);
    });
  });

  async function signIn() {
    fireEvent.change(await screen.findByLabelText('Email', undefined, { timeout: 5000 }), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.submit(screen.getByLabelText('Email').closest('form')!);
    await button('Account menu');
  }

  it('keeps the trial out of the account, and signing out does not turn into Guest', async () => {
    open('/login');
    expect(await screen.findByText(/are not added to your account/, undefined, { timeout: 5000 })).toBeTruthy();
    await signIn();
    expect(screen.queryByText(/Moved/)).toBeNull();
    expect(screen.queryByText(/You are trying the app as a Guest/)).toBeNull();

    const before = guestHeaders.length;
    fireEvent.click(screen.getByRole('link', { name: 'Meal plans' }));
    await waitFor(() => expect(calls.some((c) => c.startsWith('GET /meal-plans'))).toBe(true));
    await signOut();
    expect(await screen.findByRole('heading', { name: 'Sign in' }, { timeout: 5000 })).toBeTruthy();
    expect(where).toBe('/login');
    expect(guestHeaders.slice(before).filter(Boolean)).toEqual([]);

    fireEvent.click(screen.getByRole('link', { name: 'Food Recommender' }));
    expect(screen.queryByRole('button', { name: /Try without an account/ })).toBeNull();
    fireEvent.click(await button('Continue your trial'));
    expect(await screen.findByText(/You are trying the app as a Guest/)).toBeTruthy();
    expect(where).toBe('/meal-plans');
    expect(guestHeaders.at(-1)).toBe('g');
  });

  it('asks a visitor whose session ended to sign in again instead of making them a Guest', async () => {
    open('/login');
    await signIn();
    fireEvent.click(screen.getByRole('link', { name: 'Meal plans' }));
    // Lazy page: under load (JSON reporter, ch.118) the default 1 s was too short.
    await waitFor(() => expect(where).toBe('/meal-plans'), { timeout: 5000 });
    act(() => setSession(null, true));
    expect(await screen.findByRole('heading', { name: 'Sign in' }, { timeout: 5000 })).toBeTruthy();
    expect(guestToken.trial()).toBe('paused');
  });

  it('follows a trial that another tab paused', async () => {
    open('/');
    await button('End trial');
    guestToken.pause();
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'frs_guest_token' })); });
    expect(await button('Continue your trial')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End trial' })).toBeNull();
  });
});
