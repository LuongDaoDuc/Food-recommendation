/**
 * Ch.144: a visitor who chose Premium on a price card registers, verifies the email (often in another tab, from the
 * email link) and signs in; the first sign-in then opens the Premium purchase instead of Recommendations.
 * Kept in this browser only, for one day; a per-browser convenience, never needed for anything to work.
 */
const KEY = 'frs_signup_intent';
const MAX_AGE_MS = 24 * 60 * 60_000;
export const PREMIUM_PURCHASE = '/account#service-plan';

export function rememberPremiumIntent(now = Date.now()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ to: PREMIUM_PURCHASE, at: now }));
  } catch {
    // Storage blocked: the person finds Premium on the Account page.
  }
}

/** The page chosen before registering; null when there is none or it is older than a day. Does not clear it. */
export function peekPremiumIntent(now = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { to?: unknown; at?: unknown };
    if (value.to !== PREMIUM_PURCHASE || typeof value.at !== 'number' || now - value.at > MAX_AGE_MS || now < value.at) return null;
    return PREMIUM_PURCHASE;
  } catch {
    return null;
  }
}

/** Used once: cleared when the sign-in follows it (safe to call twice, as React may render twice). */
export function clearPremiumIntent(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
