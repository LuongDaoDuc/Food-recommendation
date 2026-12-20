/**
 * HTTP client for /api/v1.
 *
 * - The access token lives only in memory; the refresh token is an HttpOnly
 *   cookie the page cannot read. Every auth call sends
 *   "X-Auth-Transport: cookie" so the Backend uses (and keeps) the cookie.
 * - Refresh is single-flight: concurrent 401s share one refresh, and a Web
 *   Lock serialises refreshes across tabs. Two parallel refreshes with the
 *   same token would be treated as reuse and revoke the session.
 * - Only a 401 from the refresh means "signed out". A rate limit, a server
 *   error or no network keeps the session and rejects instead (ch.79).
 * - The cookie is shared by all tabs, so a refresh can return another account.
 *   A request is never repeated as an account other than the one that sent it.
 * - The guest token (X-Guest-Token) is kept in localStorage for the 3-day trial.
 *   Trial data never becomes account data (ch.82): when an account signs in,
 *   the token is set aside ("paused") and not sent until the visitor, signed
 *   out, chooses to continue the trial.
 */

import { reviveRecipeNames } from '../recipeName';

export const API_BASE = '/api/v1';
export const GUEST_KEY = 'frs_guest_token';
const PAUSED_GUEST_KEY = 'frs_guest_paused';
const REFRESH_LOCK = 'frs-refresh';

export interface ApiErrorBody {
  code?: string;
  message?: string | string[];
  details?: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface SessionUser {
  email: string;
  role: string;
}

export interface TokenResponse {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  expiresAt: string;
  user: SessionUser;
}

/** `viaRefresh`: the change came from the shared cookie, not from an action in this tab. */
type Listener = (user: SessionUser | null, viaRefresh: boolean) => void;

let accessToken: string | null = null;
let currentUser: SessionUser | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<Listener>();

export function onSessionChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setSession(tokens: TokenResponse | null, viaRefresh = false): void {
  accessToken = tokens?.accessToken ?? null;
  currentUser = tokens?.user ?? null;
  if (tokens) guestToken.pause(); // so that a later sign-out cannot turn into Guest by itself
  listeners.forEach((listener) => listener(currentUser, viaRefresh));
}

export function getSessionUser(): SessionUser | null {
  return currentUser;
}

/** `active`: this browser is using its trial. `paused`: it has one, set aside by a sign-in. */
export type Trial = 'none' | 'active' | 'paused';

export const guestToken = {
  get: (): string | null => localStorage.getItem(GUEST_KEY),
  set: (token: string): void => localStorage.setItem(GUEST_KEY, token),
  clear: (): void => localStorage.removeItem(GUEST_KEY),
  trial: (): Trial => {
    if (localStorage.getItem(GUEST_KEY) !== null) return 'active';
    return localStorage.getItem(PAUSED_GUEST_KEY) !== null ? 'paused' : 'none';
  },
  pause: (): void => {
    const token = localStorage.getItem(GUEST_KEY);
    if (token === null) return;
    localStorage.setItem(PAUSED_GUEST_KEY, token);
    localStorage.removeItem(GUEST_KEY);
  },
  resume: (): void => {
    const token = localStorage.getItem(PAUSED_GUEST_KEY);
    if (token === null || localStorage.getItem(GUEST_KEY) !== null) return;
    localStorage.setItem(GUEST_KEY, token);
    localStorage.removeItem(PAUSED_GUEST_KEY);
  },
};

async function parseError(response: Response): Promise<ApiError> {
  // Backend error envelope: { statusCode, error: { code, message, details }, timestamp }
  let body: ApiErrorBody = {};
  try {
    const json = (await response.json()) as { error?: ApiErrorBody };
    body = json.error && typeof json.error === 'object' ? json.error : {};
  } catch {
    // non-JSON error (proxy down, HTML page)
  }
  const message = Array.isArray(body.message) ? body.message.join('; ') : body.message;
  return new ApiError(
    response.status,
    body.code ?? `http_${response.status}`,
    message ?? response.statusText ?? 'Request failed',
    body.details,
  );
}

async function callRefresh(): Promise<boolean> {
  const response = await fetch(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-Auth-Transport': 'cookie' },
  });
  if (response.status === 401) {
    setSession(null, true);
    return false;
  }
  if (!response.ok) throw await parseError(response);
  setSession((await response.json()) as TokenResponse, true);
  return true;
}

const locks = () => (typeof navigator !== 'undefined' ? navigator.locks : undefined);

/**
 * One refresh at a time, in this tab and across tabs. true: refreshed; false:
 * there is no valid session (signed out). Rejects when the server could not
 * answer; the session is then unchanged.
 */
export function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    const run: Promise<boolean> = locks()?.request(REFRESH_LOCK, () => callRefresh()) ?? callRefresh();
    refreshing = run.finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/**
 * Run `action` when no refresh is in progress. Signing out needs this: a
 * refresh that finishes later would put a valid cookie back.
 */
export async function withoutRefresh<T>(action: () => Promise<T>): Promise<T> {
  const manager = locks();
  if (manager) return await manager.request(REFRESH_LOCK, () => action());
  await refreshing?.catch(() => {});
  return action();
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** The answer is trial data when no account is signed in: never give it to an account. */
  guest?: boolean;
  /** Auth endpoints: never retry through a refresh. */
  noRefresh?: boolean;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return `${API_BASE}${path}${qs ? `?${qs}` : ''}`;
}

const accountChanged = () =>
  new ApiError(401, 'account_changed', 'The signed-in account changed while the request was running');

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const sentBy = currentUser?.email ?? null;
  const sentByGuest = options.guest === true && sentBy === null;
  const otherAccount = () =>
    currentUser !== null && (sentBy === null ? sentByGuest : currentUser.email !== sentBy);
  const send = async (): Promise<Response> => {
    const headers: Record<string, string> = { 'X-Auth-Transport': 'cookie' };
    // Ch.142: a FormData body (picture upload) sets its own multipart boundary.
    const form = options.body instanceof FormData;
    if (options.body !== undefined && !form) headers['Content-Type'] = 'application/json';
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const guest = guestToken.get();
    if (guest && !accessToken && !path.startsWith('/auth/')) headers['X-Guest-Token'] = guest;
    return fetch(buildUrl(path, options.query), {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body: options.body === undefined ? undefined : form ? (options.body as FormData) : JSON.stringify(options.body),
    });
  };

  let response = await send();
  if (response.status === 401 && sentBy !== null && accessToken && !options.noRefresh && !otherAccount()) {
    const refreshed = await refreshSession();
    if (refreshed && !otherAccount()) response = await send();
  }
  if (!response.ok && !otherAccount()) throw await parseError(response);
  // Ch.148: recipe names are tidied once here (recipeName.ts), for every page.
  const body = response.ok && response.status !== 204
    ? (JSON.parse(await response.text(), reviveRecipeNames) as T) : (undefined as T);
  // Also for a success: the answer belongs to the previous account and must
  // not reach the pages (or the cache) of the new one.
  if (otherAccount()) throw accountChanged();
  return body;
}
