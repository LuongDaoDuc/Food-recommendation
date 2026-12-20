/**
 * Chapter 136 (U11, A8 part 1): Free and Premium.
 * User decisions 2026-12-20: Free only limits the number of meal plans a month (8, counting new plans, plans made
 * again from an old one and rebuilt plans; swapping one dish does not count). Allergy and condition filters, upper
 * limits and nutrient targets are the same on both. Excel stays free. Guests are unchanged and have no Premium.
 * The payment gateway is decided later, so nothing can be bought yet.
 */
export const FREE_MONTHLY_PLANS = 8;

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

export const SUBSCRIPTION_CANCELLED_EVENT = 'subscription.cancelled';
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
