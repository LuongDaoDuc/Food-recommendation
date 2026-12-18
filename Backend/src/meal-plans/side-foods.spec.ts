import type { RecipeSummary } from '../ml/ml.types';
import { micronutrientTargets } from '../nutrition/micronutrients';
import { DAILY_TOLERANCE, missesNewTarget, nutritionPenalty, scaleRecipe, sumNutrients, type NutritionTargets } from './meal-planner';
import { SIDE_FOODS } from './side-foods.data';
import {
  allowedSideFoods,
  chooseSideFoods,
  dishCalories,
  CH111_SIDE_FOOD_KEYS,
  CH112_SIDE_FOOD_KEYS,
  sideFoodAlternatives,
  sideFoodTable,
  storeSideFoods,
  MAX_DAYS_PER_SIDE_FOOD,
  replacementSideFood,
  sideDayCheck,
  reserveTargets,
  sideFoodRecipe,
  sideFoodUpperLimits,
  uncheckedSides,
} from './side-foods';

const TARGETS: NutritionTargets = {
  proteinG: { min: 80, max: 140 },
  fatG: { min: 50, max: 80 },
  carbohydrateG: { min: 220, max: 320 },
  saturatedFatMaxG: 22,
  sodiumMaxMg: 2000,
  fiberMinG: 28,
};

function dish(id: number, calories: number, micros: Record<string, number> | null = null): RecipeSummary {
  return {
    id, name: `dish ${id}`, minutes: 30, category: 'main_dish', calories, nutritionPdv: {},
    nutrition: {
      calories, proteinG: 30, fatG: 20, carbohydrateG: 80, saturatedFatG: 5, fiberG: 9, sugarG: 5,
      sodiumMg: 500, cholesterolMg: 0, source: 'foodcom_grams',
    },
    dietary: {}, ingredients: [], tags: [], ratingsCount: 0,
    estimatedMicronutrients: micros
      ? {
          source: 'usda_fdc_estimate',
          perServing: {
            vitaminA: 0, vitaminC: 0, vitaminD: 0, vitaminE: 0, vitaminB6: 0, folate: 0, vitaminB12: 0,
            calcium: 0, iron: 0, magnesium: 0, zinc: 0, potassium: 0, ...micros,
          },
        }
      : null,
  };
}

