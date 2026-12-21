/** Ch.151 (U9): pure rules of the last-day meal plan reminder. */

/** The reminder goes out from this local hour on the plan's last day (not at midnight). */
export const REMINDER_FROM_HOUR = 8;
/** How often the server looks for plans that end today. */
export const REMINDER_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** "YYYY-MM-DD" of the plan's last day. */
export function planLastDay(startDate: Date, days: number): string {
  return new Date(startDate.getTime() + (days - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** Local calendar date and hour of `now` in an IANA time zone. */
export function localDateAndHour(timeZone: string, now: Date): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/** An unsent reminder is dropped at the end of the local day (to the hour). */
export function reminderExpiry(timeZone: string, now: Date): Date {
  const { hour } = localDateAndHour(timeZone, now);
  return new Date(now.getTime() + (24 - hour) * 60 * 60 * 1000);
}

/** "YYYY-MM-DD" one calendar day after `date` ("YYYY-MM-DD"). */
export function nextDay(date: string): string {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + DAY_MS).toISOString().slice(0, 10);
}

/**
 * Ch.158: which plan to remind about now, or null. Before, only the newest plan (by creation) was looked at, so a plan
 * made ahead for next week hid the one ending today. Now: an unsent plan whose last day is today (local, from
 * REMINDER_FROM_HOUR), unless another plan already covers tomorrow (the next plan is made: nothing to remind).
 */
export function planToRemind<T extends { startDate: Date; days: number; reminderSentAt: Date | null }>(
  plans: readonly T[], timeZone: string, now: Date,
): T | null {
  const local = localDateAndHour(timeZone, now);
  if (local.hour < REMINDER_FROM_HOUR) return null;
  const tomorrow = nextDay(local.date);
  const covers = (plan: T, day: string) =>
    plan.startDate.toISOString().slice(0, 10) <= day && planLastDay(plan.startDate, plan.days) >= day;
  if (plans.some((plan) => covers(plan, tomorrow))) return null;
  return plans.find((plan) => !plan.reminderSentAt && planLastDay(plan.startDate, plan.days) === local.date) ?? null;
}
