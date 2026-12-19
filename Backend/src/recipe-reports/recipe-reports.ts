import { RateLimitRule } from '../common/rate-limit';

/** Ch.131: what a report is about (CHECK recipe_reports_category_check). */
export const REPORT_CATEGORIES = ['ingredients', 'nutrition', 'photo', 'translation', 'other'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

/** CHECK recipe_reports_status_check. */
export const REPORT_STATUSES = ['open', 'resolved', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/**
 * Reports per account or guest session per hour, and per address (G2: guests are
 * limited). No source: chosen so a person can report every dish of a 7-day plan
 * over a day, but a script cannot fill the administrators' list.
 */
export const RECIPE_REPORT_RATE_LIMIT = {
  name: 'recipe.report', limit: 10, ipLimit: 30, windowMs: 60 * 60_000,
} as const satisfies RateLimitRule;

export const REPORT_RESOLVED_EVENT = 'admin.recipe_report_resolved';
export const RECIPE_HIDDEN_EVENT = 'admin.recipe_hidden';
export const RECIPE_UNHIDDEN_EVENT = 'admin.recipe_unhidden';
