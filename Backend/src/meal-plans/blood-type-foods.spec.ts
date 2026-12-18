import { RecipeSummary } from '../ml/ml.types';
import { BLOOD_TYPE_RULES, bloodTypeMatch, bloodTypePoints, bloodTypeRule } from './blood-type-foods';
import {
  buildMealPlan, itemAsEaten, plainDayCheck, PlanInput, preferPointsDishes, preferPointsReplacement, targetPenalty,
} from './meal-planner';

describe('blood type food list (ch.122)', () => {
  it('has a mark for each of the four types on every listed food', () => {
    for (const rule of BLOOD_TYPE_RULES) {
      if (rule.food !== null) expect(rule.marks).toMatch(/^[+/-]{4}$/);
    }
  });

  it.each([
    ['boneless skinless chicken breasts', 'Chicken or turkey'],
    ['2% low-fat milk', 'Milk'],
    ['fat-free milk', 'Skim milk'],
    ['soft flour tortillas', 'Tortillas'],
    ['sun-dried tomatoes packed in oil', 'Tomatoes'],
    ['green beans', 'Green beans'],
    ['dried kidney beans', 'Beans'],
    ['sweet potatoes', 'Sweet potatoes or yams'],
    ['low-fat cheddar cheese', 'Cheese'],
    ['tuna steaks', 'Dark meat fish'],
    ['salmon steaks', 'Dark meat fish'],
    ['canned tuna', 'Canned tuna'],
    ['skirt steak', 'Beef'],
    ['oil-cured black olive', 'Olives'],
    ['spinach linguine', 'Pasta'],
    ['ghee', 'Butter'],
    ['low-fat ricotta', 'Cheese'],
  ])('finds the food in "%s"', (name, food) => {
    expect(bloodTypeRule(name)?.food).toBe(food);
  });

  it.each([
    'olive oil', 'chicken broth', 'peanut butter', 'buttermilk', 'coconut milk', 'onion powder', 'green onions',
    'red pepper flakes', 'vanilla bean', 'cornstarch', 'tomato soup', 'fish sauce', 'butternut squash',
    'orange zest', 'rice vinegar', 'eggplantish', 'milk chocolate', 'all-purpose flour', 'water chestnuts',
    'vegetarian ground beef', 'vegetarian sausages', 'hot dog buns', 'steak sauce', 'spaghetti sauce', 'orange marmalade',
  ])('does not take "%s" for a listed food', (name) => {
    expect(bloodTypeRule(name)).toBeNull();
  });

  it('counts a food once, +1 recommended and -1 to avoid', () => {
    const dish = ['tofu', 'firm tofu', 'broccoli', 'potatoes', 'salt'];
    expect(bloodTypeMatch(dish, 'A')).toEqual({ recommended: ['Tofu', 'Broccoli'], avoid: ['Potatoes'] });
    expect(bloodTypePoints(dish, 'A')).toBe(1);
  });

  it('never recommends processed meat, although the list does for type O', () => {
    expect(bloodTypeMatch(['ham', 'hot dogs', 'smoked sausage'], 'O')).toEqual({ recommended: [], avoid: [] });
    expect(bloodTypeMatch(['ham'], 'A').avoid).toEqual(['Processed meat']);
  });
});

