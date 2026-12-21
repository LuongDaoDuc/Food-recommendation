import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { HealthMetrics, MealPlan, MealPlanDay } from './api/endpoints';
import { MetricsView } from './healthSummary';
import { setLang } from './i18n';
import { FIBER_G_PER_1000_KCAL, SUGAR_MAX_ENERGY_SHARE, TOPIC, workedExamples } from './methods';
import { DayCard } from './pages/MealPlansPage';
import { planSheets, planToText } from './planExport';

afterEach(() => { cleanup(); act(() => setLang('en')); });

const item = (id: string, fiberG: number | null, sugarG: number | null) => ({
  id, position: 0, slot: 'breakfast', targetCalories: 500, recipeId: Number(id.length), recipeName: `Dish ${id}`,
  category: 'breakfast', calories: 500, caloriesPerServing: 500, servings: 1, score: 0.9, fiberG, sugarG,
});
const day = (fiberSugar: MealPlanDay['fiberSugar'], items = [item('a', 3.2, 12.5)]): MealPlanDay => ({
  dayIndex: 0, date: '2026-12-15', targetCalories: 2000, totalCalories: 1980, deviationPct: -1,
  withinTolerance: true, estimatedProteinG: null, nutrition: null, fiberSugar, items,
});
const plan = (d: MealPlanDay, nutritionTargets: unknown = null) => ({
  id: 'p', startDate: '2026-12-15', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'maintain',
  strategy: 'x', nutritionTargets, swapAvailable: false, createdAt: '', dayPlans: [d], notes: [], noteCodes: [],
}) as unknown as MealPlan;
// A ch.99 plan: fibre is one of its targets.
const TARGETS = {
  proteinG: { min: 50, max: 93 }, fatG: { min: 45, max: 67 }, carbohydrateG: { min: 226, max: 327 },
  saturatedFatMaxG: 22, sodiumMaxMg: 2000, fiberMinG: 28,
};
const NUTRITION = {
  proteinG: 80, fatG: 60, carbohydrateG: 260, saturatedFatG: 15, sodiumMg: 1500, proteinPct: 16, fatPct: 27,
  carbohydratePct: 52, withinTargets: false, offTargets: [{ nutrient: 'fiber', direction: 'below' }],
};
const renderDay = (d: MealPlanDay, targets: unknown = null) => render(
  <MemoryRouter><DayCard plan={plan(d, targets)} day={d} replacing={null} onReplace={() => {}} onServings={() => {}} /></MemoryRouter>,
);

