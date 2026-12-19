import { EstimatedMicronutrient, RecipeSummary } from '../ml/ml.types';
import type { HealthCondition } from '../nutrition/health-conditions';
import { conditionsLimitFoods, limitedFoods } from './condition-foods';
import type { MicronutrientGoals } from './meal-planner';

/** Nutrients a dish is preferred for, by condition (ch.122). */
const PREFERRED_NUTRIENTS: Partial<Record<HealthCondition, readonly EstimatedMicronutrient[]>> = {
  // Ch.128: vitamin C helps to absorb iron (NHLBI).
  iron_deficiency: ['iron', 'vitaminC'],
  // Ch.128: AHA/ACC 2025, not with kidney disease (preferredNutrients).
  hypertension: ['potassium'],
  osteoporosis: ['calcium', 'vitaminD'],
  // Ch.128: enough calcium from food (NIDDK; 1,000-1,200 mg, Siener 2021).
  calcium_oxalate_stones: ['calcium'],
};
/**
 * Ch.128: how much of a nutrient a day aims for with a condition. The planner
 * already looks for the DRI need of everyone, so only a higher aim makes a plan
 * differ. Like every vitamin and mineral this is a preference: targets and
 * upper limits come first, and the needs shown to the person stay the DRI.
 *   potassium  3,500 mg, AHA/ACC 2025 (3,500-5,000 mg); never with kidney disease.
 *   calcium    1,200 mg: BHOF 2022 (1,000-1,200 mg by sex and age), Siener 2021
 *              (1,000-1,200 mg after oxalate stones).
 *   vitamin D  20 ug = 800 units, BHOF 2022 (800-1,000 units from age 50).
 *   iron       no source here gives an amount from food: 1.5 times the DRI is our
 *              own choice (27 mg for women of 19-50, the upper limit is 45 mg).
 */
const AIMS: Partial<Record<HealthCondition, MicronutrientGoals>> = {
  hypertension: { potassium: 3500 },
  osteoporosis: { calcium: 1200, vitaminD: 20 },
  calcium_oxalate_stones: { calcium: 1200 },
};
const IRON_AIM = 1.5;

/** The daily amounts a plan aims for; `goals` are the DRI needs (never goals raised before). */
export function conditionGoals<T extends MicronutrientGoals | undefined>(goals: T, conditions: readonly HealthCondition[]): T {
  if (!goals) return goals;
  const raised: MicronutrientGoals = { ...goals };
  const preferred = preferredNutrients(conditions);
  for (const condition of conditions) {
    for (const [key, aim] of Object.entries(AIMS[condition] ?? {}) as Array<[EstimatedMicronutrient, number]>) {
      if (raised[key] && preferred.has(key)) raised[key] = Math.max(raised[key]!, aim);
    }
  }
  if (conditions.includes('iron_deficiency') && goals.iron) raised.iron = goals.iron * IRON_AIM;
  if (conditions.includes(LESS_POTASSIUM)) delete raised.potassium;
  return raised as T;
}
/** Share of a daily aim one dish is rewarded for at most, so no single dish chases the upper limit (design choice). */
const MAX_SHARE_PER_DISH = 0.5;
/** One point = 5 % of a daily need (or of the daily sugar advice): smaller differences are noise of the estimates. */
const POINTS_PER_WHOLE = 20;
/**
 * Ch.127: what a food to limit costs, in whole daily needs. More than the five
 * preferred nutrients (5 x 0.5) and the sugar and potassium (1 each) can give together, so when two conditions
 * disagree, e.g. iron for anaemia and red meat for gout, limiting always wins.
 */
const LIMITED_FOOD_SHARE = 5;
/** Conditions that prefer less sugar (EASL 2024: fatty liver; Decision 5481: diabetes; ch.128, AHA/ACC 2013 "limits sweets": the other three). */
const LESS_SUGAR: readonly HealthCondition[] = ['type2_diabetes', 'fatty_liver', 'hypertension', 'high_blood_lipids', 'cardiovascular'];

const LESS_POTASSIUM: HealthCondition = 'ckd_limit_potassium';

/** Never more potassium with kidney disease: how much is safe depends on blood tests. */
function preferredNutrients(conditions: readonly HealthCondition[]): Set<EstimatedMicronutrient> {
  const nutrients = new Set(conditions.flatMap((condition) => PREFERRED_NUTRIENTS[condition] ?? []));
  if (conditions.includes('chronic_kidney_disease')) nutrients.delete('potassium');
  return nutrients;
}

/** True when a condition makes the planner prefer some dishes (preferPointsDishes). */
export function conditionsPreferDishes(conditions: readonly HealthCondition[]): boolean {
  return conditionsLimitFoods(conditions)
    || conditions.some((condition) => condition in PREFERRED_NUTRIENTS || condition === LESS_POTASSIUM || LESS_SUGAR.includes(condition));
}

/**
 * Whole points of one serving for the person's conditions: more iron, calcium,
 * vitamin D and so on (PREFERRED_NUTRIENTS; estimated, ch.101; an unknown amount gives nothing), less
 * sugar (published grams; unknown counts as the whole day's advice, so it is
 * never preferred), less potassium when a doctor asked for it (counted the same
 * way), and none of the foods to limit (ch.127).
 */
export function conditionPoints(
  recipe: RecipeSummary,
  conditions: readonly HealthCondition[],
  { goals, sugarMaxG }: { goals?: MicronutrientGoals; sugarMaxG: number },
): number {
  let share = 0;
  const aims = conditionGoals(goals, conditions);
  for (const nutrient of preferredNutrients(conditions)) {
    const need = aims?.[nutrient];
    const amount = recipe.estimatedMicronutrients?.perServing?.[nutrient];
    if (need && typeof amount === 'number') share += Math.min(MAX_SHARE_PER_DISH, amount / need);
  }
  if (conditions.includes(LESS_POTASSIUM) && goals?.potassium) {
    const potassium = recipe.estimatedMicronutrients?.perServing?.potassium;
    share -= typeof potassium === 'number' ? Math.min(1, potassium / goals.potassium) : 1;
  }
  share -= LIMITED_FOOD_SHARE * limitedFoods(recipe.ingredients, conditions).length;
  if (conditions.some((condition) => LESS_SUGAR.includes(condition)) && sugarMaxG > 0) {
    const sugar = recipe.nutrition?.sugarG;
    share -= typeof sugar === 'number' ? Math.min(1, sugar / sugarMaxG) : 1;
  }
  return Math.round(share * POINTS_PER_WHOLE);
}

/** Condition points always decide before the blood type list, which has no evidence behind it. */
export const CONDITION_POINT_WEIGHT = 1000;
