import type { MealPlan, MealPlanDay } from './api/endpoints';
import { label, servingsText } from './ui';
import { num, t } from './i18n';
import { dishName, type PlanTexts } from './planExport';

/**
 * Ch.149 (U22): the plan as a calendar file (.ics, RFC 5545), one event per meal. User's choice (2026-12-21): breakfast 7:00,
 * lunch 12:00, dinner 18:30, a snack after lunch 15:30. Our own choice for the layouts with more snacks: a snack before
 * lunch 10:00, after dinner 20:30. Times are floating (no time zone): the calendar shows them at the same clock time
 * wherever it is. Each event lasts 30 minutes.
 */
const MAIN_TIMES: Record<string, string> = { breakfast: '0700', lunch: '1200', dinner: '1830' };
const EVENT_MINUTES = 30;

/** The clock time of each item of a day, in order; a snack takes its time from the main meal before it. */
export function mealTimes(day: Pick<MealPlanDay, 'items'>): string[] {
  let last = '';
  return [...day.items].sort((a, b) => a.position - b.position).map((item) => {
    if (MAIN_TIMES[item.slot]) {
      last = item.slot;
      return MAIN_TIMES[item.slot];
    }
    return last === 'breakfast' || last === '' ? '1000' : last === 'lunch' ? '1530' : '2030';
  });
}

/** Text value of a property: backslash, semicolon, comma and line breaks escaped (RFC 5545 3.3.11). */
export const icsText = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Lines longer than 75 octets are folded: CRLF and one space, never inside a UTF-8 character (RFC 5545 3.1). */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (size + bytes > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += bytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

const compactDate = (iso: string) => iso.replaceAll('-', '');

function endOf(date: string, hhmm: string): string {
  const minutes = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2)) + EVENT_MINUTES;
  return `${compactDate(date)}T${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}00`;
}

const stamp = (now: Date) => now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** The whole calendar; `origin` makes the link to each recipe. */
export function planToIcs(plan: MealPlan, origin: string, texts?: PlanTexts, now = new Date()): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Food Recommender//Meal plan//EN', 'CALSCALE:GREGORIAN'];
  for (const day of plan.dayPlans) {
    const items = [...day.items].sort((a, b) => a.position - b.position);
    const times = mealTimes(day);
    items.forEach((item, i) => {
      const name = dishName(item, texts);
      const kcal = item.calories === null ? t('calories unknown') : `${num(Math.round(item.calories))} kcal`;
      const url = `${origin}/recipes/${item.recipeId}`;
      lines.push(
        'BEGIN:VEVENT',
        `UID:${item.id}-${day.date}@food-recommender`,
        `DTSTAMP:${stamp(now)}`,
        `DTSTART:${compactDate(day.date)}T${times[i]}00`,
        `DTEND:${endOf(day.date, times[i])}`,
        `SUMMARY:${icsText(`${label(item.slot)}: ${name}`)}`,
        `DESCRIPTION:${icsText(`${servingsText(item.servings)}, ${kcal}. ${t('Day {n} of the meal plan.', { n: day.dayIndex + 1 })}\n${url}`)}`,
        `URL:${url}`,
        'TRANSP:TRANSPARENT',
        'END:VEVENT',
      );
    });
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
