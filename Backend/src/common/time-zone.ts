export const DEFAULT_TIME_ZONE = 'Asia/Ho_Chi_Minh';

/** "YYYY-MM-DD" of `now` in an IANA time zone. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
