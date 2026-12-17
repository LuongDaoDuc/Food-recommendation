import { ESTIMATED_MICRONUTRIENTS, EstimatedMicronutrient, RecipeSummary } from '../ml/ml.types';
import {
  buildMealPlan,
  calorieFit,
  chooseReplacement,
  replacementChoices,
  dayPenalty,
  hasMicronutrients,
  InsufficientCandidatesError,
  isServingOption,
  itemAsEaten,
  knownMicronutrients,
  micronutrientShortfall,
  splitMicronutrientRich,
  missesNewTarget,
  scaleRecipe,
  SERVING_OPTIONS,
  servingAllowed,
  nutrientsFromGrams,
  nutrientsFromPdv,
  nutritionPenalty,
  offTargets,
  rebalanceServings,
  pdvForStorage,
  recipeNutrients,
  recipeNameKey,
  RELAXED_CATEGORIES,
  SLOT_CATEGORIES,
  slotLayout,
  sumNutrients,
  summarizeNutrients,
  targetMacroShares,
  targetPenalty,
  type KnownFirstDiagnostics,
  buildKnownPlan,
  mergeKnownDays,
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

describe('replacementChoices (ch.121)', () => {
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
  const context = { otherRecipes: others, targets: wide };
  const salty = fullRecipe(1, 500, { protein: 20, fat: 20, carb: 20, sodium: 200 });
  const balanced = fullRecipe(2, 540, { protein: 20, fat: 20, carb: 20, sodium: 10 });
  const tooBig = fullRecipe(3, 1400, { protein: 20, fat: 20, carb: 20, sodium: 10 });
  const close = fullRecipe(4, 500, { protein: 20, fat: 20, carb: 20, sodium: 10 });

  it('lists only dishes that keep a day on every target, closest first', () => {
    const list = replacementChoices([salty, balanced, tooBig, close], 500, 1500, 2000, new Set(), context, [], undefined,
      { penaltyNow: 0 });
    expect(list.map((choice) => choice.recipe.id).sort()).toEqual([2, 4]);
    expect(list.every((choice) => choice.penalty === 0)).toBe(true);
    for (const choice of list) expect(dayPenalty([...others, choice.recipe], 2000, wide)).toBe(0);
  });

  it('on a day already off target lists dishes that do not make it worse', () => {
    const now = dayPenalty([...others, salty], 2000, wide);
    const worse = fullRecipe(9, 1400, { protein: 20, fat: 20, carb: 20, sodium: 300 });
    const list = replacementChoices([balanced, worse], 500, 1500, 2000, new Set(), context, [], undefined,
      { penaltyNow: now });
    expect(list.map((choice) => choice.recipe.id)).toEqual([2]);
  });

  it('keeps out excluded dishes and names already in the plan, one dish per name, up to the limit', () => {
    const copy = { ...close, id: 5 };
    const named = { ...balanced, id: 6, name: 'Chili' };
    const list = replacementChoices([balanced, close, copy, named], 500, 1500, 2000, new Set([2]), context, ['chili'],
      undefined, { penaltyNow: 0 });
    expect(list.map((choice) => choice.recipe.id)).toEqual([4]);
    const many = Array.from({ length: 15 }, (_, i) => ({ ...close, id: 100 + i, name: `Dish ${i}` }));
    expect(replacementChoices(many, 500, 1500, 2000, new Set(), context, [], undefined, { penaltyNow: 0, limit: 10 }))
      .toHaveLength(10);
  });

  it('puts dishes of the preferred cuisines first without letting others miss a target', () => {
    const viet = { ...balanced, id: 7, name: 'Pho', cuisines: ['vietnamese'] };
    const list = replacementChoices([close, viet, salty], 500, 1500, 2000, new Set(), context, [], undefined,
      { penaltyNow: 0, cuisineGroups: [['vietnamese']] });
    expect(list.map((choice) => choice.recipe.id)).toEqual([7, 4]);
  });

  it('gives each dish the portion a swap would give it', () => {
    const small = recipe(8, 400);
    const list = replacementChoices([small], 800, 1200, 2000, new Set(), undefined, [],
      { options: SERVING_OPTIONS, otherServings: [1, 1] }, { penaltyNow: 0 });
    expect(list[0]).toMatchObject({ servings: 2 });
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

describe('rebalanceServings (ch.94)', () => {
  const day = (servings: number[]) => [
    { recipe: recipe(1, 500), servings: servings[0] },
    { recipe: recipe(2, 700), servings: servings[1] },
    { recipe: recipe(3, 600), servings: servings[2] },
  ];
  const total = (servings: number[]) => servings[0] * 500 + servings[1] * 700 + servings[2] * 600;

  it("brings the user's example back to 1800 kcal with quarter servings", () => {
    // Breakfast raised from 1 to 2 servings: 1000 + 700 + 600 = 2300 kcal.
    const chosen = rebalanceServings(day([2, 1, 1]), 0, 1800, undefined);
    expect(chosen[0]).toBe(2);
    expect(Math.abs(total(chosen) - 1800) / 1800).toBeLessThanOrEqual(0.05);
    expect(chosen.slice(1).every((s) => s < 1)).toBe(true);
  });

  it('raises the other dishes when a dish is lowered', () => {
    const chosen = rebalanceServings(day([0.25, 1, 1]), 0, 1800, undefined);
    expect(chosen[0]).toBe(0.25);
    expect(Math.abs(total(chosen) - 1800) / 1800).toBeLessThanOrEqual(0.05);
  });

  it('changes nothing when the day is already on target', () => {
    expect(rebalanceServings(day([1, 1, 1]), 0, 1800, undefined)).toEqual([1, 1, 1]);
  });

  it('keeps dishes without calories and the dish the user set', () => {
    const items = [...day([2, 1, 1]), { recipe: recipe(4, null), servings: 1.5 }];
    const chosen = rebalanceServings(items, 0, 1800, undefined);
    expect(chosen[0]).toBe(2);
    expect(chosen[3]).toBe(1.5);
  });

  it('gets as close as the portions allow when the target cannot be reached', () => {
    // 2 servings of 2000 kcal alone are past 1800: the others go to the smallest portion.
    const items = [{ recipe: recipe(1, 2000), servings: 2 }, ...day([1, 1, 1]).slice(1)];
    expect(rebalanceServings(items, 0, 1800, undefined)).toEqual([2, 0.25, 0.25]);
  });

  it('only uses the allowed portions and is fast enough for six meals', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ recipe: recipe(i + 1, 300 + i * 40), servings: 1 }));
    items[0].servings = 2;
    const started = Date.now();
    const chosen = rebalanceServings(items, 0, 2000, undefined);
    expect(Date.now() - started).toBeLessThan(2000);
    for (const s of chosen) expect([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]).toContain(s);
    const eaten = chosen.reduce((sum, s, i) => sum + s * (300 + i * 40), 0);
    expect(Math.abs(eaten - 2000) / 2000).toBeLessThanOrEqual(0.05);
  });

  it('uses the nutrition targets when they are given', () => {
    const targets = {
      proteinG: { min: 60, max: 120 }, fatG: { min: 0, max: 1000 }, carbohydrateG: { min: 0, max: 1000 },
      saturatedFatMaxG: 1000, sodiumMaxMg: 100000,
    };
    // protein_pdv 20 = 10 g per serving; the planner penalty must not get worse than without adjusting.
    const items = day([2, 1, 1]);
    const chosen = rebalanceServings(items, 0, 1800, targets);
    const eaten = (servings: number[]) => items.map((item, i) => scaleRecipe(item.recipe, servings[i]));
    expect(dayPenalty(eaten(chosen), 1800, targets)).toBeLessThanOrEqual(dayPenalty(eaten([2, 1, 1]), 1800, targets));
  });
});

describe('micronutrients, a secondary preference (ch.102)', () => {
  const target = 2000;
  /** Every one of the 12 nutrients at `share` of a goal of 100 per serving. */
  const withMicros = (r: RecipeSummary, share: number): RecipeSummary => ({
    ...r,
    estimatedMicronutrients: {
      source: 'usda_fdc_estimate',
      perServing: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 100 * share])) as Record<
        EstimatedMicronutrient,
        number | null
      >,
    },
  });
  const goals = Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 100]));

  it('counts only recipes with an estimate, and scales it with the portion', () => {
    const rich = withMicros(recipe(1, 500), 0.5);
    expect(hasMicronutrients(rich)).toBe(true);
    expect(hasMicronutrients(recipe(2, 500))).toBe(false);
    expect(knownMicronutrients([rich, recipe(2, 500)]).known).toBe(1);
    expect(micronutrientShortfall([rich, recipe(2, 500)], goals)).toBeCloseTo(0.5, 10);
    expect(micronutrientShortfall([scaleRecipe(rich, 2)], goals)).toBe(0);
    expect(micronutrientShortfall([withMicros(recipe(3, 500), 3)], goals)).toBe(0); // no reward above 100 %
    expect(micronutrientShortfall([recipe(2, 500)], goals)).toBe(1);
    expect(micronutrientShortfall([rich], {})).toBe(0);
  });

  it('a nutrient the matched foods do not give counts as 0', () => {
    const partial = withMicros(recipe(1, 500), 1);
    partial.estimatedMicronutrients!.perServing.vitaminD = null;
    expect(micronutrientShortfall([partial], goals)).toBeCloseTo(1 / 12, 10);
  });

  it('prefers a dish with an estimate when the day meets its targets as well', () => {
    // With realistic list sizes adjacent ranks differ by little (score floor 0.25).
    const candidates = [
      [recipe(1, 500), recipe(2, 505), withMicros(recipe(3, 500), 0.4), ...range(10, 17, () => 500)],
      [recipe(4, 800)],
      [recipe(5, 700)],
    ];
    const [plain] = buildMealPlan({ targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates });
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates, micronutrientGoals: goals,
    });
    expect(plain.items[0].recipe.id).toBe(1);
    expect(day.items.map((item) => item.recipe.id)).toEqual([3, 4, 5]);
    expect(day.withinTolerance).toBe(true);
  });

  it('never trades a target for vitamins and minerals', () => {
    // The rich dish would put the day 25 % over its calories.
    const candidates = [
      [recipe(1, 500), withMicros(recipe(3, 1000), 1)],
      [recipe(4, 800)],
      [recipe(5, 700)],
    ];
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates, micronutrientGoals: goals,
    });
    expect(day.items[0].recipe.id).toBe(1);
  });

  it('keeps the score floor of the balancing steps', () => {
    // 40 candidates: the rich one ranks last, far below the chosen dish.
    const breakfast = [...range(1, 39, () => 500), withMicros(recipe(100, 1200), 1)];
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3,
      candidates: [breakfast, [recipe(200, 800)], [recipe(300, 700)]],
      micronutrientGoals: goals,
    });
    expect(day.items[0].recipe.id).toBe(1);
  });

  it('ch.118: replaces a dish without an estimate first, even when the shortfall does not drop', () => {
    // Lunch alone meets every goal, so the usual swaps see no gain in dish 3.
    const candidates = [
      [recipe(1, 500), recipe(2, 505), withMicros(recipe(3, 500), 0.01), ...range(10, 17, () => 500)],
      [withMicros(recipe(4, 800), 1)],
      [recipe(5, 700)],
    ];
    const base = { targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates, micronutrientGoals: goals };
    const diagnostics: KnownFirstDiagnostics = { dishesLeft: 0, reasons: {} };
    const [usual] = buildMealPlan({ ...base, micronutrientDiagnostics: diagnostics });
    expect(usual.items.map((item) => item.recipe.id)).toEqual([1, 4, 5]);
    // Dish 1 could be replaced under every rule; dinner has no candidate with an estimate.
    expect(diagnostics).toEqual({ dishesLeft: 2, reasons: { passesAllRules: 1, noEstimateAboveScoreFloor: 1 } });
    const [day] = buildMealPlan({ ...base, micronutrientKnownFirst: true });
    expect(day.items.map((item) => item.recipe.id)).toEqual([3, 4, 5]);
    expect(day.withinTolerance).toBe(true);
  });

  it('ch.118: never trades a target to replace a dish without an estimate', () => {
    const candidates = [
      [recipe(1, 500), withMicros(recipe(3, 1000), 1)],
      [recipe(4, 800)],
      [recipe(5, 700)],
    ];
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates, micronutrientGoals: goals,
      micronutrientKnownFirst: true,
    });
    expect(day.items[0].recipe.id).toBe(1);
  });

  describe('ch.118: days of a plan with estimates (mergeKnownDays)', () => {
    const candidates = [
      [...range(1, 6, () => 500), withMicros(recipe(101, 500), 0.2), withMicros(recipe(102, 500), 0.2), withMicros(recipe(103, 500), 0.2)],
      [...range(11, 6, () => 800), withMicros(recipe(111, 800), 0.2), withMicros(recipe(112, 800), 0.2), withMicros(recipe(113, 800), 0.2)],
      [...range(21, 6, () => 700), withMicros(recipe(121, 700), 0.2), withMicros(recipe(122, 700), 0.2), withMicros(recipe(123, 700), 0.2)],
    ];
    const input = { targetDailyCalories: target, days: 2, mealsPerDay: 3, candidates };
    const ids = (days: { items: { recipe: RecipeSummary }[] }[]) => days.map((d) => d.items.map((i) => i.recipe.id));
    const always = { meets: () => true, accept: () => undefined };

    it('builds the plan from dishes with an estimate, leaving out the usual dishes', () => {
      const usual = buildMealPlan(input);
      const known = buildKnownPlan(input, usual)!;
      expect(known.flatMap((d) => d.items).every((i) => hasMicronutrients(i.recipe))).toBe(true);
      const usualIds = new Set(ids(usual).flat());
      expect(ids(known).flat().some((id) => usualIds.has(id))).toBe(false);
      // a meal without any candidate with an estimate (and no rich ones): no plan
      expect(buildKnownPlan({ ...input, candidates: [candidates[0], range(11, 6, () => 800), candidates[2]] }, usual)).toBeNull();
    });

    it('takes a day only when it has more dishes with an estimate and the finished day meets the targets', () => {
      const usual = buildMealPlan(input);
      const known = buildKnownPlan(input, usual);
      const stats = { daysTaken: 0, rejected: { notMoreKnown: 0, cuisine: 0, duplicate: 0, targets: 0 } };
      expect(ids(mergeKnownDays(usual, known, always, stats))).toEqual(ids(known!));
      expect(stats.daysTaken).toBe(2);
      // the check refuses day 2: it stays the usual one
      const accepted: number[] = [];
      const check = { meets: (day: { dayIndex: number }) => day.dayIndex === 0, accept: (day: { dayIndex: number }) => accepted.push(day.dayIndex) };
      const stats2 = { daysTaken: 0, rejected: { notMoreKnown: 0, cuisine: 0, duplicate: 0, targets: 0 } };
      const merged = mergeKnownDays(usual, known, check, stats2);
      expect(ids(merged)).toEqual([ids(known!)[0], ids(usual)[1]]);
      expect(stats2.rejected.targets).toBe(1);
      expect(accepted).toEqual([0, 1]); // every kept day is recorded, in order
      // no plan with estimates: the usual plan
      expect(mergeKnownDays(usual, null, always)).toEqual(usual);
    });

    it('keeps at least as many dishes of the chosen cuisines', () => {
      const usual = buildMealPlan(input);
      const known = buildKnownPlan(input, usual)!;
      // the usual day 1 has a dish of the chosen cuisine, the day with estimates none
      const tagged = [{ ...usual[0], items: usual[0].items.map((i, k) => (k === 0 ? { ...i, recipe: { ...i.recipe, cuisines: ['italian'] } } : i)) }, usual[1]];
      const stats = { daysTaken: 0, rejected: { notMoreKnown: 0, cuisine: 0, duplicate: 0, targets: 0 } };
      const merged = mergeKnownDays(tagged, known, always, stats, ['italian']);
      expect(merged[0]).toBe(tagged[0]);
      expect(merged[1]).toBe(known[1]);
      expect(stats.rejected.cuisine).toBe(1);
    });

    it('never repeats a dish of another day', () => {
      const usual = buildMealPlan(input);
      const known = buildKnownPlan(input, usual)!;
      // day 2 of the usual plan holds a dish of known day 1
      const clash = [usual[0], { ...usual[1], items: [{ ...usual[1].items[0], recipe: known[0].items[0].recipe }, ...usual[1].items.slice(1)] }];
      const stats = { daysTaken: 0, rejected: { notMoreKnown: 0, cuisine: 0, duplicate: 0, targets: 0 } };
      const merged = mergeKnownDays(clash, known, always, stats);
      expect(stats.rejected.duplicate).toBe(1);
      const all = merged.flatMap((d) => d.items.map((i) => i.recipe.id));
      expect(new Set(all).size).toBe(all.length);
    });
  });

  it('changes nothing when no candidate has an estimate', () => {
    const candidates = [range(1, 10, () => 500), range(20, 10, () => 800), range(40, 10, () => 700)];
    const plain = buildMealPlan({ targetDailyCalories: target, days: 3, mealsPerDay: 3, candidates });
    const withGoals = buildMealPlan({
      targetDailyCalories: target, days: 3, mealsPerDay: 3, candidates, micronutrientGoals: goals,
    });
    expect(withGoals).toEqual(plain);
  });

  it('leaves every day at least as close to its targets, other days included', () => {
    // Deterministic pseudo-random candidates; one in three has an estimate.
    let seed = 7;
    const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    let id = 0;
    const slot = (kcal: number) => Array.from({ length: 60 }, () => {
      id += 1;
      const r: RecipeSummary = {
        ...recipe(id, Math.round(kcal * (0.6 + 0.8 * next()))),
        nutrition: {
          calories: 0, proteinG: 5 + 40 * next(), fatG: 5 + 30 * next(), carbohydrateG: 10 + 80 * next(),
          saturatedFatG: 2 + 10 * next(), sodiumMg: 100 + 900 * next(), fiberG: 1 + 10 * next(),
          sugarG: null, cholesterolMg: null, source: 'foodcom_grams',
        } as RecipeSummary['nutrition'],
      };
      return next() < 1 / 3 ? withMicros(r, next()) : r;
    });
    const candidates = [slot(500), slot(800), slot(700)];
    const nutritionTargets = {
      // Wide enough for most days to be on target, so swaps have room.
      proteinG: { min: 40, max: 150 }, fatG: { min: 20, max: 110 }, carbohydrateG: { min: 60, max: 300 },
      saturatedFatMaxG: 30, sodiumMaxMg: 2600, fiberMinG: 12,
    };
    const base = {
      targetDailyCalories: target, days: 7, mealsPerDay: 3, candidates, nutritionTargets,
      servingOptions: SERVING_OPTIONS,
    };
    const plain = buildMealPlan(base);
    const preferred = buildMealPlan({ ...base, micronutrientGoals: goals });
    const penalty = (day: (typeof plain)[number]) =>
      targetPenalty(day.items.map(itemAsEaten), target, nutritionTargets);
    preferred.forEach((day, i) => expect(penalty(day)).toBeLessThanOrEqual(penalty(plain[i]) + 1e-9));
    const known = (days: typeof plain) =>
      days.reduce((sum, day) => sum + knownMicronutrients(day.items.map(itemAsEaten)).known, 0);
    expect(known(preferred)).toBeGreaterThan(known(plain));
  });

  it('keeps a dish of a favourite cuisine in one', () => {
    const italian = { ...recipe(1, 500), cuisines: ['italian'] };
    const candidates = [
      [italian, withMicros(recipe(3, 500), 1)],
      [recipe(4, 800)],
      [recipe(5, 700)],
    ];
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates,
      cuisines: ['italian'], micronutrientGoals: goals,
    });
    expect(day.items[0].recipe.id).toBe(1);
  });

  it('never swaps the dish of one chosen cuisine for a dish of another', () => {
    const vietnamese = { ...recipe(1, 500), cuisines: ['vietnamese'] };
    const korean = withMicros({ ...recipe(3, 500), cuisines: ['korean'] }, 1);
    const candidates = [
      [vietnamese, korean],
      [{ ...recipe(4, 800), cuisines: ['korean'] }],
      [recipe(5, 700)],
    ];
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates,
      cuisines: ['vietnamese', 'korean'], micronutrientGoals: goals,
    });
    expect(day.items[0].recipe.id).toBe(1);
    // Control: a dish of the same cuisine with an estimate is still taken.
    const [same] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3,
      candidates: [[vietnamese, { ...korean, cuisines: ['vietnamese'] }], candidates[1], candidates[2]],
      cuisines: ['vietnamese', 'korean'], micronutrientGoals: goals,
    });
    expect(same.items[0].recipe.id).toBe(3);
  });
});

