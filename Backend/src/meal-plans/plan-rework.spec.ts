import { EstimatedMicronutrient, ProfileRecommendationRequest, RecipeSummary } from '../ml/ml.types';
import { recipeNameKey } from './meal-planner';
import { CandidateSource, PlanBasis } from './plan-builder';
import { judgeDay, plannedItemData } from './plan-items';
import { KnownDish, rebuildDays, rememberCandidates, reuseDays, StoredDay } from './plan-rework';

const DAILY = 2000;

/** 20 % protein, 30 % fat, 50 % carbohydrate at any size, so a day in balance is on target. */
function recipe(id: number, calories: number, category = 'main_dish'): RecipeSummary {
  const pdv = (share: number, kcalPerG: number, dv: number) => ((calories * share) / kcalPerG / dv) * 100;
  return {
    id,
    name: `Dish ${id}`,
    minutes: 30,
    category,
    calories,
    nutritionPdv: {
      protein_pdv: pdv(0.2, 4, 50),
      total_fat_pdv: pdv(0.3, 9, 65),
      carbohydrates_pdv: pdv(0.5, 4, 300),
      saturated_fat_pdv: 10,
      sodium_pdv: 10,
    },
    dietary: {},
    ingredients: [],
    tags: [],
    ratingsCount: 0,
  } as unknown as RecipeSummary;
}

const TARGETS = {
  proteinG: { min: 60, max: 150 },
  fatG: { min: 44, max: 78 },
  carbohydrateG: { min: 200, max: 320 },
  saturatedFatMaxG: 22,
  sodiumMaxMg: 2000,
};

const basis: PlanBasis = {
  dailyCalories: DAILY,
  targets: TARGETS,
  mealsPerDay: 3,
  filters: {} as PlanBasis['filters'],
  history: { disliked: [], blockedNames: new Set() } as unknown as PlanBasis['history'],
  preferred: new Set(),
  conditions: [],
  bloodType: null,
  sugarMaxG: 50,
  goals: undefined,
  pointGoals: undefined,
  upperLimits: {} as Partial<Record<EstimatedMicronutrient, number>>,
  sideFoods: [],
  richCandidates: 0,
  mergeKnown: false,
  adjustSideAlternatives: false,
};

/** Dishes near the size asked for; `pool` = how many different ones exist. */
function source(pool = 40): CandidateSource & { calls: ProfileRecommendationRequest[] } {
  const calls: ProfileRecommendationRequest[] = [];
  return {
    calls,
    async profileRecommendations(payload) {
      calls.push(payload);
      const size = payload.targetCaloriesPerMeal ?? 600;
      const base = Math.round(size) * 100;
      const excluded = new Set(payload.excludeRecipeIds ?? []);
      return Array.from({ length: pool }, (_, i) => recipe(base + i, size + (i % 5) * 4)).filter((r) => !excluded.has(r.id));
    },
  };
}

// Breakfast 500, lunch 800, dinner 700 kcal.
const SIZES = [500, 800, 700];

function storedDay(dayIndex: number, firstId: number, sizes = SIZES): StoredDay {
  const dishes: KnownDish[] = sizes.map((size, position) => ({ position, recipe: recipe(firstId + position, size), servings: 1 }));
  return {
    dayIndex,
    dishes,
    rows: dishes.map((dish) => plannedItemData({ ...dish, targetCalories: dish.recipe.calories ?? 0, score: 0 })),
    sides: [],
  };
}

const judged = (items: Parameters<typeof plannedItemData>[0][]) => judgeDay(items.map(plannedItemData), [], DAILY, TARGETS);

describe('judgeDay', () => {
  it('is on target only when calories and every nutrient are', () => {
    expect(judgeDay(storedDay(0, 1).rows, [], DAILY, TARGETS)).toMatchObject({ totalCalories: 2000, withinTolerance: true, onTarget: true });
    expect(judgeDay(storedDay(0, 1, [500, 800, 500]).rows, [], DAILY, TARGETS)).toMatchObject({ withinTolerance: false, onTarget: false });
    expect(judgeDay(storedDay(0, 1).rows, [], DAILY, { ...TARGETS, sodiumMaxMg: 100 })).toMatchObject({ withinTolerance: true, onTarget: false });
  });
});

