import { RecipeSummary } from '../ml/ml.types';
import type { HealthCondition } from '../nutrition/health-conditions';
import { conditionGoals, conditionPoints, conditionsPreferDishes } from './condition-points';
import { plainDayCheck, PlanInput, buildMealPlan, preferPointsDishes } from './meal-planner';

const recipe = (id: number, micros: Record<string, number> | null, sugarG: number | null = 5, calories = 600): RecipeSummary => ({
  id, name: `Recipe ${id}`, minutes: 30, category: 'main_dish', calories, nutritionPdv: {}, dietary: {},
  ingredients: [], tags: [], ratingsCount: 0,
  nutrition: {
    calories, proteinG: 30, fatG: 18, carbohydrateG: 80, saturatedFatG: 2, fiberG: 10, sugarG, sodiumMg: 400,
    cholesterolMg: 0, source: 'foodcom_grams',
  },
  ...(micros ? { estimatedMicronutrients: { perServing: micros } } : {}),
} as unknown as RecipeSummary);
const context = { goals: { iron: 18, calcium: 1000, vitaminD: 15 }, sugarMaxG: 50 };

describe('dishes preferred for a health condition (ch.122)', () => {
  it('only some conditions prefer dishes', () => {
    expect(conditionsPreferDishes(['iron_deficiency'])).toBe(true);
    expect(conditionsPreferDishes(['type2_diabetes'])).toBe(true);
    expect(conditionsPreferDishes(['hypertension'])).toBe(true);
    expect(conditionsPreferDishes(['lactose_intolerance'])).toBe(false);
  });

  it('counts 5 % steps of the need, at most half of it per dish; unknown gives nothing', () => {
    expect(conditionPoints(recipe(1, { iron: 6.75 }), ['iron_deficiency'], context)).toBe(5);
    expect(conditionPoints(recipe(1, { iron: 40 }), ['iron_deficiency'], context)).toBe(10);
    expect(conditionPoints(recipe(1, null), ['iron_deficiency'], context)).toBe(0);
    expect(conditionPoints(recipe(1, { calcium: 300, vitaminD: 2 }), ['osteoporosis'], context)).toBe(7);
  });

  it('prefers potassium with hypertension, never with kidney disease, and vitamin C with anaemia (ch.128)', () => {
    const needs = { ...context, goals: { ...context.goals, potassium: 3400, vitaminC: 90 } };
    const points = (micros: Record<string, number>, ...conditions: HealthCondition[]) => conditionPoints(recipe(1, micros, 0), conditions, needs);
    expect(points({ potassium: 850 }, 'hypertension')).toBe(5);
    expect(points({ potassium: 850 }, 'hypertension', 'chronic_kidney_disease', 'ckd_stage_1_2')).toBe(0);
    expect(points({ vitaminC: 90 }, 'iron_deficiency')).toBe(10);
    expect(conditionPoints(recipe(1, null, 5), ['cardiovascular'], needs)).toBeGreaterThan(conditionPoints(recipe(1, null, 30), ['cardiovascular'], needs));
  });

  it('aims for more of a nutrient than the need of everyone, from the sources (ch.128)', () => {
    const goals = { iron: 18, calcium: 1000, vitaminD: 15, potassium: 2600, vitaminC: 75 };
    expect(conditionGoals(goals, ['hypertension'])).toEqual({ ...goals, potassium: 3500 });
    expect(conditionGoals(goals, ['hypertension', 'chronic_kidney_disease'])).toEqual(goals);
    expect(conditionGoals(goals, ['iron_deficiency', 'osteoporosis'])).toEqual({ ...goals, iron: 27, calcium: 1200, vitaminD: 20 });
    expect(conditionGoals({ calcium: 1300 }, ['calcium_oxalate_stones'])).toEqual({ calcium: 1300 });
    expect(conditionGoals(goals, ['gout'])).toEqual(goals);
    expect(conditionGoals(undefined, ['osteoporosis'])).toBeUndefined();
  });

  it('prefers less potassium only when a doctor asked for it, never an unknown amount (ch.128)', () => {
    const goals = { ...context.goals, potassium: 3400 };
    const chosen = ['chronic_kidney_disease', 'ckd_limit_potassium'] as const;
    const points = (potassium?: number) => conditionPoints(recipe(1, potassium === undefined ? null : { potassium }), chosen, { ...context, goals });
    expect([points(340), points(1700), points()]).toEqual([-2, -10, -20]);
    expect(conditionGoals(goals, chosen)).toEqual(context.goals);
    expect(conditionGoals(goals, ['hypertension', ...chosen])).toEqual(context.goals);
    expect(conditionGoals(goals, ['chronic_kidney_disease'])).toEqual(goals);
    expect(conditionsPreferDishes(chosen)).toBe(true);
  });

  it('prefers less sugar with diabetes and never an unknown amount', () => {
    const points = (sugar: number | null) => conditionPoints(recipe(1, null, sugar), ['type2_diabetes'], context);
    expect(points(5)).toBeGreaterThan(points(20));
    expect(points(20)).toBeGreaterThan(points(null));
  });

  it('prefers dishes without foods to limit, and limiting beats every preferred nutrient (ch.127)', () => {
    const beef = { ...recipe(1, { iron: 18, calcium: 1000, vitaminD: 15 }), ingredients: ['lean beef'] };
    const beans = { ...recipe(2, null), ingredients: ['black beans'] };
    const all = ['iron_deficiency', 'osteoporosis', 'gout'] as const;
    expect(conditionPoints(beef, ['iron_deficiency'], context)).toBeGreaterThan(conditionPoints(beans, ['iron_deficiency'], context));
    expect(conditionPoints(beef, all, context)).toBeLessThan(conditionPoints(beans, all, context));
    const wine = { ...beans, ingredients: ['black beans', 'red wine'] };
    expect(conditionPoints(wine, ['fatty_liver'], context)).toBeLessThan(conditionPoints(recipe(3, null, 60), ['fatty_liver'], context));
  });

  it('never prefers red meat for its iron with chronic kidney disease (ch.127)', () => {
    const iron = (ingredients: string[]) => ({ ...recipe(1, { iron: 13.5 }), ingredients });
    const both = ['iron_deficiency', 'chronic_kidney_disease'] as const;
    expect(conditionPoints(iron(['ground beef']), both, context)).toBeLessThan(0);
    expect(conditionPoints(iron(['lentils']), both, context)).toBe(10);
    expect(conditionPoints(iron(['ground beef']), ['iron_deficiency'], context)).toBe(10);
  });

  it('swaps in the dish with more iron, but not above the upper limit', () => {
    const pool = [recipe(1, { iron: 1 }), recipe(2, { iron: 1 }), recipe(3, { iron: 1 }), recipe(4, { iron: 9 })];
    const input: PlanInput = {
      targetDailyCalories: 1800, days: 1, mealsPerDay: 3, servingOptions: [1], candidates: [pool, pool, pool],
    } as PlanInput;
    const start = buildMealPlan({ ...input, candidates: [pool.slice(0, 3), pool.slice(0, 3), pool.slice(0, 3)] });
    const points = (r: RecipeSummary) => conditionPoints(r, ['iron_deficiency'], context);
    const ids = (limit: number) => preferPointsDishes(input, start, points, plainDayCheck(undefined), { iron: limit })
      .flatMap((day) => day.items.map((item) => item.recipe.id));
    expect(ids(45)).toContain(4);
    expect(ids(10)).not.toContain(4);
  });
});