describe('side foods (ch.111)', () => {
  it('has USDA foods with a positive portion and calories', () => {
    expect(SIDE_FOODS.length).toBeGreaterThanOrEqual(40);
    for (const food of SIDE_FOODS) {
      expect(food.grams).toBeGreaterThan(0);
      expect(food.nutrition.calories).toBeGreaterThan(0);
    }
  });

  it('keeps 10 % of every target for the side foods', () => {
    const r = reserveTargets(TARGETS);
    expect(r.proteinG.min).toBeCloseTo(72);
    expect(r.fatG.max).toBeCloseTo(72);
    expect(r.sodiumMaxMg).toBeCloseTo(1800);
    expect(r.fiberMinG).toBeCloseTo(25.2);
    expect(dishCalories(2000)).toBe(1800);
  });

  // ch.122: the check used to judge the dishes alone against ±5 % of their share of the calories.
  it('checks the calories of the finished day, not of the dishes alone', () => {
    const items = [1, 2, 3].map((id, position) => (
      { position, slot: 'lunch' as const, targetCalories: 600, score: 0, servings: 1, recipe: dish(id, 566) }));
    const day = (withinTolerance: boolean) => ({
      dayIndex: 0, targetCalories: 1800, totalCalories: 1698, deviationPct: -5.7, withinTolerance,
      estimatedProteinG: null, nutrition: null, items,
    });
    const check = (dailyCalories: number) => sideDayCheck({ dailyCalories, targets: TARGETS, foods: SIDE_FOODS });
    expect(check(2000).meets(day(false))).toBe(true);
    expect(check(3000).meets(day(true))).toBe(false);
  });

  it('filters by dietary flags and excluded ingredients (singular or plural)', () => {
    const vegan = allowedSideFoods({ dietary: ['vegan'] });
    expect(vegan.some((f) => f.kind === 'dairy' || f.kind === 'egg' || f.kind === 'fish')).toBe(false);
    const noNuts = allowedSideFoods({ excludedIngredients: ['nuts'] });
    expect(noNuts.map((f) => f.key)).not.toEqual(expect.arrayContaining(['almonds']));
    expect(noNuts.some((f) => f.key === 'peanuts' || f.key === 'walnuts')).toBe(false);
    const noMilk = allowedSideFoods({ excludedIngredients: ['milk'] });
    expect(noMilk.some((f) => f.kind === 'dairy')).toBe(false);
    expect(noMilk.some((f) => f.key === 'soymilk')).toBe(false);
    const noEggs = allowedSideFoods({ excludedIngredients: ['eggs'] });
    expect(noEggs.some((f) => f.key === 'egg')).toBe(false);
    expect(allowedSideFoods({ dietary: ['nut_free'] }).some((f) => f.kind === 'nuts')).toBe(false);
  });

  it('fills the reserved calories and keeps the day within its targets', () => {
    const dishes = [dish(1, 600), dish(2, 600), dish(3, 600)];
    const choice = chooseSideFoods({ dishes, dailyCalories: 2000, targets: TARGETS, foods: SIDE_FOODS });
    expect(choice.sides.length).toBeGreaterThan(0);
    expect(choice.withinTolerance).toBe(true);
    expect(choice.penalty).toBe(0);
  });

  it('prefers foods that cover the missing nutrient', () => {
    const goals = { vitaminD: 15, calcium: 1000 };
    const dishes = [dish(1, 600, { calcium: 300 }), dish(2, 600, { calcium: 300 }), dish(3, 600, { calcium: 300 })];
    const choice = chooseSideFoods({ dishes, dailyCalories: 2000, targets: TARGETS, goals, foods: SIDE_FOODS });
    expect(choice.shortfallAfter!).toBeLessThan(choice.shortfallBefore!);
    const sideRecipes = choice.sides.map((s) => sideFoodRecipe(s.food, s.portions));
    const vitaminD = sideRecipes.reduce((t, r) => t + (r.estimatedMicronutrients!.perServing.vitaminD ?? 0), 0);
    expect(vitaminD).toBeGreaterThan(0);
  });

  it('never goes over an upper limit', () => {
    const limits = sideFoodUpperLimits(micronutrientTargets({ gender: 'female', age: 30 } as never));
    expect(limits.vitaminD).toBeGreaterThan(0);
    const dishes = [dish(1, 600, { vitaminD: (limits.vitaminD ?? 100) - 1 }), dish(2, 600), dish(3, 600)];
    const choice = chooseSideFoods({
      dishes, dailyCalories: 2000, targets: TARGETS, goals: { vitaminD: 15 }, upperLimits: limits, foods: SIDE_FOODS,
    });
    const vitaminD = choice.sides.reduce((t, s) => t + (s.food.micronutrients.vitaminD ?? 0) * s.portions, 0);
    expect(vitaminD).toBeLessThanOrEqual(1);
  });

  it('suggests a food on at most two days of a plan, unless nothing else is left', () => {
    const usage = new Map<string, number>();
    for (let day = 0; day < 7; day += 1) {
      const choice = chooseSideFoods({
        dishes: [dish(1, 600, {}), dish(2, 600, {}), dish(3, 600, {})], dailyCalories: 2000, targets: TARGETS,
        goals: { vitaminD: 15, calcium: 1000 }, foods: SIDE_FOODS, usage,
      });
      for (const s of choice.sides) usage.set(s.food.key, (usage.get(s.food.key) ?? 0) + 1);
    }
    expect(Math.max(...usage.values())).toBeLessThanOrEqual(MAX_DAYS_PER_SIDE_FOOD);
    const only = SIDE_FOODS.filter((f) => f.key === 'banana');
    const used = new Map([['banana', 2]]);
    const choice = chooseSideFoods({ dishes: [dish(1, 1800)], dailyCalories: 2000, targets: TARGETS, foods: only, usage: used });
    expect(choice.sides.map((s) => s.food.key)).toEqual(['banana']);
  });

  it('offers alternatives that give about as much of what the food adds (ch.111)', () => {
    const goals = { vitaminD: 15, calcium: 1000 };
    const dishes = [dish(1, 600, { calcium: 300 }), dish(2, 600, { calcium: 300 }), dish(3, 600, { calcium: 300 })];
    const milk = SIDE_FOODS.find((f) => f.key === 'milk_skim')!;
    const context = { dishes, dailyCalories: 2000, targets: TARGETS, goals, foods: SIDE_FOODS };
    const alternatives = sideFoodAlternatives(context, [{ food: milk, portions: 2 }], 0);
    expect(alternatives.length).toBeGreaterThan(0);
    expect(alternatives.length).toBeLessThanOrEqual(2);
    for (const alt of alternatives) {
      const food = SIDE_FOODS.find((f) => f.key === alt.key)!;
      // Vitamin D and calcium are both covered by the alternative too.
      expect((food.micronutrients.vitaminD ?? 0) * alt.portions).toBeGreaterThan(0);
      expect((food.micronutrients.calcium ?? 0) * alt.portions).toBeGreaterThan(0);
      expect(alt.key).not.toBe('milk_skim');
    }
    // An apple gives no vitamin D, so it never replaces fortified milk.
    expect(alternatives.map((a) => a.key)).not.toContain('apple');
    const stored = storeSideFoods([{ food: milk, portions: 2 }], context);
    expect(stored[0].alternatives).toEqual(alternatives);
    expect(storeSideFoods([{ food: milk, portions: 2 }])[0].alternatives).toBeUndefined();
  });

  it('returns no side food when every food is filtered out', () => {
    const choice = chooseSideFoods({ dishes: [dish(1, 1800)], dailyCalories: 2000, targets: TARGETS, foods: [] });
    expect(choice.sides).toEqual([]);
  });
});

