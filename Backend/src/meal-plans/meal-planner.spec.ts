import { RecipeSummary } from '../ml/ml.types';
import {
  buildMealPlan,
  calorieFit,
  chooseReplacement,
  dayPenalty,
  InsufficientCandidatesError,
  isServingOption,
  scaleRecipe,
  SERVING_OPTIONS,
  servingAllowed,
  nutrientsFromGrams,
  nutrientsFromPdv,
  nutritionPenalty,
  offTargets,
  pdvForStorage,
  recipeNutrients,
  recipeNameKey,
  RELAXED_CATEGORIES,
  SLOT_CATEGORIES,
  slotLayout,
  summarizeNutrients,
  targetMacroShares,
} from './meal-planner';

function recipe(id: number, calories: number | null, protein = 20): RecipeSummary {
  return {
    id,
    name: `Recipe ${id}`,
    minutes: 30,
    category: 'main_dish',
    calories,
    nutritionPdv: { protein_pdv: protein },
    dietary: {},
    ingredients: [],
    tags: [],
    ratingsCount: 0,
  };
}

function range(start: number, count: number, calories: (i: number) => number) {
  return Array.from({ length: count }, (_, i) => recipe(start + i, calories(i)));
}

describe('RELAXED_CATEGORIES', () => {
  it('never lets components or drinks into a meal slot', () => {
    expect(RELAXED_CATEGORIES).not.toContain('condiment');
    expect(RELAXED_CATEGORIES).not.toContain('beverage');
    for (const categories of Object.values(SLOT_CATEGORIES)) {
      expect(categories).not.toContain('condiment');
    }
  });
});

describe('targetMacroShares', () => {
  it('uses the midpoints of the protein and fat ranges; carbohydrate is the rest', () => {
    // 2000 kcal: protein 100-150 g -> 125 g = 25 %; fat 44-67 g -> 55.5 g = 24.975 %.
    const shares = targetMacroShares(
      {
        proteinG: { min: 100, max: 150 },
        fatG: { min: 44, max: 67 },
        carbohydrateG: { min: 0, max: 1000 },
        saturatedFatMaxG: 22,
        sodiumMaxMg: 2000,
      },
      2000,
    );
    expect(shares).toEqual({ protein: 0.25, fat: 0.25, carbohydrate: 0.5 });
  });
});

describe('slotLayout', () => {
  it.each([3, 4, 5, 6])('splits 100%% of the daily target for %i meals', (meals) => {
    const layout = slotLayout(meals);
    expect(layout).toHaveLength(meals);
    expect(layout.reduce((sum, spec) => sum + spec.share, 0)).toBeCloseTo(1, 10);
    expect(layout[0].slot).toBe('breakfast');
  });

  it('rejects unsupported meal counts', () => {
    expect(() => slotLayout(2)).toThrow(RangeError);
  });
});

