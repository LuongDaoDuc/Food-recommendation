import { RecipeSummary } from '../ml/ml.types';
import { conditionPoints, conditionsPreferDishes } from './condition-points';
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
    expect(conditionsPreferDishes(['hypertension', 'gout', 'lactose_intolerance'])).toBe(false);
  });

  it('counts 5 % steps of the need, at most half of it per dish; unknown gives nothing', () => {
    expect(conditionPoints(recipe(1, { iron: 4.5 }), ['iron_deficiency'], context)).toBe(5);
    expect(conditionPoints(recipe(1, { iron: 40 }), ['iron_deficiency'], context)).toBe(10);
    expect(conditionPoints(recipe(1, null), ['iron_deficiency'], context)).toBe(0);
    expect(conditionPoints(recipe(1, { calcium: 250, vitaminD: 1.5 }), ['osteoporosis'], context)).toBe(7);
  });

  it('prefers less sugar with diabetes and never an unknown amount', () => {
    const points = (sugar: number | null) => conditionPoints(recipe(1, null, sugar), ['type2_diabetes'], context);
    expect(points(5)).toBeGreaterThan(points(20));
    expect(points(20)).toBeGreaterThan(points(null));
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