describe('side foods (ch.112)', () => {
  it('adds vitamin D foods; PLAN_SIDE_FOOD_TABLE=ch111 keeps the 47 foods of ch.111', () => {
    const old = sideFoodTable('ch111');
    expect(old.map((f) => f.key).sort()).toEqual([...CH111_SIDE_FOOD_KEYS].sort());
    expect(old).toHaveLength(47);
    const added = sideFoodTable('ch112').filter((f) => !CH111_SIDE_FOOD_KEYS.includes(f.key));
    expect(added.map((f) => f.key).sort()).toEqual(
      ['almond_milk', 'mackerel_canned', 'smoked_salmon', 'tilapia', 'trout', 'tuna_canned', 'yogurt_d'],
    );
    // the rule of build_side_foods.py: at least 10 % of the adult RDA (15 ug) per portion
    for (const food of added) expect(food.micronutrients.vitaminD!).toBeGreaterThanOrEqual(1.5);
    expect(allowedSideFoods({ excludedIngredients: ['milk'] }).some((f) => f.key === 'almond_milk')).toBe(false);
    expect(allowedSideFoods({ excludedIngredients: ['fish'] }).some((f) => f.kind === 'fish')).toBe(false);
    expect(allowedSideFoods({ dietary: ['vegetarian'] }).some((f) => f.kind === 'fish')).toBe(false);
  });

  it('may raise the other side food to keep the day within its calories, every rule unchanged', () => {
    const targets: NutritionTargets = { ...TARGETS, fatG: { min: 50, max: 110 } };
    const salmon = SIDE_FOODS.find((f) => f.key === 'salmon')!;
    const almonds = SIDE_FOODS.find((f) => f.key === 'almonds')!;
    const mushrooms = SIDE_FOODS.find((f) => f.key === 'uv_mushrooms')!;
    const dishes = [dish(1, 566), dish(2, 567), dish(3, 567)];
    const sides = [{ food: salmon, portions: 1.5 }, { food: almonds, portions: 1 }];
    const dailyCalories = 1700 + salmon.nutrition.calories * 1.5 + almonds.nutrition.calories;
    const context = {
      dishes, dailyCalories, targets, goals: { vitaminD: 15 }, foods: [salmon, almonds, mushrooms],
    };
    // ch.111: mushrooms give the vitamin D but about 150 kcal less: the day leaves ±5 %.
    expect(sideFoodAlternatives({ ...context, adjustOther: false }, sides, 0)).toEqual([]);
    const alternatives = sideFoodAlternatives(context, sides, 0);
    expect(alternatives).toHaveLength(1);
    const [alt] = alternatives;
    expect(alt.key).toBe('uv_mushrooms');
    expect(alt.adjust?.key).toBe('almonds');
    expect(alt.adjust!.portions).toBeGreaterThan(1);
    const eaten = [
      ...dishes,
      sideFoodRecipe(mushrooms, alt.portions),
      sideFoodRecipe(almonds, alt.adjust!.portions),
    ];
    const total = eaten.reduce((t, r) => t + r.nutrition!.calories, 0);
    expect(Math.abs(total - dailyCalories) / dailyCalories).toBeLessThanOrEqual(DAILY_TOLERANCE);
    expect(nutritionPenalty(sumNutrients(eaten)!, targets)).toBe(0);
  });

  it('lists alternatives needing no change first, and never lowers the other food', () => {
    const goals = { vitaminD: 15, calcium: 1000, vitaminE: 15 };
    const dishes = [dish(1, 550, { calcium: 300 }), dish(2, 550, { calcium: 300 }), dish(3, 550, { calcium: 300 })];
    const milk = SIDE_FOODS.find((f) => f.key === 'milk_skim')!;
    const almonds = SIDE_FOODS.find((f) => f.key === 'almonds')!;
    const sides = [{ food: milk, portions: 2 }, { food: almonds, portions: 1 }];
    const context = { dishes, dailyCalories: 2000, targets: TARGETS, goals, foods: SIDE_FOODS };
    for (const index of [0, 1]) {
      const alternatives = sideFoodAlternatives(context, sides, index);
      const firstAdjusted = alternatives.findIndex((a) => a.adjust);
      if (firstAdjusted >= 0) expect(alternatives.slice(firstAdjusted).every((a) => a.adjust)).toBe(true);
      for (const a of alternatives) if (a.adjust) expect(a.adjust.portions).toBeGreaterThan(sides[1 - index].portions);
    }
  });
});