describe('buildMealPlan', () => {
  const target = 2000;
  // Breakfast target 500, lunch 800, dinner 700.
  const candidates = [
    range(1000, 30, (i) => 420 + i * 10),
    range(2000, 30, (i) => 700 + i * 12),
    range(3000, 30, (i) => 600 + i * 11),
  ];

  it('builds a plan without repeated recipes and within the daily tolerance', () => {
    const days = buildMealPlan({ targetDailyCalories: target, days: 7, mealsPerDay: 3, candidates });

    expect(days).toHaveLength(7);
    const ids = days.flatMap((day) => day.items.map((item) => item.recipe.id));
    expect(new Set(ids).size).toBe(21);
    for (const day of days) {
      expect(day.items.map((item) => item.slot)).toEqual(['breakfast', 'lunch', 'dinner']);
      expect(day.withinTolerance).toBe(true);
      expect(Math.abs(day.totalCalories - target)).toBeLessThanOrEqual(target * 0.1);
      expect(day.estimatedProteinG).toBe(30); // 3 x 20% of 50 g
    }
  });

  it('is deterministic', () => {
    const first = buildMealPlan({ targetDailyCalories: target, days: 3, mealsPerDay: 3, candidates });
    const second = buildMealPlan({ targetDailyCalories: target, days: 3, mealsPerDay: 3, candidates });
    expect(second).toEqual(first);
  });

  it('balances a day whose greedy picks overshoot the target', () => {
    // The top-ranked candidates are far too large; smaller ones exist lower down.
    const skewed = [
      [recipe(1, 900), recipe(2, 500)],
      [recipe(3, 1300), recipe(4, 800)],
      [recipe(5, 1200), recipe(6, 700)],
    ];
    const [day] = buildMealPlan({ targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates: skewed });
    expect(day.withinTolerance).toBe(true);
  });

  it('ignores candidates without calorie data and excluded recipes', () => {
    const [day] = buildMealPlan({
      targetDailyCalories: target,
      days: 1,
      mealsPerDay: 3,
      candidates: [
        [recipe(1, null), recipe(2, 500)],
        [recipe(3, 800), recipe(4, 790)],
        [recipe(5, 700)],
      ],
      excludedRecipeIds: new Set([3]),
    });
    expect(day.items.map((item) => item.recipe.id)).toEqual([2, 4, 5]);
  });

  it('prefers recipes similar to liked ones when calorie fit is equal', () => {
    // With realistic list sizes adjacent ranks differ by << the 0.15 bonus.
    const breakfast = range(1, 20, () => 500);
    const [day] = buildMealPlan({
      targetDailyCalories: target,
      days: 1,
      mealsPerDay: 3,
      candidates: [
        breakfast,
        [recipe(3, 800)],
        [recipe(5, 700)],
      ],
      preferredRecipeIds: new Set([2]),
    });
    expect(day.items[0].recipe.id).toBe(2);
  });

  it('never puts two recipes with the same normalized name in one plan', () => {
    const named = (id: number, calories: number, name: string) => ({ ...recipe(id, calories), name });
    // Lunch and dinner lists both lead with "Banana Bread" variants; day 2
    // must not reuse the name either.
    const days = buildMealPlan({
      targetDailyCalories: target,
      days: 2,
      mealsPerDay: 3,
      candidates: [
        [named(1, 500, 'Oat Bowl'), named(2, 500, 'oat  bowl!'), named(9, 500, 'Eggs')],
        [named(3, 800, 'Banana Bread'), named(4, 800, 'Chili'), named(10, 800, 'Stew')],
        [named(5, 700, 'banana-bread'), named(6, 700, 'Soup'), named(11, 700, 'Pie')],
      ],
    });
    const names = days.flatMap((day) => day.items.map((item) => recipeNameKey(item.recipe.name)));
    expect(new Set(names).size).toBe(6);
    expect(days[0].items.map((item) => item.recipe.id)).toEqual([1, 3, 6]);
    expect(days[1].items.map((item) => item.recipe.id)).toEqual([9, 4, 11]);
  });

  it('normalizes names like the ML service', () => {
    expect(recipeNameKey("Mom's  Meat-Loaf!")).toBe('mom s meat loaf');
    expect(recipeNameKey('CrÃ¨me BrÃ»lÃ©e')).toBe('crme brle');
    expect(recipeNameKey(undefined)).toBe('');
  });

  it('reports which slot lacks distinct candidates', () => {
    expect(() =>
      buildMealPlan({
        targetDailyCalories: target,
        days: 2,
        mealsPerDay: 3,
        candidates: [[recipe(1, 500)], [recipe(3, 800), recipe(4, 800)], [recipe(5, 700), recipe(6, 700)]],
      }),
    ).toThrow(InsufficientCandidatesError);
  });
});

function fullRecipe(
  id: number,
  calories: number,
  pdv: { protein: number; fat: number; carb: number; satFat?: number; sodium?: number },
): RecipeSummary {
  return {
    ...recipe(id, calories),
    nutritionPdv: {
      protein_pdv: pdv.protein,
      total_fat_pdv: pdv.fat,
      carbohydrates_pdv: pdv.carb,
      saturated_fat_pdv: pdv.satFat ?? 10,
      sodium_pdv: pdv.sodium ?? 10,
    },
  };
}

