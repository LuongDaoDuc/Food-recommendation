import { RecipeSummary } from '../ml/ml.types';
import {
  buildMealPlan,
  dayPenalty,
  fiberSugarDay,
  NutritionTargets,
  nutritionPenalty,
  offTargets,
  sumNutrients,
  UNCHECKED_DISH_PENALTY,
} from './meal-planner';
import { planTargets } from './meal-plans.service';

const BASE: NutritionTargets = {
  proteinG: { min: 0, max: 1000 },
  fatG: { min: 0, max: 1000 },
  carbohydrateG: { min: 0, max: 1000 },
  saturatedFatMaxG: 1000,
  sodiumMaxMg: 100000,
};
const WITH_FIBER: NutritionTargets = { ...BASE, fiberMinG: 28 };

function recipe(id: number, calories: number, fiberG: number | null, extra: Partial<RecipeSummary> = {}): RecipeSummary {
  return {
    id,
    name: `Dish ${id}`,
    calories,
    category: 'main-dish',
    nutrition: {
      calories, proteinG: 20, fatG: 10, carbohydrateG: 50, saturatedFatG: 2, sodiumMg: 300, fiberG, sugarG: 5,
    },
    nutritionPdv: {},
    ...extra,
  } as unknown as RecipeSummary;
}

describe('fibre as a plan target (ch.99)', () => {
  it('sums published fibre; null when a dish has none', () => {
    expect(sumNutrients([recipe(1, 500, 4), recipe(2, 500, 6.5)])?.fiberG).toBe(10.5);
    expect(sumNutrients([recipe(1, 500, 4), recipe(2, 500, null)])?.fiberG).toBeNull();
  });

  it('is below target under the minimum, like the other nutrients', () => {
    const n = { proteinG: 50, fatG: 50, carbohydrateG: 200, saturatedFatG: 10, sodiumMg: 1000, fiberG: 21 };
    expect(offTargets(n, WITH_FIBER)).toEqual([{ nutrient: 'fiber', direction: 'below' }]);
    expect(offTargets({ ...n, fiberG: 28 }, WITH_FIBER)).toEqual([]);
    // Relative shortfall, weight 1: 7 g short of 28 g = 0.25.
    expect(nutritionPenalty(n, WITH_FIBER)).toBeCloseTo(0.25);
  });

  it('is not checked in plans without the target, nor when the amount is unknown', () => {
    const n = { proteinG: 50, fatG: 50, carbohydrateG: 200, saturatedFatG: 10, sodiumMg: 1000, fiberG: 3 };
    expect(offTargets(n, BASE)).toEqual([]);
    expect(nutritionPenalty(n, BASE)).toBe(0);
    expect(offTargets({ ...n, fiberG: null }, WITH_FIBER)).toEqual([]);
  });

  it('counts a dish without published fibre as unchecked, only when fibre is a target', () => {
    const day = [recipe(1, 1000, 14), recipe(2, 1000, null)];
    expect(dayPenalty(day, 2000, BASE)).toBe(0);
    expect(dayPenalty(day, 2000, WITH_FIBER)).toBe(UNCHECKED_DISH_PENALTY);
  });

  it('agrees with the fibre advice of the day (same rounded minimum)', () => {
    // 2000 kcal: minimum 28 g. 27.6 g is below it in both places.
    const day = fiberSugarDay([{ fiberG: 27.6, sugarG: 10, servings: 1 }], 2000, 2000);
    expect(day.advice).toEqual(['more_fiber']);
    const n = { proteinG: 50, fatG: 50, carbohydrateG: 200, saturatedFatG: 10, sodiumMg: 1000, fiberG: 27.6 };
    expect(offTargets(n, WITH_FIBER)).toEqual([{ nutrient: 'fiber', direction: 'below' }]);
  });

  it('makes the planner prefer dishes with more fibre when calories are equal', () => {
    // Per slot: a low-fibre dish ranked first and a high-fibre one second, same calories.
    const candidates = [0, 1, 2].map((slot) => [
      recipe(10 + slot, slot === 1 ? 800 : 600, 1, { name: `Low ${slot}` }),
      recipe(20 + slot, slot === 1 ? 800 : 600, 12, { name: `High ${slot}` }),
    ]);
    const input = { targetDailyCalories: 2000, days: 1, mealsPerDay: 3, candidates };
    const without = buildMealPlan({ ...input, nutritionTargets: BASE });
    const withFiber = buildMealPlan({ ...input, nutritionTargets: WITH_FIBER });
    const fibre = (plan: typeof without) => sumNutrients(plan[0].items.map((i) => i.recipe))?.fiberG;
    expect(fibre(without)).toBe(3);
    expect(fibre(withFiber)!).toBeGreaterThanOrEqual(28);
    expect(withFiber[0].nutrition?.offTargets).toEqual([]);
  });

  it('checks stored plans of ch.98 on fibre, but not older plans without fibre data', () => {
    const plan = (fiber: Array<number | null>, targets: object | null = BASE) =>
      ({
        targetDailyCalories: 2000,
        nutritionTargets: targets,
        items: fiber.map((fiberG) => ({ fiberG })),
      }) as never;
    expect(planTargets(plan([3, 4]))).toEqual({ ...BASE, fiberMinG: 28 });
    expect(planTargets(plan([3, null]))).toEqual(BASE);
    expect(planTargets(plan([null, null]))).toEqual(BASE);
    expect(planTargets(plan([3, 4], null))).toBeNull();
    expect(planTargets(plan([3, 4], { ...BASE, fiberMinG: 30 }))).toEqual({ ...BASE, fiberMinG: 30 });
  });
});