describe('side foods (ch.113)', () => {
  it('has 95 foods, PLAN_SIDE_FOOD_TABLE=ch112 keeps the 54 of ch.112, no swordfish', () => {
    expect(sideFoodTable()).toHaveLength(95);
    const old = sideFoodTable('ch112');
    expect(old).toHaveLength(54);
    expect(old.map((f) => f.key).sort()).toEqual([...CH112_SIDE_FOOD_KEYS].sort());
    expect(new Set(sideFoodTable().map((f) => f.key)).size).toBe(95);
    // swordfish was left out by the user (mercury)
    expect(sideFoodTable().some((f) => /swordfish/i.test(`${f.name} ${f.description}`))).toBe(false);
  });

  it('flags of the added foods agree with what they are', () => {
    for (const food of sideFoodTable()) {
      const text = `${food.description} ${food.words.join(' ')}`.toLowerCase();
      if (/\b(fish|salmon|mollusk|shellfish)\b/.test(text)) {
        expect([food.key, food.dietary.vegetarian]).toEqual([food.key, false]);
      }
      if (/^milk\b|\bdairy\b/.test(text)) expect([food.key, food.dietary.dairy_free]).toEqual([food.key, false]);
      if (/\bsoy|tofu/.test(text)) expect(food.words.some((w) => w.includes('soy'))).toBe(true);
    }
    expect(allowedSideFoods({ excludedIngredients: ['salmon'] }).some((f) => /salmon/i.test(f.description))).toBe(false);
    expect(allowedSideFoods({ excludedIngredients: ['shellfish'] }).some((f) => /conch/i.test(f.description))).toBe(false);
    expect(allowedSideFoods({ excludedIngredients: ['spinach'] }).some((f) => /spinach/i.test(f.description))).toBe(false);
    expect(allowedSideFoods({ dietary: ['vegan'] }).some((f) => /milk, /i.test(f.description) && !/soy|almond/i.test(f.description))).toBe(false);
  });
});

