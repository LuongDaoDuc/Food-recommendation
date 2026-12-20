import { describe, expect, it } from 'vitest';
import type { MealPlan } from './api/endpoints';
import { foldLine, icsText, mealTimes, planToIcs } from './planCalendar';

const item = (id: string, position: number, slot: string, recipeId: number, recipeName: string, calories: number | null) => ({
  id, position, slot, recipeId, recipeName, calories, targetCalories: 500, category: null, caloriesPerServing: calories, servings: 1,
});

describe('chapter 149 (U22): calendar file', () => {
  it('gives the meal times chosen by the user, and snacks a time by the meal before them', () => {
    expect(mealTimes({ items: [item('a', 0, 'breakfast', 1, 'x', 1), item('b', 1, 'lunch', 2, 'y', 1), item('c', 2, 'dinner', 3, 'z', 1)] } as never))
      .toEqual(['0700', '1200', '1830']);
    expect(mealTimes({ items: [
      item('a', 0, 'breakfast', 1, 'x', 1), item('b', 1, 'snack', 2, 'y', 1), item('c', 2, 'lunch', 3, 'z', 1),
      item('d', 3, 'snack', 4, 'w', 1), item('e', 4, 'dinner', 5, 'v', 1), item('f', 5, 'snack', 6, 'u', 1),
    ] } as never)).toEqual(['0700', '1000', '1200', '1530', '1830', '2030']);
  });

  it('escapes text and folds long lines at 75 octets without splitting a character', () => {
    expect(icsText('a, b; c\\d\ne')).toBe('a\\, b\\; c\\\\d\\ne');
    const folded = foldLine(`SUMMARY:${'ă'.repeat(60)}`);
    for (const line of folded.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(folded.split('\r\n').map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(`SUMMARY:${'ă'.repeat(60)}`);
  });

  it('writes one event per meal with floating local times and a link to the recipe', () => {
    const plan = { startDate: '2026-12-21', dayPlans: [{ dayIndex: 0, date: '2026-12-21', items: [
      item('i1', 0, 'breakfast', 11, 'oatmeal, apples', 320.4), item('i2', 1, 'lunch', 12, 'lentil soup', null),
    ] }] } as unknown as MealPlan;
    const ics = planToIcs(plan, 'https://example.test', undefined, new Date('2026-12-21T01:02:03Z'));
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toContain('DTSTART:20261221T070000\r\nDTEND:20261221T073000');
    expect(ics).toContain('DTSTART:20261221T120000\r\nDTEND:20261221T123000');
    expect(ics).toContain('SUMMARY:Breakfast: oatmeal\\, apples');
    expect(ics).toContain('URL:https://example.test/recipes/11');
    expect(ics).toContain('DTSTAMP:20261221T010203Z');
    expect(ics).toContain('calories unknown');
    expect(ics).not.toMatch(/[^\r]\n/);
  });
});
