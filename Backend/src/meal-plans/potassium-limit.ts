/**
 * Chapter 129 (user request): a day of a meal plan against the most potassium
 * a doctor allowed the person. The app has no amount of its own: without the
 * doctor's number, plans only prefer less potassium (ch.128).
 *
 * The amounts are the USDA estimates of ch.101 and the USDA values of the side
 * foods. A dish without an estimate makes the total of its day unknown: such a
 * day is never called within the limit.
 */
import { EstimatedMicronutrient, RecipeSummary } from '../ml/ml.types';

/** within = every dish has a figure and the total fits; unknown = the known part fits, some dish has no figure. */
export const POTASSIUM_STATUSES = ['within', 'unknown', 'above'] as const;
export type PotassiumStatus = (typeof POTASSIUM_STATUSES)[number];

export interface DayPotassium {
  limitMg: number;
  /** The known part of the day, whole mg. */
  mg: number;
  dishesWithoutFigure: number;
  status: PotassiumStatus;
}

/** mg in one serving; null = no figure. */
export function potassiumOf(recipe: RecipeSummary): number | null {
  const value = recipe.estimatedMicronutrients?.perServing?.potassium;
  return typeof value === 'number' ? value : null;
}

/** `foods` = the dishes as eaten and the side foods. */
export function dayPotassium(foods: readonly RecipeSummary[], limitMg: number): DayPotassium {
  const amounts = foods.map(potassiumOf);
  const mg = Math.round(amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0));
  const dishesWithoutFigure = amounts.filter((value) => value === null).length;
  return {
    limitMg, mg, dishesWithoutFigure,
    status: mg > limitMg ? 'above' : dishesWithoutFigure > 0 ? 'unknown' : 'within',
  };
}

/**
 * The limits side foods are checked against, with the doctor's one. When the
 * dishes alone are above it already, it cannot be kept by leaving the side
 * foods out, which would only take calories away: each is still at most 200 mg
 * (condition-foods.ts) and the day is shown as above the limit.
 */
export function withPotassiumLimit(
  limits: Partial<Record<EstimatedMicronutrient, number>>,
  limitMg: number | null | undefined,
  dishes: readonly RecipeSummary[],
): Partial<Record<EstimatedMicronutrient, number>> {
  if (!limitMg || dayPotassium(dishes, limitMg).status === 'above') return limits;
  return { ...limits, potassium: limitMg };
}

/**
 * How much potassium per 1,000 kcal the dishes on the list may have, as a
 * share of what the limit allows on average: above 1, a richer dish needs a
 * poorer one next to it. Chosen on dev seed 20270142.
 */
export const POTASSIUM_DENSITY_STEPS = [1.5, 2] as const;

export const potassiumDensity = (limitMg: number, dailyCalories: number, step = 1): number =>
  Math.round((step * limitMg * 1000) / dailyCalories);

/** Which of two ways to eat a day comes first: smaller is better, the first difference decides. */
export type DayRank = readonly [caloriesOff: number, potassium: number, missesTarget: number, distance: number];

export function dayRank(day: { caloriesOff: boolean; potassium: DayPotassium; meetsTargets: boolean; penalty: number }): DayRank {
  const { mg, limitMg, status } = day.potassium;
  return [
    day.caloriesOff ? 1 : 0,
    // Above the limit, the size counts before everything else.
    status === 'above' ? 1 + mg / limitMg : POTASSIUM_STATUSES.indexOf(status),
    day.meetsTargets ? 0 : 1,
    day.penalty,
  ];
}

export const isPerfectDay = (rank: DayRank): boolean => rank[0] === 0 && rank[1] === 0 && rank[2] === 0;

export function ranksBefore(a: DayRank, b: DayRank): boolean {
  for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) > 1e-9) return a[i] < b[i];
  return false;
}