describe('nutrition-aware planning', () => {
  it('converts %DV with the FDA pre-2016 references', () => {
    expect(
      nutrientsFromPdv({
        protein_pdv: 100,
        total_fat_pdv: 100,
        carbohydrates_pdv: 100,
        saturated_fat_pdv: 100,
        sodium_pdv: 100,
      }),
    ).toEqual({ proteinG: 50, fatG: 65, carbohydrateG: 300, saturatedFatG: 20, sodiumMg: 2400 });
    expect(nutrientsFromPdv({ protein_pdv: 10 })).toBeNull();
  });

  it('prefers published grams over %DV and stores them as exact %DV equivalents', () => {
    const base = fullRecipe(1, 500, { protein: 40, fat: 30, carb: 20, satFat: 25, sodium: 30 });
    const grams = {
      calories: 500, proteinG: 21.3, fatG: 18.9, carbohydrateG: 61.7, saturatedFatG: 4.9,
      fiberG: 2, sugarG: 5, sodiumMg: 731, cholesterolMg: 40, source: 'foodcom_grams' as const,
    };
    const withGrams = { ...base, nutrition: grams };
    expect(recipeNutrients(withGrams)).toEqual({
      proteinG: 21.3, fatG: 18.9, carbohydrateG: 61.7, saturatedFatG: 4.9, sodiumMg: 731,
    });
    // Without grams (or with an incomplete block) the %DV estimate is used.
    expect(recipeNutrients(base)).toEqual(nutrientsFromPdv(base.nutritionPdv));
    expect(nutrientsFromGrams({ ...grams, sodiumMg: null })).toBeNull();
    expect(recipeNutrients({ ...base, nutrition: { ...grams, sodiumMg: null } })).toEqual(
      nutrientsFromPdv(base.nutritionPdv),
    );
    // Round trip through the stored %DV columns returns the published grams.
    const stored = nutrientsFromPdv(pdvForStorage(withGrams))!;
    expect(stored.proteinG).toBeCloseTo(21.3, 10);
    expect(stored.carbohydrateG).toBeCloseTo(61.7, 10);
    expect(stored.sodiumMg).toBeCloseTo(731, 10);
    expect(pdvForStorage(base)).toEqual({
      protein_pdv: 40, total_fat_pdv: 30, carbohydrates_pdv: 20, saturated_fat_pdv: 25, sodium_pdv: 30,
    });
    const [day] = buildMealPlan({
      targetDailyCalories: 1500,
      days: 1,
      mealsPerDay: 3,
      candidates: [
        [withGrams],
        [{ ...withGrams, id: 2, name: 'Recipe 2' }],
        [{ ...withGrams, id: 3, name: 'Recipe 3' }],
      ],
    });
    expect(day.estimatedProteinG).toBe(64); // 3 x 21.3 g, not 3 x 40 % of 50 g
    expect(day.nutrition?.carbohydrateG).toBe(185);
  });

  it('swaps a low-protein pick for a candidate that meets the protein range', () => {
    // Target 1500 kcal: breakfast 375, lunch 600, dinner 525.
    // Greedy picks are calorie-perfect but low in protein (3 x 10 g = 30 g);
    // lower-ranked dinners carry more protein (80 % DV = 40 g).
    const targets = {
      proteinG: { min: 70, max: 100 },
      fatG: { min: 0, max: 1000 },
      carbohydrateG: { min: 0, max: 1000 },
      saturatedFatMaxG: 1000,
      sodiumMaxMg: 100000,
    };
    const low = { protein: 20, fat: 20, carb: 20 };
    const candidates = [
      [fullRecipe(1, 375, low), fullRecipe(2, 370, { ...low, protein: 60 })],
      [fullRecipe(3, 600, low), fullRecipe(4, 590, { ...low, protein: 80 })],
      [fullRecipe(5, 525, low), fullRecipe(6, 520, { ...low, protein: 80 })],
    ];
    const [plain] = buildMealPlan({ targetDailyCalories: 1500, days: 1, mealsPerDay: 3, candidates });
    expect(plain.nutrition?.proteinG).toBe(30);
    expect(plain.nutrition?.withinTargets).toBeNull();

    const [balanced] = buildMealPlan({
      targetDailyCalories: 1500,
      days: 1,
      mealsPerDay: 3,
      candidates,
      nutritionTargets: targets,
    });
    expect(balanced.nutrition?.proteinG).toBeGreaterThanOrEqual(70);
    expect(balanced.nutrition?.withinTargets).toBe(true);
    expect(balanced.withinTolerance).toBe(true);
  });

  it('penalises excess sodium and saturated fat relative to the limits', () => {
    const targets = {
      proteinG: { min: 0, max: 1000 },
      fatG: { min: 0, max: 1000 },
      carbohydrateG: { min: 0, max: 1000 },
      saturatedFatMaxG: 20,
      sodiumMaxMg: 2000,
    };
    expect(
      nutritionPenalty(
        { proteinG: 50, fatG: 50, carbohydrateG: 200, saturatedFatG: 30, sodiumMg: 3000 },
        targets,
      ),
    ).toBeCloseTo(0.5 + 0.5, 10);
  });

  it('penalises protein only below the minimum or above the 35 % energy limit', () => {
    // Recommended 80-100 g, upper limit 175 g; midpoint 90 g normalises the distance.
    const targets = {
      proteinG: { min: 80, max: 100 },
      proteinUpperLimitG: 175,
      fatG: { min: 0, max: 1000 },
      carbohydrateG: { min: 0, max: 1000 },
      saturatedFatMaxG: 1000,
      sodiumMaxMg: 100000,
    };
    const day = (proteinG: number) => ({ proteinG, fatG: 50, carbohydrateG: 200, saturatedFatG: 0, sodiumMg: 0 });
    expect(nutritionPenalty(day(140), targets)).toBe(0);
    expect(nutritionPenalty(day(175), targets)).toBe(0);
    expect(nutritionPenalty(day(193), targets)).toBeCloseTo(18 / 90, 10);
    expect(nutritionPenalty(day(71), targets)).toBeCloseTo(9 / 90, 10);
    // Plans stored before the limit existed fall back to the recommended maximum.
    const { proteinUpperLimitG: _ignored, ...legacy } = targets;
    expect(nutritionPenalty(day(109), legacy)).toBeCloseTo(9 / 90, 10);
  });
});

