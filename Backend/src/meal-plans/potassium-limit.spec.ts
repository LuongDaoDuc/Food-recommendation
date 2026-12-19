import { RecipeSummary } from '../ml/ml.types';
import { NutritionTargets, offTargets, sumNutrients, itemAsEaten } from './meal-planner';
import { buildDays, PlanBasis } from './plan-builder';
import { dayPotassium, dayRank, isPerfectDay, potassiumDensity, ranksBefore, withPotassiumLimit } from './potassium-limit';

/** A dish of 600 kcal; `potassium` null = no estimate. */
const recipe = (id: number, potassium: number | null, over: Record<string, number> = {}): RecipeSummary => ({
  id, name: `Dish ${id}`, minutes: 30, category: 'main_dish', calories: 600, nutritionPdv: {}, dietary: {}, ingredients: ['rice'], tags: [],
  ratingsCount: 0,
  nutrition: {
    calories: 600, proteinG: 25, fatG: 18, carbohydrateG: 85, saturatedFatG: 3, fiberG: 10, sugarG: 5, sodiumMg: 400, cholesterolMg: 0,
    source: 'foodcom_grams', ...over,
  },
  estimatedMicronutrients: potassium === null ? null : { source: 'usda_fdc_estimate', perServing: { potassium } },
} as unknown as RecipeSummary);

const TARGETS: NutritionTargets = {
  proteinG: { min: 60, max: 90 }, fatG: { min: 40, max: 70 }, carbohydrateG: { min: 200, max: 300 },
  saturatedFatMaxG: 20, sodiumMaxMg: 2000, fiberMinG: 25,
};
const basis = (potassiumLimitMg: number | null): PlanBasis => ({
  dailyCalories: 1800, targets: TARGETS, mealsPerDay: 3, filters: {}, preferred: new Set(),
  history: { disliked: [], blockedNames: new Set() } as unknown as PlanBasis['history'],
  conditions: ['chronic_kidney_disease', 'ckd_limit_potassium'], bloodType: null, sugarMaxG: 45, goals: undefined, pointGoals: undefined,
  upperLimits: {}, potassiumLimitMg, sideFoods: [], richCandidates: 0, mergeKnown: false, adjustSideAlternatives: false,
});
/** Applies the two filters of the ML service the limit needs. */
const source = (pool: RecipeSummary[]) => {
  const calls: Array<Record<string, any>> = [];
  return {
    calls,
    profileRecommendations: async (payload: Record<string, any>) => {
      calls.push(payload);
      return pool.filter((r) => !payload.excludeRecipeIds?.includes(r.id)
        && (!payload.maxPotassiumMgPer1000Kcal
          || (r.estimatedMicronutrients?.perServing.potassium ?? Infinity) / 0.6 <= payload.maxPotassiumMgPer1000Kcal)
        && (!payload.minFiberGPer1000Kcal || r.nutrition!.fiberG! / 0.6 >= payload.minFiberGPer1000Kcal));
    },
  };
};
const build = async (pool: RecipeSummary[], limitMg: number | null, days = 1) => {
  const ml = source(pool);
  const built = await buildDays(ml as any, basis(limitMg), { days, previous: null });
  return { calls: ml.calls, days: built.map(({ day }) => day.items.map(itemAsEaten)) };
};

describe('a day against a doctor\'s potassium limit (ch.129)', () => {
  it('is never called within the limit while a dish has no figure', () => {
    expect(dayPotassium([recipe(1, 900), recipe(2, 1100)], 2000)).toEqual({ limitMg: 2000, mg: 2000, dishesWithoutFigure: 0, status: 'within' });
    expect(dayPotassium([recipe(1, 900), recipe(2, null)], 2000)).toMatchObject({ mg: 900, dishesWithoutFigure: 1, status: 'unknown' });
    expect(dayPotassium([recipe(1, 2100), recipe(2, null)], 2000).status).toBe('above');
  });

  it('gives side foods the limit, except on a day the dishes have passed it on already', () => {
    const limits = { calcium: 2500 };
    expect(withPotassiumLimit(limits, 2000, [recipe(1, 500)])).toEqual({ calcium: 2500, potassium: 2000 });
    expect(withPotassiumLimit(limits, 2000, [recipe(1, 2500)])).toEqual(limits);
    expect(withPotassiumLimit(limits, null, [])).toBe(limits);
  });

  it('puts calories first, then the limit, then the targets', () => {
    const rank = (caloriesOff: boolean, mg: number, meetsTargets: boolean, penalty = 0) =>
      dayRank({ caloriesOff, meetsTargets, penalty, potassium: dayPotassium([recipe(1, mg)], 2000) });
    expect(ranksBefore(rank(false, 2500, false), rank(true, 1500, true))).toBe(true);
    expect(ranksBefore(rank(false, 1500, false, 3), rank(false, 2500, true))).toBe(true);
    expect(ranksBefore(rank(false, 2100, false), rank(false, 2600, true))).toBe(true);
    expect(ranksBefore(rank(false, 1900, true), rank(false, 1000, false))).toBe(true);
    expect(isPerfectDay(rank(false, 1900, true))).toBe(true);
    expect(isPerfectDay(rank(false, 1900, false))).toBe(false);
    expect(potassiumDensity(2000, 2000, 1.5)).toBe(1500);
  });
});

describe('a plan within a potassium limit (ch.129)', () => {
  const rich = Array.from({ length: 6 }, (_, i) => recipe(1 + i, 1500));
  const low = Array.from({ length: 6 }, (_, i) => recipe(21 + i, 600));
  const unknown = Array.from({ length: 6 }, (_, i) => recipe(41 + i, null));

  it('keeps every day within it, and asks the ML service for other dishes only with a limit', async () => {
    const { days, calls } = await build([...rich, ...unknown, ...low], 2000, 2);
    expect(days.map((day) => dayPotassium(day, 2000).status)).toEqual(['within', 'within']);
    expect(days.flat().every(({ id }) => id > 20 && id < 41)).toBe(true);
    expect(calls.some((call) => call.maxPotassiumMgPer1000Kcal === 1667)).toBe(true);
    expect(calls.some((call) => call.minFiberGPer1000Kcal > 13)).toBe(true);
    const plain = await build([...rich, ...unknown, ...low], null, 2);
    expect(plain.calls.every((call) => call.maxPotassiumMgPer1000Kcal === undefined && call.minFiberGPer1000Kcal === undefined)).toBe(true);
  });

  it('still makes a plan when no dish has a figure, and does not call it within the limit', async () => {
    const { days } = await build(unknown, 2000);
    expect(dayPotassium(days[0], 2000).status).toBe('unknown');
  });

  it('changes two dishes at once where one change alone would miss the targets', async () => {
    // Potassium fits only with the poor dishes; fibre only with the rich ones. One change at a time
    // stays at the poor dishes, two reach a day that has both.
    const poor = Array.from({ length: 5 }, (_, i) => recipe(21 + i, 300, { fiberG: 2 }));
    const full = Array.from({ length: 5 }, (_, i) => recipe(1 + i, 850, { fiberG: 13 }));
    const { days } = await build([...poor, ...full], 2000);
    expect(dayPotassium(days[0], 2000).status).toBe('within');
    expect(offTargets(sumNutrients(days[0])!, TARGETS)).toEqual([]);
  });
});
