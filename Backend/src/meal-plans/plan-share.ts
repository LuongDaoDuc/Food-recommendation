import { createHash, randomBytes } from 'node:crypto';
import { RateLimitRule } from '../common/rate-limit';

/** Ch.150 (U20): a share link works for 30 days; a new link replaces the old one. */
export const SHARE_LINK_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 32 random bytes, base64url: 43 characters. */
export const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function newShareToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only this is stored, so the database cannot give the link back. */
export function shareTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function shareExpiry(now: Date): Date {
  return new Date(now.getTime() + SHARE_LINK_DAYS * DAY_MS);
}

/** Reading a shared plan needs no sign-in, so it is counted per address. */
export const SHARED_PLAN_RATE_LIMIT = { name: 'plan.shared_read', limit: 60, windowMs: 60_000 } as const satisfies RateLimitRule;