describe('blood type preference in a plan (step 8, ch.122)', () => {
  const recipe = (id: number, calories: number, ingredients: string[] = [], extra: Partial<RecipeSummary> = {}): RecipeSummary => ({
    id, name: `Recipe ${id}`, minutes: 30, category: 'main_dish', calories, nutritionPdv: {}, dietary: {},
    ingredients, tags: [], ratingsCount: 0,
    nutrition: {
      calories, proteinG: calories * 0.05, fatG: calories * 0.028, carbohydrateG: calories * 0.137, saturatedFatG: 2,
      fiberG: 10, sugarG: 3, sodiumMg: 400, cholesterolMg: 0, source: 'foodcom_grams',
    },
    ...extra,
  });
  const points = (r: RecipeSummary) => bloodTypePoints(r.ingredients, 'A');
  const input = (extra: RecipeSummary[], more: Partial<PlanInput> = {}): PlanInput => ({
    targetDailyCalories: 2000, days: 1, mealsPerDay: 3, servingOptions: [1],
    candidates: [
      [recipe(1, 500, ['potatoes']), ...extra],
      [recipe(2, 800, ['rice'])],
      [recipe(3, 700, ['rice'])],
    ],
    nutritionTargets: {
      proteinG: { min: 80, max: 140 }, fatG: { min: 44, max: 67 }, carbohydrateG: { min: 225, max: 325 },
      saturatedFatMaxG: 22, sodiumMaxMg: 2000, fiberMinG: 28,
    },
    ...more,
  });
  const run = (data: PlanInput) => {
    const before = buildMealPlan(data);
    return {
      before,
      after: preferPointsDishes(data, before, points, plainDayCheck(data.nutritionTargets)),
    };
  };

  it('takes a dish with more points when nothing gets worse', () => {
    const { before, after } = run(input([recipe(10, 505, ['tofu', 'broccoli'])]));
    expect(before[0].items[0].recipe.id).toBe(1);
    expect(after[0].items.map((item) => item.recipe.id)).toEqual([10, 2, 3]);
    expect(after[0].totalCalories).toBe(2005);
  });

  it('never trades a nutrition target for points', () => {
    const salty = recipe(10, 505, ['tofu', 'broccoli']);
    salty.nutrition!.sodiumMg = 1500;
    const data = input([salty]);
    const { before, after } = run(data);
    expect(after[0].items.map((item) => item.recipe.id)).toEqual([1, 2, 3]);
    const penalty = (day: typeof before[0]) => targetPenalty(day.items.map(itemAsEaten), 2000, data.nutritionTargets);
    expect(penalty(after[0])).toBeLessThanOrEqual(penalty(before[0]) + 1e-9);
  });

  it('keeps a favourite cuisine and a dish with estimated vitamins', () => {
    const micros = {
      source: 'usda_fdc_estimate' as const,
      perServing: {
        vitaminA: 1, vitaminC: 1, vitaminD: 1, vitaminE: 1, vitaminB6: 1, folate: 1, vitaminB12: 1,
        calcium: 1, iron: 1, magnesium: 1, zinc: 1, potassium: 1,
      },
    };
    const better = [recipe(10, 505, ['tofu', 'broccoli'])];
    const italian = input(better, { cuisines: ['italian'] });
    italian.candidates[0][0].cuisines = ['italian'];
    expect(run(italian).after[0].items[0].recipe.id).toBe(1);
    const known = input(better, { micronutrientGoals: { iron: 8 } });
    known.candidates[0][0].estimatedMicronutrients = micros;
    expect(run(known).after[0].items[0].recipe.id).toBe(1);
  });

  it('does not use a dish twice and respects the finished-day check', () => {
    const data = input([recipe(10, 505, ['tofu'])]);
    const before = buildMealPlan(data);
    const refuse = { meets: (day: typeof before[0]) => day === before[0], accept: () => undefined };
    expect(preferPointsDishes(data, before, points, refuse)[0].items[0].recipe.id).toBe(1);
    const blocked = { ...data, excludedRecipeIds: new Set([10]) };
    expect(run(blocked).after[0].items[0].recipe.id).toBe(1);
  });

  it('swaps to more points only within the cuisine group and the penalty', () => {
    const a = recipe(1, 500, ['potatoes'], { cuisines: ['thai'] });
    const b = recipe(2, 500, ['tofu']);
    const c = recipe(3, 500, ['tofu'], { cuisines: ['thai'] });
    const choose = (pool: RecipeSummary[]) => (pool[0] ? { recipe: pool[0] } : null);
    const pick = (penalty: (id: number) => number, groups: string[][] = [['thai']]) =>
      preferPointsReplacement([a, b, c], { recipe: a }, points, groups, choose, (x) => penalty(x.recipe.id)).recipe.id;
    expect(pick(() => 0)).toBe(3);
    expect(pick(() => 0, [])).toBe(2);
    expect(pick((id) => (id === 1 ? 0 : 0.1))).toBe(1);
  });
});