describe('side foods without published fibre (ch.113c)', () => {
  const base = SIDE_FOODS.find((f) => f.key === 'spinach_cooked')!;
  // Same calories; the one without fibre gives more of what is missing.
  const noFiber = { ...base, key: 'no_fiber', name: 'no fibre', nutrition: { ...base.nutrition, fiberG: null },
    micronutrients: { ...base.micronutrients, calcium: 400 } };
  const withFiber = { ...base, key: 'with_fiber', name: 'with fibre', micronutrients: { ...base.micronutrients, calcium: 0 } };
  const goals = { calcium: 1000 };
  const dishes = [dish(1, 640), dish(2, 640), dish(3, 640)];
  const daily = 2000;

  it('uses a food without fibre only when nothing else fits, as for dishes', () => {
    const choice = chooseSideFoods({ dishes, dailyCalories: daily, targets: TARGETS, goals, foods: [noFiber, withFiber] });
    expect(choice.withinTolerance).toBe(true);
    expect(choice.sides.map((s) => s.food.key)).toEqual(['with_fiber']);
    expect(uncheckedSides(sumNutrients(dishes), choice.sides, TARGETS)).toBe(0);
    // Only it left: still used.
    const only = chooseSideFoods({ dishes, dailyCalories: daily, targets: TARGETS, goals, foods: [noFiber] });
    expect(only.sides.map((s) => s.food.key)).toEqual(['no_fiber']);
  });

  it('does not count it when fibre is not a target', () => {
    const { fiberMinG: _, ...noFiberTarget } = TARGETS;
    const choice = chooseSideFoods({ dishes, dailyCalories: daily, targets: noFiberTarget, goals, foods: [noFiber, withFiber] });
    expect(choice.sides.some((s) => s.food.key === 'no_fiber')).toBe(true);
  });

  it('never offers an alternative that leaves the day\'s fibre unknown', () => {
    const choice = chooseSideFoods({ dishes, dailyCalories: daily, targets: TARGETS, goals, foods: [noFiber, withFiber] });
    const alternatives = sideFoodAlternatives(
      { dishes, dailyCalories: daily, targets: TARGETS, goals, foods: [noFiber, withFiber] }, choice.sides, 0);
    expect(alternatives.some((a) => a.key === 'no_fiber')).toBe(false);
  });

  it('the 95-food table has one food without fibre (amaranth leaves)', () => {
    expect(sideFoodTable().filter((f) => f.nutrition.fiberG === null).map((f) => f.key)).toEqual(['amaranth_leaves_cooked']);
  });
});

