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

/** Whether a plan's reminder is due now: its last day is today (local) and it is past REMINDER_FROM_HOUR. */
export function reminderDue(plan: { startDate: Date; days: number; reminderSentAt: Date | null }, timeZone: string, now: Date): boolean {
  if (plan.reminderSentAt) return false;
  const local = localDateAndHour(timeZone, now);
  return local.hour >= REMINDER_FROM_HOUR && planLastDay(plan.startDate, plan.days) === local.date;
}

/** An unsent reminder is dropped at the end of the local day (to the hour). */
export function reminderExpiry(timeZone: string, now: Date): Date {
  const { hour } = localDateAndHour(timeZone, now);
  return new Date(now.getTime() + (24 - hour) * 60 * 60 * 1000);
}
