import { RecipeSummary } from '../ml/ml.types';
import { buildMealPlan, PlanInput, plainDayCheck } from './meal-planner';
import { buildWithoutLimitedFoods } from './plan-builder';

const recipe = (id: number, ingredients: string[], calories = 600): RecipeSummary => ({
  id, name: `Recipe ${id}`, minutes: 30, category: 'main_dish', calories, nutritionPdv: {}, dietary: {}, ingredients, tags: [], ratingsCount: 0,
  nutrition: {
    calories, proteinG: 30, fatG: 18, carbohydrateG: 80, saturatedFatG: 2, fiberG: 10, sugarG: 5, sodiumMg: 400, cholesterolMg: 0,
    source: 'foodcom_grams',
  },
} as unknown as RecipeSummary);
const input = (pool: RecipeSummary[]): PlanInput => ({
  targetDailyCalories: 1800, days: 1, mealsPerDay: 3, servingOptions: [1], candidates: [pool, pool, pool],
} as PlanInput);
const plan = (pool: RecipeSummary[], conditions: Parameters<typeof buildWithoutLimitedFoods>[1]) =>
  buildWithoutLimitedFoods(input(pool), conditions, buildMealPlan, () => plainDayCheck(undefined));
const ids = (days: ReturnType<typeof plan>) => days.flatMap((day) => day.items.map((item) => item.recipe.id)).sort();

describe('a plan without foods to limit (ch.127)', () => {
  const beef = [1, 2, 3].map((id) => recipe(id, ['ground beef']));
  const beans = [4, 5, 6].map((id) => recipe(id, ['black beans']));

  it('takes only dishes without them when those reach the targets', () => {
    expect(ids(plan([...beef, ...beans], ['gout']))).toEqual([4, 5, 6]);
  });

  it('keeps the day on target rather than free of them', () => {
    const light = [4, 5, 6].map((id) => recipe(id, ['black beans'], 400));
    const days = plan([...beef, ...light], ['gout']);
    expect(days[0].withinTolerance).toBe(true);
    expect(ids(days)).toEqual([1, 2, 3]);
  });

  it('still makes a plan when every dish has one, and changes nothing without such a condition', () => {
    expect(ids(plan(beef, ['gout']))).toEqual([1, 2, 3]);
    const pool = [...beef, ...beans];
    expect(plan(pool, ['osteoporosis'])).toEqual(buildMealPlan(input(pool)));
  });
});
