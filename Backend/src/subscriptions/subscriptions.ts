/**
 * Chapter 136 (U11, A8 part 1): Free and Premium.
 * User decisions 2026-12-20: Free only limits the number of meal plans a month (8, ch.145: 4; counting new plans, plans made
 * again from an old one and rebuilt plans; swapping one dish does not count). Allergy and condition filters, upper
 * limits and nutrient targets are the same on both. Excel stays free. Guests are unchanged and have no Premium.
 * The payment gateway is decided later, so nothing can be bought yet.
 */
export const FREE_MONTHLY_PLANS = 4;

/**
 * Chapter 145 (user decision 2026-12-20, group B after grading the paid pages): Free is cut to 4 plans a month (was
 * 8: 8 x 7 days covered 56 days, so Premium gave little). Premium adds variety and length; safety and nutrition stay
 * the same on both tiers (no target, limit or filter depends on the tier).
 *   - days of one plan: Free 7 (as before), Premium 14 (held-out check premium_plan_check_ch145.json);
 *   - a new plan avoids the dishes of the latest plans: Free 2 (ch.107), Premium 5.
 * Guests keep 3 days (GUEST_MAX_PLAN_DAYS) and no avoiding.
 * Ch.166 (user request 2026-12-21): the 12-month plan makes plans of up to 28 days (four weeks), for accounts
 * SubscriptionsService.hasYearPlan accepts; held-out check year_plan_check_ch166*.json.
 */
export const FREE_MAX_PLAN_DAYS = 7;
export const PREMIUM_MAX_PLAN_DAYS = 14;
export const YEAR_MAX_PLAN_DAYS = 28;
export const FREE_PLANS_AVOIDED = 2;
export const PREMIUM_PLANS_AVOIDED = 5;

// Chapter 137: whether Premium can be bought now depends on the VNPay settings (VnpayClient.open), not a constant.

export const SERVICE_PLAN_CODES = ['premium_month', 'premium_year'] as const;
export type ServicePlanCode = (typeof SERVICE_PLAN_CODES)[number];

/** Same bounds as the database check (a team choice, no source). */
export const MIN_PRICE_VND = 1000;
export const MAX_PRICE_VND = 10_000_000;
/** A discount is at most 90 %, so Premium is never given away by a code (a team choice, no source). */
export const MAX_DISCOUNT_PERCENT = 90;
export const MAX_DISCOUNT_DAYS = 365;
export const DISCOUNT_CODE_PATTERN = /^[A-Z0-9]{4,32}$/;

export const SERVICE_PLAN_UPDATED_EVENT = 'admin.service_plan_updated';
export const DISCOUNT_CODE_CREATED_EVENT = 'admin.discount_code_created';
export const DISCOUNT_CODE_DISABLED_EVENT = 'admin.discount_code_disabled';

/** "YYYY-MM-01" of the month `day` ("YYYY-MM-DD") is in, and of the month after it. */
export function monthOf(day: string): { month: string; next: string } {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return { month: `${day.slice(0, 7)}-01`, next: `${nextYear}-${String(nextMonth).padStart(2, '0')}-01` };
}

/** Where an account's Premium period is in force at `now`. */
export const activeSubscription = (now: Date) => ({ startsAt: { lte: now }, endsAt: { gt: now }, refundedAt: null });