describe('micronutrient-rich candidates offered in step 7 only (ch.110)', () => {
  const target = 2000;
  const withMicros = (r: RecipeSummary, share: number): RecipeSummary => ({
    ...r,
    estimatedMicronutrients: {
      source: 'usda_fdc_estimate',
      perServing: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 100 * share])) as Record<
        EstimatedMicronutrient,
        number | null
      >,
    },
  });
  const goals = Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 100]));
  // The best-ranked breakfasts are far from 500 kcal, so the dish taken ranks lower
  // and a rich candidate at the end of the list is within the score floor.
  const usual = [[...range(1, 8, () => 250), ...range(9, 4, () => 500)], range(20, 12, () => 800), range(40, 12, () => 700)];
  const rich = [[{ ...withMicros(recipe(90, 500), 0.4), micronutrientRich: true }], [], []];

  it('splits the marked recipes from the usual ones', () => {
    const { usual: kept, rich: extra } = splitMicronutrientRich([...usual[0], ...rich[0]]);
    expect(kept.map((r) => r.id)).toEqual(usual[0].map((r) => r.id));
    expect(extra.map((r) => r.id)).toEqual([90]);
  });

  it('plans steps 1-6 from the usual candidates alone, and step 7 may take a rich one', () => {
    const plain = buildMealPlan({ targetDailyCalories: target, days: 2, mealsPerDay: 3, candidates: usual });
    const unchanged = buildMealPlan({
      targetDailyCalories: target, days: 2, mealsPerDay: 3, candidates: usual, micronutrientCandidates: rich,
    });
    expect(unchanged).toEqual(plain); // no goals: no step 7, the extra list is not used
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates: usual,
      micronutrientCandidates: rich, micronutrientGoals: goals,
    });
    expect(day.items.map((item) => item.recipe.id)).toContain(90);
    expect(day.withinTolerance).toBe(true);
  });

  it('never trades a target for a rich candidate', () => {
    const tooBig = [[{ ...withMicros(recipe(91, 1000), 1), micronutrientRich: true }], [], []];
    const [day] = buildMealPlan({
      targetDailyCalories: target, days: 1, mealsPerDay: 3, candidates: usual,
      micronutrientCandidates: tooBig, micronutrientGoals: goals,
    });
    expect(day.items.map((item) => item.recipe.id)).not.toContain(91);
  });
});