describe('dishes with missing nutrients (ch.78)', () => {
  const targets = {
    proteinG: { min: 60, max: 100 },
    fatG: { min: 0, max: 1000 },
    carbohydrateG: { min: 0, max: 2000 },
    saturatedFatMaxG: 1000,
    sodiumMaxMg: 2300,
  };
  const ok = { protein: 50, fat: 20, carb: 20, sodium: 10 };
  const salty = { ...ok, sodium: 500 };
  const unchecked = (id: number, calories: number) => {
    const r = fullRecipe(id, calories, salty);
    return { ...r, nutritionPdv: { ...r.nutritionPdv, sodium_pdv: null } };
  };

  it('never makes a day look better than the same day with its numbers', () => {
    const others = [fullRecipe(10, 700, ok), fullRecipe(11, 800, ok)];
    const known = dayPenalty([...others, fullRecipe(1, 500, salty)], 2000, targets);
    const missing = dayPenalty([...others, unchecked(1, 500)], 2000, targets);
    expect(known).toBeGreaterThan(0);
    expect(missing).toBeGreaterThan(known);
    // Fewer unchecked dishes is better; with the same number the calories decide.
    const two = dayPenalty([others[0], unchecked(2, 800), unchecked(1, 500)], 2000, targets);
    expect(two).toBeGreaterThan(missing);
    expect(dayPenalty([...others, unchecked(1, 1500)], 2000, targets)).toBeGreaterThan(missing);
  });

  it('is replaced while planning when a dish with its numbers fits', () => {
    const input = {
      targetDailyCalories: 2000, days: 1, mealsPerDay: 3,
      candidates: [
        [unchecked(1, 500), fullRecipe(2, 490, ok)],
        [fullRecipe(3, 800, ok)],
        [fullRecipe(5, 700, ok)],
      ],
    };
    const [day] = buildMealPlan({ ...input, nutritionTargets: targets });
    expect(day.items.map((item) => item.recipe.id)).toEqual([2, 3, 5]);
    expect(day.nutrition?.withinTargets).toBe(true);
    // Without targets nothing is checked, so the best calorie fit stays.
    expect(buildMealPlan(input)[0].items[0].recipe.id).toBe(1);
  });

  it('is still used when no other dish is left', () => {
    const [day] = buildMealPlan({
      targetDailyCalories: 2000, days: 1, mealsPerDay: 3, nutritionTargets: targets, servingOptions: SERVING_OPTIONS,
      candidates: [[unchecked(1, 500)], [fullRecipe(3, 800, ok)], [fullRecipe(5, 700, ok)]],
    });
    expect(day.items[0].recipe.id).toBe(1);
    expect(day.nutrition).toBeNull();
  });

  it('is not preferred by a swap, with or without portions', () => {
    const otherRecipes = [fullRecipe(10, 700, ok), fullRecipe(11, 800, ok)];
    const pool = [unchecked(1, 500), fullRecipe(2, 540, { ...ok, sodium: 100 })];
    const swap = (choice?: { options: readonly number[]; otherServings: number[] }) =>
      chooseReplacement(pool, 500, 1500, 2000, new Set(), { otherRecipes, targets }, [], choice)!.recipe.id;
    expect(swap()).toBe(2);
    expect(swap({ options: SERVING_OPTIONS, otherServings: [1, 1] })).toBe(2);
  });
});