describe('rebuildDays (ch.125)', () => {
  it('keeps the chosen dish and changes every other meal of the chosen days only', async () => {
    const plan = [storedDay(0, 1), storedDay(1, 11), storedDay(2, 21)];
    const { changed, unchanged } = await rebuildDays(source(), basis, plan, {
      dayIndexes: [0, 2], keep: (_day, position) => position === 1, previous: null,
    });
    expect(unchanged).toEqual([]);
    expect(changed.map((day) => day.dayIndex)).toEqual([0, 2]);
    const old = new Set(plan.flatMap((day) => day.dishes.map((dish) => dish.recipe.id)));
    for (const { dayIndex, day } of changed) {
      const keptDish = plan[dayIndex].dishes[1];
      const now = day.items.find((item) => item.position === 1)!;
      expect([now.recipe.id, now.servings]).toEqual([keptDish.recipe.id, keptDish.servings]);
      for (const item of day.items.filter((item) => item.position !== 1)) expect(old.has(item.recipe.id)).toBe(false);
      expect(judged(day.items).onTarget).toBe(true);
    }
    const names = changed.flatMap(({ day }) => day.items.map((item) => recipeNameKey(item.recipe.name)));
    expect(new Set(names).size).toBe(names.length);
  });

  it('leaves a day on target as it was when the new one would miss', async () => {
    const tooSmall: CandidateSource = {
      profileRecommendations: async () => Array.from({ length: 30 }, (_, i) => recipe(5000 + i, 100)),
    };
    const result = await rebuildDays(tooSmall, basis, [storedDay(0, 1)], { dayIndexes: [0], keep: () => false, previous: null });
    expect(result).toEqual({ changed: [], unchanged: [0] });
  });
});

describe('reuseDays (ch.125)', () => {
  it('keeps every dish and portion of a plan that still meets the targets', async () => {
    const reused = await reuseDays(source(), basis, [storedDay(0, 1), storedDay(1, 11)].map(({ dishes }) => ({ dishes, refused: [] })));
    expect(reused).toMatchObject({ keptDishes: 6, servingsChanged: 0, replaced: [] });
    expect(reused.days.map(({ day }) => day.dayIndex)).toEqual([0, 1]);
  });

  it('fills the place of a refused dish and says why', async () => {
    const { dishes } = storedDay(0, 1);
    const reused = await reuseDays(source(), basis, [{ dishes: dishes.slice(1), refused: [{ position: 0, reason: 'blocked' }] }]);
    expect(reused.keptDishes).toBe(2);
    expect(reused.replaced).toEqual([{ dayIndex: 0, position: 0, reason: 'blocked' }]);
    expect(reused.days[0].day.items).toHaveLength(3);
    expect(judged(reused.days[0].day.items).onTarget).toBe(true);
  });

  it('meets the needs of today when the old plan does not', async () => {
    const { dishes } = storedDay(0, 1, [300, 500, 400]);
    const reused = await reuseDays(source(), basis, [{ dishes, refused: [] }]);
    expect(judged(reused.days[0].day.items).onTarget).toBe(true);
    expect(reused.servingsChanged + reused.replaced.length).toBeGreaterThan(0);
  });
});

describe('rememberCandidates', () => {
  it('asks once, and again after a failure', async () => {
    const fake = source();
    const remembered = rememberCandidates(fake);
    const question = { limit: 5, targetCaloriesPerMeal: 500 } as ProfileRecommendationRequest;
    await remembered.profileRecommendations(question);
    await remembered.profileRecommendations({ ...question });
    expect(fake.calls).toHaveLength(1);

    let failures = 1;
    const flaky = rememberCandidates({
      async profileRecommendations() {
        if (failures-- > 0) throw new Error('down');
        return [];
      },
    });
    await expect(flaky.profileRecommendations(question)).rejects.toThrow('down');
    await Promise.resolve();
    await expect(flaky.profileRecommendations(question)).resolves.toEqual([]);
  });
});
