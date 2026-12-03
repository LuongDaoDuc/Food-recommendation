import { RecipeSummary } from '../ml/ml.types';
import { buildMealPlan, chooseWithinCuisines, NutritionTargets, slotLayout, slotTargetCalories } from './meal-planner';
import { cuisineMatches } from './meal-plans.service';

let nextId = 1;
/** Within every macro target below when a day has 2000 kcal, unless `pdv` says otherwise. */
function dish(calories: number, cuisines: string[] = [], pdv: Record<string, number> = {}): RecipeSummary {
  const id = nextId++;
  const kcal = calories / 100;
  return {
    id, name: `Dish ${id}`, minutes: 10, category: 'main_dish', calories,
    nutritionPdv: {
      protein_pdv: (kcal * 5 / 50) * 100, total_fat_pdv: (kcal * 3 / 65) * 100,
      carbohydrates_pdv: (kcal * 13 / 300) * 100, saturated_fat_pdv: 2, sodium_pdv: 10, ...pdv,
    },
    dietary: {}, ingredients: [], tags: [], ratingsCount: 0, cuisines,
  };
}

const DAILY = 2000;
const targetsOfSlots = slotLayout(3).map((spec) => slotTargetCalories(DAILY, spec));
const TARGETS: NutritionTargets = {
  proteinG: { min: 70, max: 130 }, fatG: { min: 40, max: 80 }, carbohydrateG: { min: 200, max: 320 },
  saturatedFatMaxG: 22, sodiumMaxMg: 2300,
};
const pool = (count: number, cuisines: string[] = []) =>
  targetsOfSlots.map((kcal) => Array.from({ length: count }, () => dish(kcal, cuisines)));
const join = (...pools: RecipeSummary[][][]) => targetsOfSlots.map((_, i) => pools.flatMap((p) => p[i]));
const build = (candidates: RecipeSummary[][], cuisines: string[] | undefined, days = 2,
  servingOptions: number[] = [0.5, 1, 1.5, 2]) =>
  buildMealPlan({
    targetDailyCalories: DAILY, days, mealsPerDay: 3, candidates, cuisines,
    nutritionTargets: TARGETS, servingOptions,
  });
const count = (plan: ReturnType<typeof build>, cuisine: string) =>
  plan.flatMap((day) => day.items).filter((item) => item.recipe.cuisines?.includes(cuisine)).length;

describe('favourite cuisines in a meal plan (ch.83)', () => {
  it('shares the meals between the cuisines, also when one ranks last', () => {
    const candidates = join(pool(20), pool(20, ['italian']), pool(20, ['vietnamese']));
    const plan = build(candidates, ['italian', 'vietnamese']);
    expect(count(plan, 'italian')).toBe(3);
    expect(count(plan, 'vietnamese')).toBe(3);
    expect(plan.every((day) => day.withinTolerance && day.nutrition?.withinTargets)).toBe(true);
  });

  it('gives the meals of a cuisine that runs out to the others, then to any dish', () => {
    const plan = build(join(pool(20), pool(1, ['korean']), pool(2, ['thai'])), ['korean', 'thai'], 4);
    expect(count(plan, 'korean')).toBe(3);
    expect(count(plan, 'thai')).toBe(6);
    expect(new Set(plan.flatMap((day) => day.items).map((item) => item.recipe.id)).size).toBe(12);
  });

  it('lets only as many dishes leave the cuisine as the targets need', () => {
    // Each Thai dish has 1200 mg sodium per serving, the others 240 mg; the limit is
    // 2300 mg. Whole servings leave room for one. With ±10 % calories (before ch.85)
    // half servings saved a second one; with ±5 % only one combination does
    // (Thai breakfast x1, Thai dinner x0.5, lunch x1.5), which the one-change-at-a-time
    // portion search does not reach, so one is kept.
    const salty = targetsOfSlots.map((kcal) =>
      Array.from({ length: 5 }, () => dish(kcal, ['thai'], { sodium_pdv: 50 })));
    for (const [servings, kept] of [[[1], 1], [[0.5, 1, 1.5, 2], 1]] as const) {
      const plan = build(join(salty, pool(20)), ['thai'], 1, [...servings]);
      expect(plan[0].nutrition?.withinTargets).toBe(true);
      expect(plan[0].withinTolerance).toBe(true);
      expect(count(plan, 'thai')).toBe(kept);
    }
  });

  it('does not force a dish far from the calories of its meal', () => {
    const plan = build(join(pool(5), targetsOfSlots.map((kcal) => [dish(kcal * 8, ['thai'])])), ['thai'], 1);
    expect(count(plan, 'thai')).toBe(0);
  });

  it('changes nothing without favourite cuisines', () => {
    const candidates = join(pool(8), pool(8, ['italian']));
    const ids = (cuisines?: string[]) => build(candidates, cuisines).flatMap((d) => d.items.map((i) => i.recipe.id));
    expect(ids([])).toEqual(ids(undefined));
    // A cuisine no candidate has behaves the same.
    expect(ids(['korean'])).toEqual(ids(undefined));
  });

  it('swaps within the cuisines unless that moves the day further from its targets', () => {
    const korean = dish(500, ['korean']);
    const italian = dish(500, ['italian']);
    const plain = dish(500);
    const all = [plain, italian, korean];
    const groups = [['korean'], ['korean', 'italian']];
    const choose = (candidates: RecipeSummary[]) => candidates[0] ?? null;
    const swap = (bad: RecipeSummary[]) =>
      chooseWithinCuisines(all, groups, choose, (choice) => (bad.includes(choice) ? 1 : 0));
    expect(swap([])).toBe(korean);
    expect(swap([korean])).toBe(italian);
    expect(swap([korean, italian])).toBe(plain);
    expect(chooseWithinCuisines([], groups, choose, () => 0)).toBeNull();
  });

  it('counts matches per cuisine and meal, leaving out unknown dishes', () => {
    const both = dish(500, ['greek', 'middle-eastern']);
    const plain = dish(500);
    const items = [
      { recipeId: both.id, slot: 'lunch' }, { recipeId: plain.id, slot: 'breakfast' },
      { recipeId: 999_999, slot: 'lunch' },
    ];
    expect(cuisineMatches(items, [both, plain], ['middle-eastern', 'korean'])).toEqual({
      cuisines: [{ cuisine: 'middle_eastern', dishes: 1 }, { cuisine: 'korean', dishes: 0 }],
      slots: [
        { slot: 'lunch', dishes: 1, matching: 1 },
        { slot: 'breakfast', dishes: 1, matching: 0 },
      ],
    });
  });
});
