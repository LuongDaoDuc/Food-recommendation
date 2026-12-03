import { ConfigService } from '@nestjs/config';
import { SESSION_TTL_MS } from './auth.service';

/**
 * Refresh token transport for the browser client (B5).
 *
 * - login/refresh always set an HttpOnly cookie scoped to /api/v1/auth, so
 *   page scripts never see the refresh token.
 * - A client that sends `X-Auth-Transport: cookie` gets no refreshToken in the
 *   JSON body, and may call refresh/logout without a body: the token is read
 *   from the cookie. Requiring that custom header for cookie use forces a CORS
 *   preflight (only WEB_ORIGINS pass), which together with SameSite=Strict
 *   blocks cross-site request forgery.
 * - Clients without the header (Swagger, scripts) keep the JSON-body flow.
 */
export const REFRESH_COOKIE_NAME = 'frs_refresh';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';
export const AUTH_TRANSPORT_HEADER = 'x-auth-transport';

export function usesCookieTransport(headers: Record<string, string | string[] | undefined>): boolean {
  const value = headers[AUTH_TRANSPORT_HEADER];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim().toLowerCase() === 'cookie';
}

/** Value of one cookie from a Cookie header, or undefined. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** AUTH_COOKIE_SECURE=true|false; defaults to true outside development/test. */
export function cookieSecure(config: ConfigService): boolean {
  const raw = config.get<string | boolean>('AUTH_COOKIE_SECURE');
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return config.get<string>('NODE_ENV', 'development') === 'production';
}

export function buildRefreshCookie(token: string, secure: boolean, maxAgeMs = SESSION_TTL_MS): string {
  return [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    `Path=${REFRESH_COOKIE_PATH}`,
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearRefreshCookie(secure: boolean): string {
  return [
    `${REFRESH_COOKIE_NAME}=`,
    `Path=${REFRESH_COOKIE_PATH}`,
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}