describe('side food swap chosen by the person (ch.114)', () => {
  const goals = { vitaminD: 15, calcium: 1000, vitaminC: 75 };
  const dishes = [dish(1, 600, { calcium: 300 }), dish(2, 600, { calcium: 300 }), dish(3, 600, { calcium: 300 })];
  const context = {
    dishes, dailyCalories: 2000, targets: TARGETS, goals, foods: SIDE_FOODS,
    upperLimits: sideFoodUpperLimits(micronutrientTargets({ gender: 'female', age: 30 } as never)),
  };
  const chosen = chooseSideFoods(context).sides;
  const asEaten = (sides: typeof chosen) => [...dishes, ...sides.map((s) => sideFoodRecipe(s.food, s.portions))];
  const kcal = (sides: typeof chosen) => asEaten(sides).reduce((t, r) => t + (r.nutrition?.calories ?? 0), 0);

  it('swaps for another food that keeps the day on its targets, the other side food unchanged', () => {
    expect(chosen.length).toBeGreaterThan(0);
    const swapped = replacementSideFood({ context, sides: chosen, index: 0, exclude: new Set() })!;
    expect(swapped).not.toBeNull();
    expect(chosen.map((s) => s.food.key)).not.toContain(swapped.food.key);
    const after = chosen.map((s, k) => (k === 0 ? swapped : s));
    expect(Math.abs(kcal(after) - 2000) / 2000).toBeLessThanOrEqual(DAILY_TOLERANCE);
    expect(missesNewTarget(asEaten(chosen), asEaten(after), TARGETS)).toBe(false);
    for (const [key, limit] of Object.entries(context.upperLimits)) {
      const total = after.reduce((t, s) => t + (s.food.micronutrients[key as 'vitaminD'] ?? 0) * s.portions, 900);
      if (key === 'calcium') expect(total).toBeLessThanOrEqual(limit!);
    }
  });

  it('does not bring back foods swapped away while another one passes', () => {
    const seen = new Set(chosen.map((s) => s.food.key));
    let sides = chosen;
    for (let i = 0; i < 5; i += 1) {
      const next = replacementSideFood({ context, sides, index: 0, exclude: seen })!;
      expect(seen.has(next.food.key)).toBe(false);
      seen.add(next.food.key);
      sides = sides.map((s, k) => (k === 0 ? next : s));
    }
  });

  it('prefers the food leaving the smallest vitamin and mineral shortfall', () => {
    const milk = SIDE_FOODS.find((f) => f.key === 'milk_skim')!;
    const apple = SIDE_FOODS.find((f) => f.key === 'apple')!;
    // Without a fibre target: skim milk has no fibre and would make the day miss it.
    const { fiberMinG: _fiber, ...noFiber } = TARGETS;
    const swapped = replacementSideFood({
      context: { ...context, targets: noFiber, foods: [milk, apple], upperLimits: {} },
      sides: [{ food: SIDE_FOODS.find((f) => f.key === 'banana')!, portions: 1 }],
      index: 0, exclude: new Set(),
    });
    expect(swapped?.food.key).toBe('milk_skim');
  });

  it('returns null when no food keeps the day within its calories', () => {
    const banana = SIDE_FOODS.find((f) => f.key === 'banana')!;
    // 2,000 + half a banana is on target; every other food, even half a portion, takes the day over 2,100 kcal.
    const heavy = SIDE_FOODS.filter((f) => f.nutrition.calories * 0.5 > 105);
    expect(heavy.length).toBeGreaterThan(0);
    const full = { ...context, dishes: [dish(1, 2000, {})], foods: [banana, ...heavy] };
    expect(replacementSideFood({ context: full, sides: [{ food: banana, portions: 0.5 }], index: 0, exclude: new Set() }))
      .toBeNull();
    // A day already off its calories (servings changed) may get a food that is no further off.
    const off = { ...context, dishes: [dish(1, 2080, {})], foods: SIDE_FOODS };
    const lighter = replacementSideFood({ context: off, sides: [{ food: banana, portions: 0.5 }], index: 0, exclude: new Set() })!;
    expect(lighter.food.nutrition.calories * lighter.portions).toBeLessThanOrEqual(banana.nutrition.calories * 0.5);
  });

  it('uses a food on two days already only when nothing else passes', () => {
    const milk = SIDE_FOODS.find((f) => f.key === 'milk_skim')!;
    const apple = SIDE_FOODS.find((f) => f.key === 'apple')!;
    const sides = [{ food: SIDE_FOODS.find((f) => f.key === 'banana')!, portions: 1 }];
    const { fiberMinG: _fiber, ...noFiber } = TARGETS;
    const ctx = { ...context, targets: noFiber, foods: [milk, apple], upperLimits: {} };
    const usage = new Map([['milk_skim', MAX_DAYS_PER_SIDE_FOOD]]);
    expect(replacementSideFood({ context: ctx, sides, index: 0, exclude: new Set(), usage })?.food.key).toBe('apple');
    expect(replacementSideFood({ context: ctx, sides, index: 0, exclude: new Set(['apple']), usage })?.food.key)
      .toBe('milk_skim');
  });
});

describe('stored dishes with other servings (ch.114 live check)', () => {
  // As meal-plans.service rebuilds a stored item: calories per serving, grams only for fibre and sugar.
  const stored = (id: number, caloriesPerServing: number) => ({
    ...dish(id, caloriesPerServing, {}),
    nutrition: { fiberG: 3, sugarG: 2 },
  }) as unknown as RecipeSummary;

  it('scales such a dish to a number, never NaN', () => {
    const scaled = scaleRecipe(stored(1, 400), 1.5);
    expect(scaled.calories).toBe(600);
    expect(Number.isNaN(scaled.nutrition?.calories)).toBe(false);
    expect(scaled.nutrition?.calories ?? scaled.calories).toBe(600);
  });

  it('keeps the calorie rule when a dish of the day is not one serving', () => {
    // 3 × 400 kcal × 1.5 servings = 1,800 kcal; a 2,000 kcal day leaves 100-300 kcal for the side food.
    const dishes = [1, 2, 3].map((id) => scaleRecipe(stored(id, 400), 1.5));
    const banana = SIDE_FOODS.find((f) => f.key === 'banana')!;
    const context = { dishes, dailyCalories: 2000, targets: TARGETS, foods: SIDE_FOODS };
    const swapped = replacementSideFood({ context, sides: [{ food: banana, portions: 1.5 }], index: 0, exclude: new Set() })!;
    const total = 1800 + swapped.food.nutrition.calories * swapped.portions;
    expect(Math.abs(total - 2000) / 2000).toBeLessThanOrEqual(DAILY_TOLERANCE);
    const choice = chooseSideFoods(context);
    expect(choice.withinTolerance).toBe(true);
  });
});
