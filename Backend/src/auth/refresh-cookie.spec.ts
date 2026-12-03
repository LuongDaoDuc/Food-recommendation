import { ConfigService } from '@nestjs/config';
import {
  buildRefreshCookie,
  clearRefreshCookie,
  cookieSecure,
  readCookie,
  usesCookieTransport,
} from './refresh-cookie';

const config = (values: Record<string, unknown>) =>
  ({ get: (key: string, fallback?: unknown) => values[key] ?? fallback }) as unknown as ConfigService;

describe('refresh cookie helpers', () => {
  it('builds an HttpOnly, SameSite=Strict cookie scoped to /api/v1/auth', () => {
    const cookie = buildRefreshCookie('sid.secret', false, 7 * 24 * 3600 * 1000);
    expect(cookie).toBe('frs_refresh=sid.secret; Path=/api/v1/auth; Max-Age=604800; HttpOnly; SameSite=Strict');
    expect(buildRefreshCookie('a', true)).toContain('; Secure');
    expect(clearRefreshCookie(false)).toContain('Max-Age=0');
  });

  it('reads one cookie among several and ignores malformed parts', () => {
    expect(readCookie('a=1; frs_refresh=sid.sec%2Fret; b=2', 'frs_refresh')).toBe('sid.sec/ret');
    expect(readCookie('junk; frs_refresh_x=1', 'frs_refresh')).toBeUndefined();
    expect(readCookie(undefined, 'frs_refresh')).toBeUndefined();
    expect(readCookie('frs_refresh=%E0%A4%A', 'frs_refresh')).toBeUndefined();
  });

  it('only treats "X-Auth-Transport: cookie" as the cookie transport', () => {
    expect(usesCookieTransport({ 'x-auth-transport': 'cookie' })).toBe(true);
    expect(usesCookieTransport({ 'x-auth-transport': ' Cookie ' })).toBe(true);
    expect(usesCookieTransport({ 'x-auth-transport': 'body' })).toBe(false);
    expect(usesCookieTransport({})).toBe(false);
  });

  it('defaults Secure to production only, with an explicit override', () => {
    expect(cookieSecure(config({ NODE_ENV: 'development' }))).toBe(false);
    expect(cookieSecure(config({ NODE_ENV: 'production' }))).toBe(true);
    expect(cookieSecure(config({ NODE_ENV: 'development', AUTH_COOKIE_SECURE: 'true' }))).toBe(true);
  });
});