describe('step 7 keeps every target a day meets (ch.109)', () => {
  const targets = {
    proteinG: { min: 0, max: 1000 }, fatG: { min: 0, max: 1000 }, carbohydrateG: { min: 0, max: 1000 },
    saturatedFatMaxG: 1000, sodiumMaxMg: 2000, fiberMinG: 30,
  };
  const dish = (id: number, sodiumMg: number, fiberG: number | null): RecipeSummary => ({
    ...recipe(id, 500),
    nutrition: {
      calories: 500, proteinG: 20, fatG: 20, carbohydrateG: 50, saturatedFatG: 5, sodiumMg, fiberG,
      sugarG: null, cholesterolMg: null, source: 'foodcom_grams',
    } as RecipeSummary['nutrition'],
  });

  it('flags a swap that leaves fibre a hair below its minimum, which the penalty tolerance lets through', () => {
    const before = [dish(1, 500, 10), dish(2, 500, 10), dish(3, 500, 10)]; // fibre exactly 30
    const after = [dish(4, 500, 10 - 1e-10), dish(2, 500, 10), dish(3, 500, 10)];
    // Step 7 accepts a trial whose penalty is within 1e-9 of the day's; offTargets (shown by the API) is strict.
    expect(targetPenalty(after, 1500, targets)).toBeLessThanOrEqual(targetPenalty(before, 1500, targets) + 1e-9);
    expect(offTargets(sumNutrients(after)!, targets)).toEqual([{ nutrient: 'fiber', direction: 'below' }]);
    expect(missesNewTarget(before, after, targets)).toBe(true);
  });

  it('step 7 does not swap in a dish that puts a met target a hair out of range', () => {
    const goals = Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 100]));
    const rich: RecipeSummary = {
      ...dish(4, 500, 10 - 1e-10),
      estimatedMicronutrients: {
        source: 'usda_fdc_estimate',
        perServing: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((k) => [k, 50])) as Record<
          EstimatedMicronutrient, number | null>,
      },
    };
    const base = {
      targetDailyCalories: 1500, days: 1, mealsPerDay: 3, nutritionTargets: targets,
      candidates: [[dish(1, 500, 10), rich], [dish(2, 500, 10)], [dish(3, 500, 10)]],
    };
    const [plain] = buildMealPlan(base);
    const [day] = buildMealPlan({ ...base, micronutrientGoals: goals });
    expect(plain.items[0].recipe.id).toBe(1);
    expect(day.items[0].recipe.id).toBe(1);
    expect(offTargets(sumNutrients(day.items.map(itemAsEaten))!, targets)).toEqual([]);
  });

  it('allows a swap that keeps every met target, or only fixes missed ones', () => {
    const before = [dish(1, 1500, 10), dish(2, 500, 10), dish(3, 500, 10)];
    expect(missesNewTarget(before, [dish(4, 500, 12), dish(2, 500, 10), dish(3, 500, 10)], targets)).toBe(false);
    // Still over on sodium (missed before as well): not a new miss.
    expect(missesNewTarget(before, [dish(4, 1400, 10), dish(2, 500, 10), dish(3, 500, 10)], targets)).toBe(false);
    expect(missesNewTarget(before, before, undefined)).toBe(false);
  });

  it('counts fibre that becomes unknown as missed', () => {
    const before = [dish(1, 500, 10), dish(2, 500, 10), dish(3, 500, 10)];
    expect(missesNewTarget(before, [dish(4, 500, null), dish(2, 500, 10), dish(3, 500, 10)], targets)).toBe(true);
  });

  it('never leaves a day missing a target that the plan without step 7 meets', () => {
    const goals = Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 100]));
    const nutritionTargets = {
      proteinG: { min: 40, max: 150 }, fatG: { min: 20, max: 110 }, carbohydrateG: { min: 60, max: 300 },
      saturatedFatMaxG: 30, sodiumMaxMg: 2600, fiberMinG: 25,
    };
    const key = (o: { nutrient: string; direction: string }) => `${o.nutrient}:${o.direction}`;
    for (let seed0 = 1; seed0 <= 40; seed0 += 1) {
      let seed = seed0;
      const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
      let id = 0;
      const slot = (kcal: number) => Array.from({ length: 40 }, (): RecipeSummary => {
        id += 1;
        const r: RecipeSummary = {
          ...recipe(id, Math.round(kcal * (0.6 + 0.8 * next()))),
          nutrition: {
            calories: 0, proteinG: 5 + 40 * next(), fatG: 5 + 30 * next(), carbohydrateG: 10 + 80 * next(),
            saturatedFatG: 2 + 10 * next(), sodiumMg: 100 + 900 * next(), fiberG: 1 + 12 * next(),
            sugarG: null, cholesterolMg: null, source: 'foodcom_grams',
          } as RecipeSummary['nutrition'],
        };
        if (next() >= 1 / 3) return r;
        return {
          ...r,
          estimatedMicronutrients: {
            source: 'usda_fdc_estimate',
            perServing: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((k) => [k, 100 * next()])) as Record<
              EstimatedMicronutrient, number | null>,
          },
        };
      });
      const base = {
        targetDailyCalories: 2000, days: 7, mealsPerDay: 3, nutritionTargets, servingOptions: SERVING_OPTIONS,
        candidates: [slot(500), slot(800), slot(700)],
      };
      const plain = buildMealPlan(base);
      const preferred = buildMealPlan({ ...base, micronutrientGoals: goals });
      preferred.forEach((day, i) => {
        const missed = (d: typeof day) => {
          const n = sumNutrients(d.items.map(itemAsEaten))!;
          return new Set(offTargets(n, nutritionTargets).map(key));
        };
        const was = missed(plain[i]);
        const added = [...missed(day)].filter((k) => !was.has(k));
        expect({ seed: seed0, day: i, added }).toEqual({ seed: seed0, day: i, added: [] });
      });
    }
  });
});
