import { EstimatedMicronutrient, RecipeSummary } from '../ml/ml.types';
import type { HealthCondition } from '../nutrition/health-conditions';
import type { MicronutrientGoals } from './meal-planner';

/** Nutrients a dish is preferred for, by condition (ch.122). */
const PREFERRED_NUTRIENTS: Partial<Record<HealthCondition, readonly EstimatedMicronutrient[]>> = {
  iron_deficiency: ['iron'],
  osteoporosis: ['calcium', 'vitaminD'],
};
/** Share of a daily need one dish is rewarded for at most, so no single dish chases the upper limit (design choice). */
const MAX_SHARE_PER_DISH = 0.5;
/** One point = 5 % of a daily need (or of the daily sugar advice): smaller differences are noise of the estimates. */
const POINTS_PER_WHOLE = 20;

/** True when a condition makes the planner prefer some dishes (preferPointsDishes). */
export function conditionsPreferDishes(conditions: readonly HealthCondition[]): boolean {
  return conditions.includes('type2_diabetes') || conditions.some((condition) => condition in PREFERRED_NUTRIENTS);
}

/**
 * Whole points of one serving for the person's conditions: more iron, calcium
 * and vitamin D (estimated, ch.101; an unknown amount gives nothing), less
 * sugar (published grams; unknown counts as the whole day's advice, so it is
 * never preferred).
 */
export function conditionPoints(
  recipe: RecipeSummary,
  conditions: readonly HealthCondition[],
  { goals, sugarMaxG }: { goals?: MicronutrientGoals; sugarMaxG: number },
): number {
  let share = 0;
  const nutrients = new Set(conditions.flatMap((condition) => PREFERRED_NUTRIENTS[condition] ?? []));
  for (const nutrient of nutrients) {
    const need = goals?.[nutrient];
    const amount = recipe.estimatedMicronutrients?.perServing?.[nutrient];
    if (need && typeof amount === 'number') share += Math.min(MAX_SHARE_PER_DISH, amount / need);
  }
  if (conditions.includes('type2_diabetes') && sugarMaxG > 0) {
    const sugar = recipe.nutrition?.sugarG;
    share -= typeof sugar === 'number' ? Math.min(1, sugar / sugarMaxG) : 1;
  }
  return Math.round(share * POINTS_PER_WHOLE);
}

/** Condition points always decide before the blood type list, which has no evidence behind it. */
export const CONDITION_POINT_WEIGHT = 1000;