describe('fibre and sugar (ch.98; fibre a target since ch.99)', () => {
  it('shows each dish and the day with the advice, and says it is not a target', () => {
    renderDay(day({ fiberG: 18, sugarG: 62, sugarPct: 12.5, fiberMinG: 28, sugarMaxG: 50, advice: ['more_fiber', 'less_sugar'] }));
    expect(document.querySelector('.dish-fiber-sugar')?.textContent).toBe('Fibre 3.2 g, sugar 12.5 g');
    expect(screen.getByText('Fibre 18 g (advice: at least 28 g). Sugar 62 g (advice: below 50 g).')).toBeTruthy();
    const advice = document.querySelector('[data-advice]')?.textContent ?? '';
    expect(advice).toContain('Less fibre than advised.');
    // Ch.156: the same advice in the day header, shown on phones where the label is folded.
    expect(document.querySelector('[data-day-advice]')?.textContent).toMatch(/^Less fibre than advised\. More sugar than advised\./);
    expect(advice).toContain('More sugar than advised.');
    expect(advice).toContain('does not count in the targets');
    expect(advice).toContain('natural sugar of fruit and milk');
  });

  it('gives no advice when the day is within both', () => {
    renderDay(day({ fiberG: 30, sugarG: 40, sugarPct: 8, fiberMinG: 28, sugarMaxG: 50, advice: [] }));
    expect(screen.queryByText(/than advised/)).toBeNull();
  });

  it('says there is no data for a plan made before ch.98, and shows nothing per dish', () => {
    renderDay(day({ fiberG: null, sugarG: null, sugarPct: null, fiberMinG: 28, sugarMaxG: 50, advice: [] }, [item('a', null, null)]));
    expect(screen.getByText('Fibre and sugar: no data for this day.')).toBeTruthy();
    expect(screen.queryByText(/^Fibre .* g, sugar/)).toBeNull();
  });

  it('works with an older Backend that sends no fibre and sugar', () => {
    const d = day(undefined, [{ ...item('a', null, null), fiberG: undefined, sugarG: undefined } as never]);
    renderDay(d);
    expect(document.querySelector('[data-fiber-sugar]')).toBeNull();
  });

  it('is in Vietnamese when the page is', () => {
    act(() => setLang('vi'));
    renderDay(day({ fiberG: 18, sugarG: 40, sugarPct: 8, fiberMinG: 28, sugarMaxG: 50, advice: ['more_fiber'] }));
    expect(document.querySelector('.dish-fiber-sugar')?.textContent).toBe('Chất xơ 3,2 g, đường 12,5 g');
    expect(document.querySelector('[data-advice]')?.textContent).toMatch(/Ít chất xơ hơn lời khuyên\./);
  });

  it('adds fibre and sugar to both export files', () => {
    const d = day({ fiberG: 18, sugarG: 62, sugarPct: 12.5, fiberMinG: 28, sugarMaxG: 50, advice: ['more_fiber', 'less_sugar'] });
    const text = planToText(plan(d));
    expect(text).toContain('Fibre 3.2 g, sugar 12.5 g');
    expect(text).toContain('Fibre 18 g (advice: at least 28 g). Sugar 62 g (advice: below 50 g). Less fibre than advised.');
    const [, dishes, days] = planSheets(plan(d));
    expect(dishes.header.slice(-2)).toEqual(['Fibre g', 'Sugar g']);
    expect(dishes.rows[0].slice(-2)).toEqual([3.2, 12.5]);
    expect(days.rows[0].slice(-6, -1)).toEqual([18, 28, 62, 50, 'Less fibre than advised. More sugar than advised.']);
  });

  it('lists fibre with the other targets in a ch.99 plan; sugar stays advice', () => {
    const d = {
      ...day({ fiberG: 18, sugarG: 62, sugarPct: 12.5, fiberMinG: 28, sugarMaxG: 50, advice: ['more_fiber', 'less_sugar'] }),
      nutrition: NUTRITION,
    } as MealPlanDay;
    renderDay(d, TARGETS);
    expect(screen.getByText('Fibre 18 g (target: at least 28 g). Sugar 62 g (advice: below 50 g).')).toBeTruthy();
    expect(screen.getByText(/Not all targets met: fibre too low\./)).toBeTruthy();
    // Not repeated as advice; the sugar advice says it does not count.
    expect(screen.queryByText(/Less fibre than advised/)).toBeNull();
    const advice = document.querySelector('[data-advice]')?.textContent ?? '';
    expect(advice).toMatch(/^More sugar than advised\./);
    expect(advice).toContain('Sugar is advice only and does not count in the targets.');
    const text = planToText(plan(d, TARGETS));
    expect(text).toContain('Not met: fibre too low');
    expect(text).toContain('Fibre 18 g (target: at least 28 g). Sugar 62 g (advice: below 50 g). More sugar than advised. '
      + 'Sugar is advice only and does not count in the targets.');
    const [, , days] = planSheets(plan(d, TARGETS));
    expect(days.header.slice(-6, -1)).toEqual(['Fibre g', 'Fibre: at least g', 'Sugar g', 'Sugar advice: below g', 'Advice (not a target)']);
    expect(days.rows[0].slice(-6, -1)).toEqual([18, 28, 62, 50, 'More sugar than advised.']);
  });

  it('in Vietnamese, a fibre shortfall is a target missed', () => {
    act(() => setLang('vi'));
    const d = { ...day({ fiberG: 18, sugarG: 40, sugarPct: 8, fiberMinG: 28, sugarMaxG: 50, advice: ['more_fiber'] }), nutrition: NUTRITION } as MealPlanDay;
    renderDay(d, TARGETS);
    expect(screen.getByText('Chất xơ 18 g (chỉ tiêu: ít nhất 28 g). Đường 40 g (lời khuyên: dưới 50 g).')).toBeTruthy();
    expect(screen.getByText(/chất xơ quá thấp/)).toBeTruthy();
  });

  it('shows the advice in the needs table, with worked examples that match the API', () => {
    const m = {
      bmi: 22.1, bmiCategory: 'Normal', bodyFatPercentage: 27.5, bodyFatCategory: 'Average', bmrKcal: 1297,
      tdeeKcal: 2011, targetDailyCalories: 2011, calorieFloorApplied: false,
      macroTargets: {
        proteinG: { min: 50, max: 93 }, proteinUpperLimitG: 176, fatG: { min: 45, max: 67 },
        carbohydrateG: { min: 226, max: 327 }, saturatedFatMaxG: 22, sodiumMaxMg: 2000,
        // 14 x 2011 / 1000 = 28.2 -> 28; 0.1 x 2011 / 4 = 50.3 -> 50.
        fiberMinG: 28, sugarMaxG: 50,
      },
      weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 22.1, warning: null },
    } as HealthMetrics;
    render(<MetricsView m={m} />);
    expect(screen.getByText('≥ 28 g')).toBeTruthy();
    expect(screen.getByText('< 50 g')).toBeTruthy();
    // ch.99: fibre is a meal plan target, sugar stays advice.
    expect(screen.getAllByText('Meal plan target')).toHaveLength(1);
    expect(screen.getAllByText('Advice, not a plan target')).toHaveLength(1);
    expect(FIBER_G_PER_1000_KCAL).toBe(14);
    expect(SUGAR_MAX_ENERGY_SHARE).toBe(0.1);
    const input = { gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' };
    // The input gives another target than 2011, so the steps from the target on are left out: never a wrong number.
    expect(workedExamples(input as never, m).fiber).toBeUndefined();
    expect(TOPIC.fiber.sources).toEqual(['iom2005']);
    expect(TOPIC.sugar.sources).toEqual(['who_diet']);
  });
});
