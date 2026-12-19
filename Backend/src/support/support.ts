import { RateLimitRule } from '../common/rate-limit';

/** Ch.132: what a question is about (CHECK support_tickets_category_check). */
export const SUPPORT_CATEGORIES = ['account', 'meal_plans', 'recipes', 'other'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/** open = waits for an administrator; answered = waits for the person (CHECK support_tickets_status_check). */
export const SUPPORT_STATUSES = ['open', 'answered', 'closed'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/**
 * Questions not closed yet, per account or guest session. No source: enough
 * for a few different problems at once, without one person filling the inbox.
 */
export const MAX_OPEN_SUPPORT_TICKETS = 3;

/** An answer e-mail not delivered within this time is dropped (the outbox purges it). */
export const SUPPORT_REPLY_EMAIL_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * G4: guests are limited. New questions per account or guest session per hour,
 * and per address. No source, like the recipe-report limit (ch.131).
 */
export const SUPPORT_CREATE_RATE_LIMIT = {
  name: 'support.create', limit: 5, ipLimit: 20, windowMs: 60 * 60_000,
} as const satisfies RateLimitRule;

/** Follow-up messages and closing, per account or guest session per hour. */
export const SUPPORT_MESSAGE_RATE_LIMIT = {
  name: 'support.message', limit: 20, ipLimit: 60, windowMs: 60 * 60_000,
} as const satisfies RateLimitRule;

export const SUPPORT_REPLIED_EVENT = 'admin.support_replied';
export const SUPPORT_CLOSED_EVENT = 'admin.support_closed';