describe('offTargets (ch.78)', () => {
  const targets = {
    proteinG: { min: 60, max: 100 },
    proteinUpperLimitG: 175,
    fatG: { min: 40, max: 70 },
    carbohydrateG: { min: 200, max: 300 },
    saturatedFatMaxG: 20,
    sodiumMaxMg: 2000,
  };
  const good = { proteinG: 80, fatG: 50, carbohydrateG: 250, saturatedFatG: 15, sodiumMg: 1500 };

  it('names each nutrient and direction', () => {
    expect(offTargets(good, targets)).toEqual([]);
    expect(offTargets({ proteinG: 50, fatG: 80, carbohydrateG: 190, saturatedFatG: 21, sodiumMg: 2001 }, targets)).toEqual([
      { nutrient: 'protein', direction: 'below' },
      { nutrient: 'fat', direction: 'above' },
      { nutrient: 'carbohydrate', direction: 'below' },
      { nutrient: 'saturatedFat', direction: 'above' },
      { nutrient: 'sodium', direction: 'above' },
    ]);
  });

  it('allows protein up to the upper limit, or the recommended maximum in older plans', () => {
    expect(offTargets({ ...good, proteinG: 130 }, targets)).toEqual([]);
    expect(offTargets({ ...good, proteinG: 176 }, targets)).toEqual([{ nutrient: 'protein', direction: 'above' }]);
    const { proteinUpperLimitG: _ignored, ...legacy } = targets;
    expect(offTargets({ ...good, proteinG: 130 }, legacy)).toEqual([{ nutrient: 'protein', direction: 'above' }]);
  });

  it('agrees with nutritionPenalty at and around every bound', () => {
    const bounds: Array<[keyof typeof good, number]> = [
      ['proteinG', 60], ['proteinG', 100], ['proteinG', 175], ['fatG', 40], ['fatG', 70],
      ['carbohydrateG', 200], ['carbohydrateG', 300], ['saturatedFatG', 20], ['sodiumMg', 2000],
    ];
    for (const [key, bound] of bounds) {
      for (const value of [bound - 0.3, bound, bound + 0.3]) {
        const n = { ...good, [key]: value };
        expect([key, value, offTargets(n, targets).length === 0])
          .toEqual([key, value, nutritionPenalty(n, targets) === 0]);
      }
    }
  });

  it('checks unrounded amounts, so a rounded value on the bound can still be named', () => {
    expect(summarizeNutrients({ ...good, fatG: 70.3 }, targets)).toMatchObject({
      fatG: 70, withinTargets: false, offTargets: [{ nutrient: 'fat', direction: 'above' }],
    });
    expect(summarizeNutrients(good, null)).toMatchObject({ withinTargets: null, offTargets: null });
  });
});

describe('nutrition-aware chooseReplacement', () => {
  const wide = {
    proteinG: { min: 0, max: 1000 },
    fatG: { min: 0, max: 1000 },
    carbohydrateG: { min: 0, max: 2000 },
    saturatedFatMaxG: 1000,
    sodiumMaxMg: 2300,
  };
  const others = [
    fullRecipe(10, 700, { protein: 30, fat: 30, carb: 30 }),
    fullRecipe(11, 800, { protein: 30, fat: 30, carb: 30 }),
  ];
  // A: calorie-perfect but 200 % DV sodium (4800 mg); B: 40 kcal off, low sodium.
  const salty = fullRecipe(1, 500, { protein: 20, fat: 20, carb: 20, sodium: 200 });
  const balanced = fullRecipe(2, 540, { protein: 20, fat: 20, carb: 20, sodium: 10 });

  it('calorie-only mode keeps the calorie-perfect (salty) recipe', () => {
    expect(chooseReplacement([salty, balanced], 500, 1500, 2000, new Set())!.recipe.id).toBe(1);
  });

  it('with targets it picks the recipe that keeps the whole day within limits', () => {
    const result = chooseReplacement([salty, balanced], 500, 1500, 2000, new Set(), {
      otherRecipes: others,
      targets: wide,
    });
    expect(result!.recipe.id).toBe(2);
    expect(dayPenalty([...others, balanced], 2000, wide)).toBe(0);
    expect(dayPenalty([...others, salty], 2000, wide)).toBeGreaterThan(0);
  });

  it('still excludes recipes already in the plan', () => {
    expect(
      chooseReplacement([balanced], 500, 1500, 2000, new Set([2]), { otherRecipes: others, targets: wide }),
    ).toBeNull();
  });
});

