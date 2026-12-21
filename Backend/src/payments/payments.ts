/**
 * Chapter 137 (A8 part 2): paying for Premium through VNPay (sandbox, chosen by the user 2026-12-20).
 * The numbers below are team choices with no source unless a source is named.
 */

/** A payment not finished after this long is shown as expired (vnp_ExpireDate; the docs' Java sample uses 15 min). */
export const PAYMENT_TTL_MINUTES = 15;
/** Payments waiting at once per account (a team choice). */
export const MAX_PENDING_PAYMENTS = 3;
/**
 * The smallest amount sent to VNPay (a team choice set to the 5,000 dong minimum the VNPay sandbox page states for
 * an amount; checked again in the chapter 137 live run).
 */
export const MIN_PAYMENT_VND = 5_000;

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'refunding', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
/** What people see: a pending payment past its time is "expired" (it is still checked with VNPay on request). */
export type ShownPaymentStatus = PaymentStatus | 'expired';

export const PAYMENT_CREATED_EVENT = 'payment.created';
export const PAYMENT_PAID_EVENT = 'payment.paid';
export const PAYMENT_FAILED_EVENT = 'payment.failed';
export const PAYMENT_REFUNDED_EVENT = 'admin.payment_refunded';
export const PAYMENT_REFUND_FAILED_EVENT = 'admin.payment_refund_failed';
/** Ch.159: VNPay gave no answer that can be trusted, so whether it refunded is not known; the payment stays "refunding". */
export const PAYMENT_REFUND_UNKNOWN_EVENT = 'admin.payment_refund_unknown';
/** Ch.159: an administrator recorded by hand what VNPay did with a payment left "refunding". */
export const PAYMENT_REFUND_SETTLED_EVENT = 'admin.payment_refund_settled';
/** Ch.159: what an administrator found in the VNPay merchant portal for a payment left "refunding". */
export const REFUND_SETTLE_OUTCOMES = ['refunded', 'not_refunded'] as const;
export type RefundSettleOutcome = (typeof REFUND_SETTLE_OUTCOMES)[number];

/** How a payment was settled (audit metadata). */
export type SettledBy = 'querydr' | 'return' | 'ipn';

/** vnp_OrderInfo: no diacritics, no special characters (docs); the same text is sent again to querydr and refund. */
export const orderInfo = (payment: { months: number; txnRef: string }) =>
  `Premium ${payment.months} ${payment.months === 1 ? 'month' : 'months'} order ${payment.txnRef}`;

/** Amount after a discount, rounded to the dong. */
export const discounted = (priceVnd: number, percent: number) => Math.round((priceVnd * (100 - percent)) / 100);

/** `months` calendar months after `start`; a day past the end of the month becomes the last day (Jan 31 + 1 = Feb 28/29). */
export function addMonths(start: Date, months: number): Date {
  const result = new Date(start.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, last));
  return result;
}

export const shownStatus = (row: { status: string; expiresAt: Date }, now: Date): ShownPaymentStatus =>
  row.status === 'pending' && row.expiresAt <= now ? 'expired' : (row.status as PaymentStatus);