describe('chooseReplacement', () => {
  it('chooses the unused candidate that keeps the day closest to target', () => {
    const result = chooseReplacement(
      [recipe(1, 300), recipe(2, 520), recipe(3, 900)],
      500,
      1500,
      2000,
      new Set([2]),
    );
    expect(result?.recipe.id).toBe(1);
    expect(chooseReplacement([recipe(2, 500)], 500, 1500, 2000, new Set([2]))).toBeNull();
  });

  it('skips candidates whose normalized name is already in the plan', () => {
    const bread = { ...recipe(1, 500), name: 'Banana Bread!' };
    const stew = { ...recipe(2, 450), name: 'Stew' };
    const pick = chooseReplacement([bread, stew], 500, 1500, 2000, new Set(), undefined, [
      'banana  bread',
      'Chili',
    ]);
    expect(pick?.recipe.id).toBe(2);
    expect(
      chooseReplacement([bread], 500, 1500, 2000, new Set(), undefined, ['BANANA-BREAD']),
    ).toBeNull();
  });

  it('scores perfect calorie matches as 1', () => {
    expect(calorieFit(500, 500)).toBe(1);
    expect(calorieFit(750, 500)).toBeCloseTo(1 / 1.5);
  });
});

describe('portions (chapter 52)', () => {
  it('scales calories, %DV and grams by the number of servings', () => {
    const base: RecipeSummary = {
      ...recipe(1, 300, 20),
      nutrition: {
        calories: 300, proteinG: 10, fatG: 5, carbohydrateG: 40, saturatedFatG: 2,
        fiberG: null, sugarG: 3, sodiumMg: 400, cholesterolMg: 0, source: 'foodcom_grams',
      },
    };
    expect(scaleRecipe(base, 1)).toBe(base);
    const big = scaleRecipe(base, 1.5);
    expect(big.calories).toBe(450);
    expect(big.nutritionPdv.protein_pdv).toBe(30);
    expect(big.nutrition).toMatchObject({ proteinG: 15, sodiumMg: 600, fiberG: null });
    expect(base.calories).toBe(300);
  });

  it('keeps portions near the slot target', () => {
    expect(servingAllowed(250, 2, 500)).toBe(true); // 500 vs 500
    expect(servingAllowed(500, 2, 500)).toBe(false); // 1000: 100 % above
    expect(servingAllowed(500, 1.5, 500)).toBe(true); // 750: 50 % above
    expect(servingAllowed(1200, 0.5, 500)).toBe(true); // already far, moves closer
    expect(isServingOption(1.5)).toBe(true);
    expect(isServingOption(3)).toBe(false);
  });

  it('plans every item as 1 serving without serving options', () => {
    const days = buildMealPlan({
      targetDailyCalories: 2000, days: 1, mealsPerDay: 3,
      candidates: [range(1, 5, () => 250), range(10, 5, () => 250), range(20, 5, () => 250)],
    });
    expect(days[0].items.map((i) => i.servings)).toEqual([1, 1, 1]);
    expect(days[0].totalCalories).toBe(750);
  });

  it('raises portions of small recipes towards the day target', () => {
    const days = buildMealPlan({
      targetDailyCalories: 2000, days: 1, mealsPerDay: 3,
      candidates: [range(1, 5, () => 250), range(10, 5, () => 250), range(20, 5, () => 250)],
      servingOptions: SERVING_OPTIONS,
    });
    expect(days[0].items.map((i) => i.servings)).toEqual([2, 2, 2]);
    expect(days[0].totalCalories).toBe(1500);
    expect(days[0].items[0].recipe.calories).toBe(250);
  });

  it('leaves a day on target at 1 serving', () => {
    const days = buildMealPlan({
      targetDailyCalories: 2000, days: 1, mealsPerDay: 3,
      candidates: [range(1, 5, () => 500), range(10, 5, () => 800), range(20, 5, () => 700)],
      servingOptions: SERVING_OPTIONS,
    });
    expect(days[0].items.map((i) => i.servings)).toEqual([1, 1, 1]);
  });

  it('lets a replacement take another portion', () => {
    const pick = chooseReplacement([recipe(1, 400)], 800, 1200, 2000, new Set(), undefined, [], {
      options: SERVING_OPTIONS,
      otherServings: [1, 1],
    });
    expect(pick).toMatchObject({ servings: 2 });
    const plain = chooseReplacement([recipe(1, 400)], 800, 1200, 2000, new Set());
    expect(plain).toMatchObject({ servings: 1 });
  });
});
