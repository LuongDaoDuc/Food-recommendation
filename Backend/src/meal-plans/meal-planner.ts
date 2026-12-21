/**
 * Meal-plan construction (pure functions, no I/O).
 *
 * 1. The daily calorie target is split across meal slots with fixed shares
 *    (e.g. 3 meals: breakfast 25 %, lunch 40 %, dinner 35 %).
 * 2. For every slot the ML service returns candidates ranked for that slot's
 *    calorie target and meal categories.
 * 3. Greedy selection: each slot takes the unused candidate with the best
 *        score = 0.6 * calorieFit + 0.4 * relevance (+ 0.15 if similar to a
 *                liked recipe)
 *        calorieFit = 1 / (1 + |kcal - slotTarget| / slotTarget)
 *        relevance  = 1 - rank / candidateCount   (ML ranking order)
 *    A recipe is used at most once per plan, and so is a normalized recipe
 *    name (recipeNameKey; ch.51: the catalogue has many same-name recipes).
 * 4. Daily balancing (local search). Without nutrition targets: while the day
 *    total deviates more than DAILY_TOLERANCE (5 %; 10 % before ch.85) from the calorie target, apply the single
 *    swap that most reduces the deviation. With nutrition targets (macro
 *    ranges from the health profile): repeatedly apply the single swap that
 *    most reduces
 *        dayPenalty = calorieTerm + macroTerm + limitTerm
 *        calorieTerm = max(0, |total - target| / target - DAILY_TOLERANCE)
 *        macroTerm   = sum over protein, fat, carbohydrate of the distance
 *                      outside [min, max], divided by the range midpoint;
 *                      for protein the upper bound is proteinUpperLimitG
 *                      (35 % of energy; obese users losing weight: at most
 *                      2 g/kg adjusted weight, ch.88) instead of the recommended maximum
 *        limitTerm   = excess over the saturated-fat and sodium limits,
 *                      divided by the limit
 *    A dish without all five nutrients cannot be checked against the targets.
 *    Each one adds UNCHECKED_DISH_PENALTY in place of the last two terms, so
 *    missing data never looks better than a dish that misses a target (ch.78).
 *    A swap may not drop the slot score by more than 0.25.
 * 5. Portions (chapter 52, when servingOptions are given, e.g. 0.5/1/1.5/2):
 *    Food.com nutrition is per serving (checked in chapter 52), so an item
 *    may be eaten as a multiple of one serving. Local search over single-item
 *    portion changes minimising
 *        dayPenalty (or calorieTerm without targets)
 *        + closenessWeight * |total - target| / target
 *        + servingCost * sum |servings - 1| / 0.5
 *    and (strictTargets) never accepting a change that raises the first term.
 *    A portion may not move the item further than 50 % of the slot target
 *    from it unless it already was (no triple-size breakfast to fix a day).
 *
 * 6. Favourite cuisines (chapter 83, when cuisines are given). Step 3 gives
 *    each meal to the cuisine with the fewest dishes so far that still has a
 *    usable dish for it (one portion of which is within 50 % of the slot
 *    target). Steps 4 and 5 are tried while 0, 1, 2, ... dishes of the day may
 *    leave their cuisine; the first try that meets the day's targets is kept,
 *    otherwise the one closest to them. Each step is tried twice: the second
 *    time, swaps to another usable dish of the same cuisine may drop the score
 *    by more than 0.25. If no try meets the targets, the day as it would be
 *    planned without cuisines is tried as well. At the end, a dish outside the
 *    cuisines is replaced by one of them whenever the day stays as close to
 *    its targets as it was. So targets win over cuisines, within
 *    the limits of this local search. Without cuisines nothing changes.
 *
 * 7. Vitamins and minerals, a secondary preference (chapter 102, user choice;
 *    when micronutrientGoals are given). Only recipes with a trusted USDA
 *    estimate (ch.101, about 18 % of the catalogue) have numbers, so these are
 *    never targets. Once every day is planned (steps 3-6), so that no other
 *    day gets different candidates, the single swap (recipe and portion) that
 *    most lowers
 *        micronutrientShortfall = mean over the 12 nutrients of
 *                                 max(0, 1 - estimated day amount / RDA or AI)
 *    is applied while it lowers it by at least MIN_MICRONUTRIENT_GAIN, and
 *    only when the day's target penalty does not rise, no nutrient target the
 *    day meets is missed after the swap by the strict bounds the API shows
 *    (ch.109: the penalty's 1e-9 slack let fibre slip just below), a day shown within
 *    Ãƒâ€šÃ‚Â±5 % stays so (shown totals are rounded to whole kcal), the slot score drops by
 *    at most 0.25 from the dish chosen before this step, and a dish of a
 *    favourite cuisine stays in one. Dishes without numbers add nothing to the
 *    day amount and are never penalised for it (no UNCHECKED_DISH_PENALTY), so
 *    the amount is a lower bound and a plan is never said to meet the needs.
 *
 * Grams are estimated from Food.com %DV with the US FDA pre-2016 Daily
 * Values (fat 65 g, carbohydrate 300 g, protein 50 g, saturated fat 20 g,
 * sodium 2400 mg). Fitting kcal against the fat/carbohydrate/protein %DV of
 * the recipe data reproduces this reference best (median absolute error
 * 2.7 %, Report/report_assets/pdv_reference_check.json).
 */
import { dayPotassium, potassiumOf } from './potassium-limit';
import {
  ESTIMATED_MICRONUTRIENTS,
  EstimatedMicronutrient,
  MacroShares,
  RECIPE_CATEGORIES,
  RecipeCategory,
  RecipeSummary,
} from '../ml/ml.types';
import { recipeNameKey } from '../common/recipe-name';
import { FREE_SUGARS_MAX_ENERGY_SHARE, fiberSugarLimits } from '../nutrition/nutrition.calculator';
import type { MicronutrientTargets } from '../nutrition/micronutrients';

export { recipeNameKey };

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface SlotSpec {
  position: number;
  slot: MealSlot;
  share: number;
}

const LAYOUTS: Record<number, Array<[MealSlot, number]>> = {
  3: [
    ['breakfast', 0.25],
    ['lunch', 0.4],
    ['dinner', 0.35],
  ],
  4: [
    ['breakfast', 0.25],
    ['lunch', 0.35],
    ['snack', 0.1],
    ['dinner', 0.3],
  ],
  5: [
    ['breakfast', 0.25],
    ['snack', 0.1],
    ['lunch', 0.3],
    ['snack', 0.1],
    ['dinner', 0.25],
  ],
  6: [
    ['breakfast', 0.2],
    ['snack', 0.1],
    ['lunch', 0.3],
    ['snack', 0.1],
    ['dinner', 0.25],
    ['snack', 0.05],
  ],
};

/** Meal categories (from recipe tags) considered for each slot. */
export const SLOT_CATEGORIES: Record<MealSlot, RecipeCategory[]> = {
  breakfast: ['breakfast'],
  lunch: ['main_dish', 'soup', 'salad'],
  dinner: ['main_dish', 'soup', 'salad'],
  snack: ['appetizer', 'side_dish', 'salad', 'dessert'],
};

/**
 * Categories allowed when a slot is retried without its own categories:
 * everything except components (sauces, dressings, crusts, ...) and drinks.
 */
export const RELAXED_CATEGORIES: RecipeCategory[] = RECIPE_CATEGORIES.filter(
  (category) => category !== 'condiment' && category !== 'beverage',
);

/**
 * A day is on target when its calories are within this share of the target; also
 * where the calorie penalty starts and where balanceDay stops. 0.1 until chapter 85,
 * 0.05 since (user choice). Frontend DAILY_CALORIE_TOLERANCE (forms.tsx) must match.
 */
export const DAILY_TOLERANCE = 0.05;
const CALORIE_WEIGHT = 0.6;
const RELEVANCE_WEIGHT = 0.4;
const PREFERRED_BONUS = 0.15;
const MAX_SCORE_DROP_FOR_BALANCE = 0.25;
const MAX_BALANCE_STEPS = 6;
const MAX_NUTRITION_BALANCE_STEPS = 12;

/** Portions a plan item may have (multiples of one Food.com serving). */
export const SERVING_OPTIONS: readonly number[] = [0.5, 1, 1.5, 2];
export interface ServingTuning {
  /** Weight of |day total - target| / target in the portion objective. */
  closenessWeight: number;
  /** Cost per half serving away from 1. */
  servingCost: number;
  /** Reject portion changes that raise the target penalty (closeness only breaks ties). */
  strictTargets?: boolean;
}
/**
 * Chosen on held-out set 1 (seed 20261125, used as dev) in chapter 52:
 * serving_tuning_ch52.json (no filter: every setting within 0 days) and
 * serving_tuning_vegan{,2}_ch52.json (vegan: 270-273 of 448 days for all
 * settings; this one is 1 day below the best and never raises the target penalty).
 */
export const DEFAULT_SERVING_TUNING: ServingTuning = {
  closenessWeight: 0.25,
  servingCost: 0.01,
  strictTargets: true,
};
const MAX_SERVING_STEPS = 10;
const SLOT_SPREAD = 0.5;

export function isServingOption(value: unknown): value is number {
  return typeof value === 'number' && SERVING_OPTIONS.includes(value);
}

/**
 * Portions a user may set, and that the other dishes of the day may take when
 * they are adjusted to keep the day on target (ch.94, quarter steps: user
 * choice). New plans still use SERVING_OPTIONS. Frontend SERVING_OPTIONS
 * (api/endpoints.ts) must match.
 */
export const ADJUSTABLE_SERVING_OPTIONS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function isAdjustableServing(value: unknown): value is number {
  return typeof value === 'number' && ADJUSTABLE_SERVING_OPTIONS.includes(value);
}

/** Weights of the rebalancing objective (ch.94). */
export const REBALANCE_TUNING = {
  /** Same weight as DEFAULT_SERVING_TUNING: closeness to the target inside the Ãƒâ€šÃ‚Â±5 % band. */
  closenessWeight: 0.25,
  /** Per quarter serving moved away from what the dish had: change no more than needed. */
  changeCost: 0.005,
};

/** One dish of a day for rebalanceServings: per serving, as stored. */
export interface RebalanceItem {
  recipe: RecipeSummary;
  servings: number;
}

/**
 * After the user sets the portions of one dish (`fixedIndex`), choose the
 * portions of the other dishes of the day so the day comes back to its
 * targets (ch.94). Every combination of ADJUSTABLE_SERVING_OPTIONS is tried
 * (at most 8^5 = 32,768 for six meals). The objective is the planner's target
 * penalty (calories outside Ãƒâ€šÃ‚Â±DAILY_TOLERANCE, macro ranges, limits; calories
 * only without targets), plus closeness to the calorie target, plus a small
 * cost per quarter serving changed. Dishes without calories keep their portions.
 * Returns the servings of every dish, the fixed one unchanged.
 */
export function rebalanceServings(
  items: RebalanceItem[],
  fixedIndex: number,
  target: number,
  targets: NutritionTargets | undefined,
  options: readonly number[] = ADJUSTABLE_SERVING_OPTIONS,
  tuning = REBALANCE_TUNING,
): number[] {
  const current = items.map((item) => item.servings);
  const free = items
    .map((item, index) => index)
    .filter((index) => index !== fixedIndex && typeof items[index].recipe.calories === 'number');
  if (free.length === 0 || target <= 0) return current;

  const objective = (servings: number[]): number => {
    const eaten = items.map((item, index) => scaleRecipe(item.recipe, servings[index]));
    const total = eaten.reduce((sum, r) => sum + (r.calories ?? 0), 0);
    const moved = servings.reduce((sum, s, index) => sum + Math.abs(s - current[index]) / 0.25, 0);
    return (
      targetPenalty(eaten, target, targets) +
      tuning.closenessWeight * (Math.abs(total - target) / target) +
      tuning.changeCost * moved
    );
  };

  let best = current;
  let bestValue = objective(current);
  const trial = current.slice();
  const search = (depth: number) => {
    if (depth === free.length) {
      const value = objective(trial);
      if (value < bestValue - 1e-9) {
        bestValue = value;
        best = trial.slice();
      }
      return;
    }
    for (const s of options) {
      trial[free[depth]] = s;
      search(depth + 1);
    }
    trial[free[depth]] = current[free[depth]];
  };
  search(0);
  return best;
}

/** The recipe as eaten in `servings` portions (calories, grams and %DV scaled). */
export function scaleRecipe(recipe: RecipeSummary, servings: number): RecipeSummary {
  if (servings === 1) return recipe;
  const mul = (x: number | null | undefined) => (typeof x === 'number' ? x * servings : x);
  const pdv: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(recipe.nutritionPdv ?? {})) pdv[key] = mul(value) ?? null;
  const g = recipe.nutrition;
  return {
    ...recipe,
    calories: mul(recipe.calories) ?? null,
    nutritionPdv: pdv,
    nutrition: g
      ? {
          ...g,
          // ch.114: mul, so a value a stored item lacks (itemAsRecipe keeps only fibre and sugar
          // grams) stays missing; `undefined * servings` was NaN, and NaN calories passed every
          // calorie check of the side foods (NaN > tolerance is false).
          calories: mul(g.calories) as number,
          proteinG: mul(g.proteinG) as number,
          fatG: mul(g.fatG) as number,
          carbohydrateG: mul(g.carbohydrateG) as number,
          saturatedFatG: mul(g.saturatedFatG) ?? null,
          fiberG: mul(g.fiberG) ?? null,
          sugarG: mul(g.sugarG) ?? null,
          sodiumMg: mul(g.sodiumMg) ?? null,
          cholesterolMg: mul(g.cholesterolMg) ?? null,
        }
      : g,
    ...(recipe.estimatedMicronutrients
      ? {
          estimatedMicronutrients: {
            ...recipe.estimatedMicronutrients,
            perServing: Object.fromEntries(
              Object.entries(recipe.estimatedMicronutrients.perServing).map(([key, value]) => [key, mul(value) ?? null]),
            ) as Record<EstimatedMicronutrient, number | null>,
          },
        }
      : {}),
  };
}

/** True when `servings` keeps the item within the slot rule of step 5. */
export function servingAllowed(perServingKcal: number, servings: number, slotTarget: number): boolean {
  const original = Math.abs(perServingKcal - slotTarget);
  return Math.abs(perServingKcal * servings - slotTarget) <= Math.max(original, SLOT_SPREAD * slotTarget) + 1e-9;
}

/** Daily Values behind Food.com %DV (US FDA labels before 2016). */
export const PDV_REFERENCE = {
  fatG: 65,
  carbohydrateG: 300,
  proteinG: 50,
  saturatedFatG: 20,
  sodiumMg: 2400,
} as const;

export interface Nutrients {
  proteinG: number;
  fatG: number;
  carbohydrateG: number;
  saturatedFatG: number;
  sodiumMg: number;
  /** Published grams only (ch.99); null when a dish has none, absent when not computed. */
  fiberG?: number | null;
}

const PLANNER_NUTRIENTS = ['proteinG', 'fatG', 'carbohydrateG', 'saturatedFatG', 'sodiumMg'] as const;

export interface Range {
  min: number;
  max: number;
}

export interface NutritionTargets {
  /** Recommended protein range; only the minimum is enforced when an upper limit is given. */
  proteinG: Range;
  /** Protein above this (35 % of energy, or less: see MacroTargets.proteinUpperLimitG) is penalised; older plans lack it and use proteinG.max. */
  proteinUpperLimitG?: number;
  fatG: Range;
  carbohydrateG: Range;
  saturatedFatMaxG: number;
  sodiumMaxMg: number;
  /**
   * Fibre minimum (ch.99, user decision): a target like the others. Absent in
   * plans made before it, which are then not checked on fibre.
   */
  fiberMinG?: number;
  /**
   * Ch.129: the most potassium a doctor allowed, mg. Only set while days are
   * being planned; never stored, and never part of offTargets.
   */
  potassiumMaxMg?: number;
}

/** One nutrient of a day outside the bounds the plan is checked against. */
export interface OffTarget {
  nutrient: 'protein' | 'fat' | 'carbohydrate' | 'saturatedFat' | 'sodium' | 'fiber';
  direction: 'below' | 'above';
}

export interface DayNutrition extends Nutrients {
  /** Shares of the energy from protein / fat / carbohydrate (Atwater 4/9/4). */
  proteinPct: number;
  fatPct: number;
  carbohydratePct: number;
  /** Nutrients only, not calories (see withinTolerance). Null when no targets were given. */
  withinTargets: boolean | null;
  /** What is wrong when withinTargets is false, from unrounded amounts; null when no targets were given. */
  offTargets: OffTarget[] | null;
}

/** %DV values (keys as returned by the ML service) to grams/mg. */
export function nutrientsFromPdv(
  pdv: Record<string, number | null | undefined> | null | undefined,
): Nutrients | null {
  if (!pdv) return null;
  const keys = [
    'protein_pdv',
    'total_fat_pdv',
    'carbohydrates_pdv',
    'saturated_fat_pdv',
    'sodium_pdv',
  ];
  if (!keys.every((key) => typeof pdv[key] === 'number' && Number.isFinite(pdv[key]))) {
    return null;
  }
  const value = (key: string) => pdv[key] as number;
  return {
    proteinG: (value('protein_pdv') / 100) * PDV_REFERENCE.proteinG,
    fatG: (value('total_fat_pdv') / 100) * PDV_REFERENCE.fatG,
    carbohydrateG: (value('carbohydrates_pdv') / 100) * PDV_REFERENCE.carbohydrateG,
    saturatedFatG: (value('saturated_fat_pdv') / 100) * PDV_REFERENCE.saturatedFatG,
    sodiumMg: (value('sodium_pdv') / 100) * PDV_REFERENCE.sodiumMg,
  };
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Published grams when the ML service has them for all five planner nutrients. */
export function nutrientsFromGrams(grams: RecipeSummary['nutrition']): Nutrients | null {
  if (!grams) return null;
  const { proteinG, fatG, carbohydrateG, saturatedFatG, sodiumMg } = grams;
  if (![proteinG, fatG, carbohydrateG, saturatedFatG, sodiumMg].every(finite)) return null;
  return {
    proteinG,
    fatG,
    carbohydrateG,
    saturatedFatG: saturatedFatG as number,
    sodiumMg: sodiumMg as number,
  };
}

/** Grams for one recipe: published grams first, %DV estimate as fallback. */
export function recipeNutrients(recipe: RecipeSummary): Nutrients | null {
  return nutrientsFromGrams(recipe.nutrition) ?? nutrientsFromPdv(recipe.nutritionPdv);
}

/**
 * Unrounded %DV equivalents of a recipe's grams, so stored plan items (which
 * keep %DV columns) reproduce the grams exactly. Falls back to the ML %DV.
 */
export function pdvForStorage(recipe: RecipeSummary): Record<string, number | null> {
  const n = nutrientsFromGrams(recipe.nutrition);
  const pdv = recipe.nutritionPdv ?? {};
  if (!n) {
    return {
      protein_pdv: pdv.protein_pdv ?? null,
      total_fat_pdv: pdv.total_fat_pdv ?? null,
      carbohydrates_pdv: pdv.carbohydrates_pdv ?? null,
      saturated_fat_pdv: pdv.saturated_fat_pdv ?? null,
      sodium_pdv: pdv.sodium_pdv ?? null,
    };
  }
  return {
    protein_pdv: (n.proteinG / PDV_REFERENCE.proteinG) * 100,
    total_fat_pdv: (n.fatG / PDV_REFERENCE.fatG) * 100,
    carbohydrates_pdv: (n.carbohydrateG / PDV_REFERENCE.carbohydrateG) * 100,
    saturated_fat_pdv: (n.saturatedFatG / PDV_REFERENCE.saturatedFatG) * 100,
    sodium_pdv: (n.sodiumMg / PDV_REFERENCE.sodiumMg) * 100,
  };
}

export function slotLayout(mealsPerDay: number): SlotSpec[] {
  const layout = LAYOUTS[mealsPerDay];
  if (!layout) {
    throw new RangeError('mealsPerDay must be from 3 to 6.');
  }
  return layout.map(([slot, share], position) => ({ position, slot, share }));
}

export function slotTargetCalories(
  targetDailyCalories: number,
  spec: SlotSpec,
): number {
  return Math.round(targetDailyCalories * spec.share);
}

export interface PlannedItem {
  position: number;
  slot: MealSlot;
  targetCalories: number;
  score: number;
  /** One Food.com serving. */
  recipe: RecipeSummary;
  /** Portions eaten (1 unless servingOptions were given). */
  servings: number;
  /** Ch.125: a dish the person keeps; no step replaces it. */
  locked?: boolean;
}

/** The item as eaten (recipe scaled by servings). */
export function itemAsEaten(item: { recipe: RecipeSummary; servings?: number }): RecipeSummary {
  return scaleRecipe(item.recipe, item.servings ?? 1);
}

export interface PlannedDay {
  dayIndex: number;
  targetCalories: number;
  totalCalories: number;
  deviationPct: number;
  withinTolerance: boolean;
  estimatedProteinG: number | null;
  /** Null when a recipe in the day has no %DV data. */
  nutrition: DayNutrition | null;
  items: PlannedItem[];
}

export interface PlanInput {
  targetDailyCalories: number;
  days: number;
  mealsPerDay: number;
  /** Candidates per slot position, in ML ranking order. */
  candidates: RecipeSummary[][];
  /** Recipes similar to the user's liked recipes receive a bonus. */
  preferredRecipeIds?: ReadonlySet<number>;
  /** Recipes that must not be chosen (e.g. already in the plan). */
  excludedRecipeIds?: ReadonlySet<number>;
  /** Daily macro ranges and limits; when absent only calories are balanced. */
  nutritionTargets?: NutritionTargets;
  /** Allowed portions per item (chapter 52); absent = every item is 1 serving. */
  servingOptions?: readonly number[];
  servingTuning?: ServingTuning;
  /**
   * Ch.125: dishes that stay, per day index; the other meals are planned around
   * them. Their portions stay too unless lockedServingsFree.
   */
  locked?: ReadonlyArray<ReadonlyArray<{ position: number; recipe: RecipeSummary; servings: number }>>;
  lockedServingsFree?: boolean;
  /** Ch.125: dishes that may not be chosen (by id or normalised name), e.g. those of the other days. */
  usedElsewhere?: readonly RecipeSummary[];
  /** Favourite cuisines (as in RecipeSummary.cuisines); see step 6. */
  cuisines?: readonly string[];
  /** Daily RDA/AI of the 12 estimated nutrients; step 7, a secondary preference (ch.102). */
  micronutrientGoals?: MicronutrientGoals;
  /**
   * Extra micronutrient-rich recipes per slot (ch.110), offered in step 7 only:
   * steps 1-6 plan from `candidates` alone, so the plan before step 7 is the
   * same with or without them.
   */
  micronutrientCandidates?: RecipeSummary[][];
  /**
   * Ch.118, measurement only (not used by the service: +3 dishes with an estimate
   * of 1,344 on dev seed 20270128): step 7 first replaces dishes WITHOUT an
   * estimate by dishes with one (same rules: targets, ±5 %, score floor,
   * cuisines), before the usual swaps. Absent = false.
   */
  micronutrientKnownFirst?: boolean;
  /**
   * Ch.118, measurement only: in that first phase the dishes' target penalty may
   * rise by up to this much over its value before the phase (0 = may not rise).
   */
  micronutrientKnownFirstSlack?: number;
  /** Ch.118, measurement only: why each dish left without an estimate could not be replaced. */
  micronutrientDiagnostics?: KnownFirstDiagnostics;
}

/**
 * Ch.118: for each dish still without an estimate after step 7, the first rule
 * that left no candidate with an estimate (in the order step 7 applies them).
 */
export interface KnownFirstDiagnostics {
  dishesLeft: number;
  reasons: Record<string, number>;
  /** For dishes stopped by the penalty: the smallest rise among the candidates, bucketed. */
  smallestPenaltyRise?: Record<string, number>;
}

/** The usual candidates and the micronutrient-rich ones added after them (ch.110). */
export function splitMicronutrientRich(list: RecipeSummary[]): {
  usual: RecipeSummary[];
  rich: RecipeSummary[];
} {
  return {
    usual: list.filter((recipe) => !recipe.micronutrientRich),
    rich: list.filter((recipe) => recipe.micronutrientRich),
  };
}

/** Daily RDA/AI per estimated nutrient, in the units of micronutrients.ts. */
export type MicronutrientGoals = Partial<Record<EstimatedMicronutrient, number>>;

/** Daily RDA/AI of the 12 nutrients the recipes have estimates of (sodium is a limit already). */
export function planMicronutrientGoals(targets: MicronutrientTargets): MicronutrientGoals {
  const goals: MicronutrientGoals = {};
  for (const target of targets.targets) {
    if ((ESTIMATED_MICRONUTRIENTS as readonly string[]).includes(target.nutrient)) {
      goals[target.nutrient as EstimatedMicronutrient] = target.amount;
    }
  }
  return goals;
}

/** Smallest drop of micronutrientShortfall that justifies a swap in step 7. */
export const MIN_MICRONUTRIENT_GAIN = 0.001;
const MAX_MICRONUTRIENT_STEPS = 6;
/** Ch.118 diagnostics: the furthest rule a candidate with an estimate passed (index = rules passed). */
const KNOWN_FIRST_STAGES = [
  'noEstimateAboveScoreFloor', 'alreadyUsedOrCuisine', 'noServingFitsMeal', 'targetPenaltyRises',
  'shownOutsideTolerance', 'missesNewTarget', 'passesAllRules',
] as const;

/** True when the recipe has a trusted USDA estimate (ch.101). */
export function hasMicronutrients(recipe: RecipeSummary): boolean {
  return !!recipe.estimatedMicronutrients?.perServing;
}

/**
 * Estimated amount of each nutrient in the recipes that have one, and how many
 * recipes have one. A nutrient the matched foods do not give counts as 0.
 */
export function knownMicronutrients(eaten: RecipeSummary[]): {
  amounts: Record<EstimatedMicronutrient, number>;
  known: number;
} {
  const amounts = Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 0])) as Record<
    EstimatedMicronutrient,
    number
  >;
  let known = 0;
  for (const recipe of eaten) {
    const values = recipe.estimatedMicronutrients?.perServing;
    if (!values) continue;
    known += 1;
    for (const key of ESTIMATED_MICRONUTRIENTS) {
      const value = values[key];
      if (finite(value)) amounts[key] += value;
    }
  }
  return { amounts, known };
}

/** True when a known amount rises above its upper limit (or further above it). */
function passesUpperLimit(
  before: RecipeSummary[], after: RecipeSummary[], limits: Partial<Record<EstimatedMicronutrient, number>>,
): boolean {
  const was = knownMicronutrients(before).amounts;
  const now = knownMicronutrients(after).amounts;
  return ESTIMATED_MICRONUTRIENTS.some((key) => limits[key] !== undefined && now[key] > limits[key]! && now[key] > was[key]);
}

/** Step 7: mean over the goals of max(0, 1 - known amount / goal); 0 to 1. */
export function micronutrientShortfall(eaten: RecipeSummary[], goals: MicronutrientGoals): number {
  const keys = ESTIMATED_MICRONUTRIENTS.filter((key) => finite(goals[key]) && goals[key]! > 0);
  if (keys.length === 0) return 0;
  const { amounts } = knownMicronutrients(eaten);
  return keys.reduce((sum, key) => sum + Math.max(0, 1 - amounts[key] / goals[key]!), 0) / keys.length;
}

/** The chosen cuisines a recipe belongs to. */
export function matchedCuisines(recipe: RecipeSummary, cuisines: readonly string[]): string[] {
  return cuisines.filter((cuisine) => recipe.cuisines?.includes(cuisine));
}

/** Recipe IDs and normalized names already in the plan. */
class UsedRecipes {
  private readonly names = new Set<string>();

  constructor(private readonly ids: Set<number>) {}

  clone(): UsedRecipes {
    const copy = new UsedRecipes(new Set(this.ids));
    this.names.forEach((name) => copy.names.add(name));
    return copy;
  }

  /** True when the recipe (or another recipe of the same name) is used; the
   *  name of `replacing` is ignored because that item is the one being swapped out. */
  blocks(recipe: RecipeSummary, replacing?: RecipeSummary): boolean {
    if (this.ids.has(recipe.id)) return true;
    const key = recipeNameKey(recipe.name);
    return key !== '' && this.names.has(key) && key !== recipeNameKey(replacing?.name);
  }

  add(recipe: RecipeSummary): void {
    this.ids.add(recipe.id);
    const key = recipeNameKey(recipe.name);
    if (key) this.names.add(key);
  }

  delete(recipe: RecipeSummary): void {
    this.ids.delete(recipe.id);
    this.names.delete(recipeNameKey(recipe.name));
  }
}

/** Ch.125: kept dishes and dishes of other days are taken before any meal is planned. */
function markLocked(input: Pick<PlanInput, 'locked' | 'usedElsewhere'>, used: UsedRecipes): void {
  for (const recipe of input.usedElsewhere ?? []) used.add(recipe);
  for (const item of (input.locked ?? []).flat()) used.add(item.recipe);
}

export class InsufficientCandidatesError extends Error {
  constructor(readonly slot: MealSlot, readonly position: number) {
    super(`Not enough distinct recipes for ${slot} (slot ${position}).`);
  }
}

interface ScoredCandidate {
  recipe: RecipeSummary & { calories: number };
  score: number;
}

export function calorieFit(calories: number, target: number): number {
  return 1 / (1 + Math.abs(calories - target) / target);
}

export function scoreCandidates(
  candidates: RecipeSummary[],
  targetCalories: number,
  preferred: ReadonlySet<number> = new Set(),
): ScoredCandidate[] {
  const usable = candidates.filter(
    (c): c is RecipeSummary & { calories: number } =>
      typeof c.calories === 'number' &&
      Number.isFinite(c.calories) &&
      c.calories > 0,
  );
  const scored = usable.map((recipe, rank) => ({
    recipe,
    score:
      CALORIE_WEIGHT * calorieFit(recipe.calories, targetCalories) +
      RELEVANCE_WEIGHT * (1 - rank / usable.length) +
      (preferred.has(recipe.id) ? PREFERRED_BONUS : 0),
  }));
  // Deterministic order: score desc, then recipe ID asc.
  return scored.sort((a, b) => b.score - a.score || a.recipe.id - b.recipe.id);
}

/**
 * Sum of nutrients for a list of recipes; null if any recipe lacks one of the
 * five planner nutrients. fiberG is null when a recipe has no published fibre.
 */
export function sumNutrients(recipes: RecipeSummary[]): Nutrients | null {
  const total = {
    proteinG: 0,
    fatG: 0,
    carbohydrateG: 0,
    saturatedFatG: 0,
    sodiumMg: 0,
  };
  let fiberG: number | null = 0;
  for (const recipe of recipes) {
    const nutrients = recipeNutrients(recipe);
    if (!nutrients) return null;
    for (const key of PLANNER_NUTRIENTS) total[key] += nutrients[key];
    const fiber = recipeFiberSugar(recipe).fiberG;
    fiberG = fiberG === null || fiber === null ? null : fiberG + fiber;
  }
  return { ...total, fiberG };
}

function outside(value: number, range: Range, upper = range.max): number {
  const mid = (range.min + range.max) / 2 || 1;
  if (value < range.min) return (range.min - value) / mid;
  if (value > upper) return (value - upper) / mid;
  return 0;
}

/**
 * Target macro split (shares of energy) = midpoints of the protein and fat
 * ranges, carbohydrate = the rest. Sent to the ML service so that it can rank
 * candidates whose macro split is close to the day's target higher.
 */
export function targetMacroShares(targets: NutritionTargets, dailyCalories: number): MacroShares {
  const mid = (r: Range) => (r.min + r.max) / 2;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const protein = Math.min(0.35, (mid(targets.proteinG) * 4) / dailyCalories);
  const fat = Math.min(0.35, (mid(targets.fatG) * 9) / dailyCalories);
  return { protein: round(protein), fat: round(fat), carbohydrate: round(Math.max(0, 1 - protein - fat)) };
}

/** Protein bounds a plan is checked against: [recommended min, upper limit]. */
export function proteinBounds(targets: NutritionTargets): Range {
  return {
    min: targets.proteinG.min,
    max: Math.max(targets.proteinG.max, targets.proteinUpperLimitG ?? targets.proteinG.max),
  };
}

/** True when the plan is checked on fibre (ch.99). */
export function checksFiber(targets: NutritionTargets): targets is NutritionTargets & { fiberMinG: number } {
  return typeof targets.fiberMinG === 'number' && targets.fiberMinG > 0;
}

/**
 * Macro + limit penalty; 0 when every value is within its target. Fibre below
 * its minimum counts like the other nutrients (relative shortfall, weight 1);
 * an unknown fibre amount is not counted here (see dayPenalty).
 */
export function nutritionPenalty(n: Nutrients, targets: NutritionTargets): number {
  const fiber =
    checksFiber(targets) && typeof n.fiberG === 'number'
      ? Math.max(0, targets.fiberMinG - n.fiberG) / targets.fiberMinG
      : 0;
  return (
    outside(n.proteinG, targets.proteinG, proteinBounds(targets).max) +
    outside(n.fatG, targets.fatG) +
    outside(n.carbohydrateG, targets.carbohydrateG) +
    Math.max(0, n.saturatedFatG - targets.saturatedFatMaxG) / targets.saturatedFatMaxG +
    Math.max(0, n.sodiumMg - targets.sodiumMaxMg) / targets.sodiumMaxMg +
    fiber
  );
}

/** The nutrients behind a nutritionPenalty above 0, with the same bounds. */
export function offTargets(n: Nutrients, targets: NutritionTargets): OffTarget[] {
  const checks: Array<[OffTarget['nutrient'], number, number, number]> = [
    ['protein', n.proteinG, targets.proteinG.min, proteinBounds(targets).max],
    ['fat', n.fatG, targets.fatG.min, targets.fatG.max],
    ['carbohydrate', n.carbohydrateG, targets.carbohydrateG.min, targets.carbohydrateG.max],
    ['saturatedFat', n.saturatedFatG, -Infinity, targets.saturatedFatMaxG],
    ['sodium', n.sodiumMg, -Infinity, targets.sodiumMaxMg],
  ];
  // Fibre (ch.99): only when the plan has the target and every dish has published fibre.
  if (checksFiber(targets) && typeof n.fiberG === 'number') {
    checks.push(['fiber', n.fiberG, targets.fiberMinG, Infinity]);
  }
  const off: OffTarget[] = [];
  for (const [nutrient, value, min, max] of checks) {
    if (value < min) off.push({ nutrient, direction: 'below' });
    else if (value > max) off.push({ nutrient, direction: 'above' });
  }
  return off;
}

/**
 * ch.109: true when `after` misses a nutrient target that `before` meets, by
 * the strict bounds of offTargets (what the API shows). Step 7 accepts a swap
 * whose penalty rises by at most 1e-9, so fibre a hair below its minimum got
 * through and the day showed fibre as missed (held-out seed 20270104). Fibre
 * that was known and becomes unknown counts as missed, as in dayMeetsTargets.
 */
export function missesNewTarget(
  before: RecipeSummary[], after: RecipeSummary[], targets: NutritionTargets | undefined,
): boolean {
  if (!targets) return false;
  const was = sumNutrients(before);
  const now = sumNutrients(after);
  if (!was) return false;
  if (!now) return true;
  if (checksFiber(targets) && typeof was.fiberG === 'number' && typeof now.fiberG !== 'number') return true;
  const key = (o: OffTarget) => `${o.nutrient}:${o.direction}`;
  const missed = new Set(offTargets(was, targets).map(key));
  return offTargets(now, targets).some((o) => !missed.has(key(o)));
}

/** Day totals as shown: rounded amounts, energy shares and the target check. */
export function summarizeNutrients(n: Nutrients, targets: NutritionTargets | null | undefined): DayNutrition {
  const energy = n.proteinG * 4 + n.fatG * 9 + n.carbohydrateG * 4 || 1;
  const pct = (kcal: number) => Math.round((kcal / energy) * 1000) / 10;
  const off = targets ? offTargets(n, targets) : null;
  return {
    proteinG: Math.round(n.proteinG),
    fatG: Math.round(n.fatG),
    carbohydrateG: Math.round(n.carbohydrateG),
    saturatedFatG: Math.round(n.saturatedFatG),
    sodiumMg: Math.round(n.sodiumMg),
    proteinPct: pct(n.proteinG * 4),
    fatPct: pct(n.fatG * 9),
    carbohydratePct: pct(n.carbohydrateG * 4),
    withinTargets: off ? off.length === 0 : null,
    offTargets: off,
  };
}

/** Per serving fibre and sugar of a recipe, from published grams only (null otherwise). */
export function recipeFiberSugar(recipe: RecipeSummary): { fiberG: number | null; sugarG: number | null } {
  const g = recipe.nutrition;
  const grams = (x: number | null | undefined) => (finite(x) && x >= 0 ? x : null);
  return { fiberG: grams(g?.fiberG), sugarG: grams(g?.sugarG) };
}

/**
 * Fibre and sugar of one day as shown (chapter 98). Sugar is advice only. Fibre
 * is also a plan target since chapter 99 (offTargets); the advice uses the same
 * rounded minimum, so both always agree.
 */
export interface DayFiberSugar {
  /** Grams as eaten; null when a dish of the day has no published value. */
  fiberG: number | null;
  sugarG: number | null;
  /** Share of the day's calories from sugar (4 kcal/g); null without sugarG or calories. */
  sugarPct: number | null;
  /** From the plan's daily calorie target (fiberSugarLimits). */
  fiberMinG: number;
  sugarMaxG: number;
  /** Advice for the known amounts, from unrounded values. */
  advice: Array<'more_fiber' | 'less_sugar'>;
}

export function fiberSugarDay(
  items: Array<{ fiberG: number | null; sugarG: number | null; servings: number }>,
  totalCalories: number,
  targetCalories: number,
): DayFiberSugar {
  const sum = (key: 'fiberG' | 'sugarG') =>
    items.length > 0 && items.every((item) => item[key] !== null)
      ? items.reduce((total, item) => total + (item[key] as number) * item.servings, 0)
      : null;
  const fiber = sum('fiberG');
  const sugar = sum('sugarG');
  const { fiberMinG, sugarMaxG } = fiberSugarLimits(targetCalories);
  const exact = { sugarMax: (FREE_SUGARS_MAX_ENERGY_SHARE * targetCalories) / 4 };
  const advice: DayFiberSugar['advice'] = [];
  if (fiber !== null && fiber < fiberMinG) advice.push('more_fiber');
  if (sugar !== null && sugar > exact.sugarMax) advice.push('less_sugar');
  return {
    fiberG: fiber === null ? null : Math.round(fiber),
    sugarG: sugar === null ? null : Math.round(sugar),
    sugarPct: sugar === null || totalCalories <= 0 ? null : Math.round(((sugar * 4) / totalCalories) * 1000) / 10,
    fiberMinG,
    sugarMaxG,
    advice,
  };
}

function calorieTerm(total: number, target: number): number {
  return Math.max(0, Math.abs(total - target) / target - DAILY_TOLERANCE);
}

/**
 * Larger than the penalty of any realistic day, so a day with fewer unchecked
 * dishes always wins; among equal counts the calories still decide.
 */
export const UNCHECKED_DISH_PENALTY = 1000;

/** Ch.129: a doctor's limit comes before the other targets of the day. */
const POTASSIUM_WEIGHT = 5;

function potassiumPenalty(recipes: RecipeSummary[], maxMg: number | undefined): number {
  if (!maxMg) return 0;
  const { mg, dishesWithoutFigure } = dayPotassium(recipes, maxMg);
  return POTASSIUM_WEIGHT * Math.max(0, mg - maxMg) / maxMg + UNCHECKED_DISH_PENALTY * dishesWithoutFigure;
}

/** Day objective used by the local search when targets are given. */
export function dayPenalty(
  recipes: RecipeSummary[],
  target: number,
  targets: NutritionTargets,
): number {
  const total = recipes.reduce((sum, r) => sum + (r.calories ?? 0), 0);
  const nutrients = sumNutrients(recipes);
  // A dish that cannot be checked (no planner nutrients, or no published fibre
  // when fibre is a target) is only used when nothing else fits (ch.78, ch.99).
  const fiber = checksFiber(targets);
  const unchecked = recipes.filter(
    (r) => !recipeNutrients(r) || (fiber && recipeFiberSugar(r).fiberG === null),
  ).length;
  return (
    calorieTerm(total, target) +
    (nutrients ? nutritionPenalty(nutrients, targets) : 0) +
    potassiumPenalty(recipes, targets.potassiumMaxMg) +
    UNCHECKED_DISH_PENALTY * unchecked
  );
}

function dayNutrition(
  recipes: RecipeSummary[],
  targets: NutritionTargets | undefined,
): DayNutrition | null {
  const n = sumNutrients(recipes);
  return n && summarizeNutrients(n, targets);
}

/** withinTolerance as shown: from the day total rounded to whole kcal. */
function shownWithinTolerance(eaten: RecipeSummary[], target: number): boolean {
  const total = Math.round(eaten.reduce((sum, recipe) => sum + (recipe.calories ?? 0), 0));
  return Math.abs((total - target) / target) <= DAILY_TOLERANCE;
}

function summarizeDay(
  dayIndex: number,
  target: number,
  items: PlannedItem[],
  targets: NutritionTargets | undefined,
): PlannedDay {
  const eaten = items.map(itemAsEaten);
  const total = Math.round(eaten.reduce((sum, recipe) => sum + (recipe.calories ?? 0), 0));
  const nutrition = dayNutrition(eaten, targets);
  const deviation = (total - target) / target;
  const proteinG = eaten.map(
    (recipe) =>
      nutrientsFromGrams(recipe.nutrition)?.proteinG ??
      (finite(recipe.nutritionPdv?.protein_pdv)
        ? (recipe.nutritionPdv.protein_pdv / 100) * PDV_REFERENCE.proteinG
        : null),
  );
  const estimatedProteinG = proteinG.every(finite)
    ? Math.round(proteinG.reduce((sum, g) => sum + g, 0))
    : null;
  return {
    dayIndex,
    targetCalories: target,
    totalCalories: total,
    deviationPct: Math.round(deviation * 1000) / 10,
    withinTolerance: shownWithinTolerance(eaten, target),
    estimatedProteinG,
    nutrition,
    items,
  };
}

/** The longest plan the planner makes (ch.166: 12-month plan, YEAR_MAX_PLAN_DAYS in subscriptions.ts; 14 since ch.145, 7 before). */
export const PLANNER_MAX_DAYS = 28;

export function buildMealPlan(input: PlanInput): PlannedDay[] {
  const layout = slotLayout(input.mealsPerDay);
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > PLANNER_MAX_DAYS) {
    throw new RangeError(`days must be from 1 to ${PLANNER_MAX_DAYS}.`);
  }
  if (!(input.targetDailyCalories > 0)) {
    throw new RangeError('targetDailyCalories must be positive.');
  }
  if (input.candidates.length !== layout.length) {
    throw new RangeError('One candidate list is required per slot.');
  }

  const preferred = input.preferredRecipeIds ?? new Set<number>();
  const scoredBySlot = layout.map((spec) =>
    scoreCandidates(
      input.candidates[spec.position],
      slotTargetCalories(input.targetDailyCalories, spec),
      preferred,
    ),
  );
  let used = new UsedRecipes(new Set<number>(input.excludedRecipeIds ?? []));
  markLocked(input, used);
  const days: PlannedDay[] = [];
  const cuisines = [...new Set(input.cuisines ?? [])];
  /** One of the portions is within SLOT_SPREAD of the calories of the meal. */
  const usable = (recipe: { calories: number }, slotTarget: number) =>
    (input.servingOptions ?? [1]).some((s) =>
      Math.abs(recipe.calories * s - slotTarget) <= SLOT_SPREAD * slotTarget);
  const finish = (items: PlannedItem[], usedRecipes: UsedRecipes, rule?: SwapRule) => {
    if (input.nutritionTargets) {
      balanceDayNutrition(
        items, scoredBySlot, usedRecipes, input.targetDailyCalories, input.nutritionTargets, rule);
    } else {
      balanceDay(items, scoredBySlot, usedRecipes, input.targetDailyCalories, rule);
    }
    if (input.servingOptions && input.servingOptions.some((s) => s !== 1)) {
      balanceServings(
        items,
        input.servingOptions,
        input.targetDailyCalories,
        input.nutritionTargets,
        input.servingTuning ?? DEFAULT_SERVING_TUNING,
        input.lockedServingsFree,
      );
    }
    if (input.nutritionTargets?.potassiumMaxMg && !rule) {
      searchPairs(
        items, scoredBySlot, usedRecipes, input.servingOptions ?? [1], input.targetDailyCalories, input.nutritionTargets);
    }
  };

  /**
   * Replace dishes outside the cuisines by dishes of the cuisine with the
   * fewest so far, whenever the day stays as close to its targets as it was.
   */
  const addCuisineDishes = (items: PlannedItem[], earlier: PlannedItem[]) => {
    const daily = input.targetDailyCalories;
    const penalty = (day: PlannedItem[]) => targetPenalty(day.map(itemAsEaten), daily, input.nutritionTargets);
    const replacement = (index: number): PlannedItem | null => {
      const item = items[index];
      const limit = penalty(items) + 1e-9;
      const counts = cuisineCounts([...earlier, ...items], cuisines);
      for (const cuisine of [...cuisines].sort((a, b) => counts.get(a)! - counts.get(b)!)) {
        for (const candidate of scoredBySlot[item.position]) {
          const { recipe } = candidate;
          if (!recipe.cuisines?.includes(cuisine) || used.blocks(recipe, item.recipe)) continue;
          if (!usable(recipe, item.targetCalories)) continue;
          // The portion closest to the calories of the meal comes first.
          const servings = [...(input.servingOptions ?? [1])]
            .filter((s) => servingAllowed(recipe.calories, s, item.targetCalories))
            .sort((a, b) => Math.abs(recipe.calories * a - item.targetCalories)
              - Math.abs(recipe.calories * b - item.targetCalories));
          for (const s of servings) {
            const changed = { ...item, recipe, score: round4(candidate.score), servings: s };
            if (penalty(items.map((other, i) => (i === index ? changed : other))) <= limit) {
              return changed;
            }
          }
        }
      }
      return null;
    };
    items.forEach((item, index) => {
      if (item.locked || matchedCuisines(item.recipe, cuisines).length > 0) return;
      const found = replacement(index);
      if (!found) return;
      used.delete(item.recipe);
      used.add(found.recipe);
      items[index] = found;
    });
  };

  // ch.110: step 7 scores the usual and the rich candidates as one list (as if
  // the rich ones had been fetched with the others); a dish's score floor is
  // taken in that list too.
  const extra = input.micronutrientCandidates;
  const microBySlot = extra
    ? layout.map((spec) => {
        const usual = input.candidates[spec.position];
        const ids = new Set(usual.map((recipe) => recipe.id));
        return scoreCandidates(
          [...usual, ...(extra[spec.position] ?? []).filter((recipe) => !ids.has(recipe.id))],
          slotTargetCalories(input.targetDailyCalories, spec),
          preferred,
        );
      })
    : scoredBySlot;
  const scoreIn = (position: number, item: PlannedItem) =>
    microBySlot[position].find((candidate) => candidate.recipe.id === item.recipe.id)?.score ?? item.score;

  /** Step 7: swaps that lower the day's micronutrient shortfall, targets kept. */
  const addMicronutrientDishes = (items: PlannedItem[], goals: MicronutrientGoals) => {
    const daily = input.targetDailyCalories;
    const floors = items.map((item) => scoreIn(item.position, item) - MAX_SCORE_DROP_FOR_BALANCE);
    // Each chosen cuisine a dish stands for must stay: with several cuisines, a
    // dish of one may not become a dish of another (full Playwright run, ch.102).
    const keptCuisines = items.map((item) => matchedCuisines(item.recipe, cuisines));
    /**
     * The swap at one of `positions` with the lowest shortfall below `below`
     * (all step 7 rules apply). `reached` gets, per position, how many rules the
     * furthest candidate with an estimate passed (ch.118 diagnostics).
     */
    const bestSwap = (
      positions: number[],
      below: (current: number) => number,
      reached?: (index: number, stage: number, smallestRise: number) => void,
      penaltyCap?: number,
    ) => {
      const eaten = items.map(itemAsEaten);
      const limit = penaltyCap ?? targetPenalty(eaten, daily, input.nutritionTargets) + 1e-9;
      // The penalty uses unrounded calories; the day shown rounds them (dev seed 20261227).
      const shownOk = shownWithinTolerance(eaten, daily);
      const current = micronutrientShortfall(eaten, goals);
      let best: { index: number; item: PlannedItem; shortfall: number } | null = null;
      for (const index of positions) {
        const item = items[index];
        if (item.locked) continue;
        let stage = 0;
        let smallestRise = Infinity;
        for (const candidate of microBySlot[item.position]) {
          const { recipe } = candidate;
          if (candidate.score < floors[index]) break;
          if (!hasMicronutrients(recipe)) continue;
          stage = Math.max(stage, 1);
          if (used.blocks(recipe, item.recipe)) continue;
          if (!keptCuisines[index].every((cuisine) => recipe.cuisines?.includes(cuisine))) continue;
          stage = Math.max(stage, 2);
          for (const s of input.servingOptions ?? [1]) {
            if (!servingAllowed(recipe.calories, s, item.targetCalories)) continue;
            stage = Math.max(stage, 3);
            const changed = { ...item, recipe, score: round4(candidate.score), servings: s };
            const trial = eaten.slice();
            trial[index] = itemAsEaten(changed);
            const trialPenalty = targetPenalty(trial, daily, input.nutritionTargets);
            if (trialPenalty > limit) {
              if (reached) smallestRise = Math.min(smallestRise, trialPenalty - (limit - 1e-9));
              continue;
            }
            stage = Math.max(stage, 4);
            if (shownOk && !shownWithinTolerance(trial, daily)) continue;
            stage = Math.max(stage, 5);
            if (missesNewTarget(eaten, trial, input.nutritionTargets)) continue;
            stage = Math.max(stage, 6);
            const shortfall = micronutrientShortfall(trial, goals);
            if (shortfall < (best?.shortfall ?? below(current)) - 1e-12) {
              best = { index, item: changed, shortfall };
            }
          }
        }
        reached?.(index, stage, smallestRise);
      }
      return best as { index: number; item: PlannedItem; shortfall: number } | null;
    };
    const apply = (chosen: { index: number; item: PlannedItem }) => {
      used.delete(items[chosen.index].recipe);
      used.add(chosen.item.recipe);
      items[chosen.index] = chosen.item;
    };
    const withoutEstimate = () => items.flatMap((item, index) => (hasMicronutrients(item.recipe) ? [] : [index]));
    const all = items.map((_, index) => index);
    // Ch.118: replacing a dish without an estimate never raises the shortfall,
    // so it is accepted when the shortfall does not rise (1e-12 for rounding).
    if (input.micronutrientKnownFirst) {
      const slack = input.micronutrientKnownFirstSlack ?? 0;
      const cap = slack > 0 ? targetPenalty(items.map(itemAsEaten), daily, input.nutritionTargets) + slack + 1e-9 : undefined;
      for (let step = 0; step < items.length; step += 1) {
        const positions = withoutEstimate();
        if (positions.length === 0) break;
        const chosen = bestSwap(positions, (current) => current + 2e-12, undefined, cap);
        if (!chosen) break;
        apply(chosen);
      }
    }
    for (let step = 0; step < MAX_MICRONUTRIENT_STEPS; step += 1) {
      const chosen = bestSwap(all, (current) => current - MIN_MICRONUTRIENT_GAIN);
      if (!chosen) break;
      apply(chosen);
    }
    const sink = input.micronutrientDiagnostics;
    if (sink) {
      const left = withoutEstimate();
      sink.dishesLeft += left.length;
      bestSwap(left, (current) => current + 2e-12, (_, stage, rise) => {
        const name = KNOWN_FIRST_STAGES[stage];
        sink.reasons[name] = (sink.reasons[name] ?? 0) + 1;
        if (stage === 3) {
          const bucket = rise < 0.01 ? '<0.01' : rise < 0.1 ? '<0.1' : rise < 1 ? '<1' : rise < UNCHECKED_DISH_PENALTY ? '<1000' : '>=1000';
          (sink.smallestPenaltyRise ??= {})[bucket] = (sink.smallestPenaltyRise[bucket] ?? 0) + 1;
        }
      });
    }
  };

  for (let dayIndex = 0; dayIndex < input.days; dayIndex += 1) {
    /** Dishes per cuisine in the finished days and, while choosing, in this one. */
    const counts = cuisineCounts(days.flatMap((day) => day.items), cuisines);
    /** The cuisine each meal of the day was given; null = none had a usable dish. */
    const given: Array<string | null> = [];
    const usedBefore = cuisines.length > 0 ? used.clone() : used;
    let items: PlannedItem[] = layout.map((spec) => {
      const scored = scoredBySlot[spec.position];
      const slotTarget = slotTargetCalories(input.targetDailyCalories, spec);
      let pick: ScoredCandidate | undefined;
      given[spec.position] = null;
      const kept = input.locked?.[dayIndex]?.find((item) => item.position === spec.position);
      if (kept) {
        for (const cuisine of matchedCuisines(kept.recipe, cuisines)) counts.set(cuisine, counts.get(cuisine)! + 1);
        return {
          position: spec.position,
          slot: spec.slot,
          targetCalories: slotTarget,
          score: round4(scored.find((candidate) => candidate.recipe.id === kept.recipe.id)?.score ?? 0),
          recipe: kept.recipe,
          servings: kept.servings,
          locked: true,
        };
      }
      // Stable sort: equal counts keep the order in which the cuisines were chosen.
      for (const cuisine of [...cuisines].sort((a, b) => counts.get(a)! - counts.get(b)!)) {
        pick = scored.find(
          (candidate) =>
            candidate.recipe.cuisines?.includes(cuisine) &&
            !used.blocks(candidate.recipe) &&
            usable(candidate.recipe, slotTarget),
        );
        if (pick) {
          given[spec.position] = cuisine;
          break;
        }
      }
      pick ??= scored.find((candidate) => !used.blocks(candidate.recipe));
      if (!pick) {
        throw new InsufficientCandidatesError(spec.slot, spec.position);
      }
      used.add(pick.recipe);
      for (const cuisine of matchedCuisines(pick.recipe, cuisines)) {
        counts.set(cuisine, counts.get(cuisine)! + 1);
      }
      return {
        position: spec.position,
        slot: spec.slot,
        targetCalories: slotTargetCalories(input.targetDailyCalories, spec),
        score: round4(pick.score),
        recipe: pick.recipe,
        servings: 1,
      };
    });

    const meals = given.filter((cuisine) => cuisine !== null).length;
    if (meals === 0) {
      finish(items, used);
    } else {
      const start = items;
      let best: { items: PlannedItem[]; used: UsedRecipes; penalty: number } | null = null;
      const tries = Array.from({ length: meals + 1 }, (_, leaving) =>
        [false, true].map((anyScore) => ({ leaving, anyScore }))).flat();
      for (const { leaving, anyScore } of tries) {
        const trial = { items: start.slice(), used: used.clone() };
        const left = (index: number, recipe: RecipeSummary) =>
          given[index] !== null && !recipe.cuisines?.includes(given[index]!);
        finish(trial.items, trial.used, (index, recipe) => {
          if (given[index] !== null && !left(index, recipe)) {
            return anyScore && usable(recipe, start[index].targetCalories) ? 'any-score' : 'yes';
          }
          if (given[index] === null) return 'yes';
          const others = trial.items.filter((item, i) => i !== index && left(i, item.recipe)).length;
          return others < leaving ? 'yes' : 'no';
        });
        const penalty = targetPenalty(
          trial.items.map(itemAsEaten), input.targetDailyCalories, input.nutritionTargets);
        if (!best || penalty < best.penalty - 1e-9) best = { ...trial, penalty };
        if (penalty === 0) break;
      }
      if (best!.penalty > 0) {
        // Last try: the day as it would be planned without cuisines.
        const trial = { items: start.slice(), used: usedBefore };
        for (const spec of layout) {
          if (start[spec.position].locked) continue;
          const pick = scoredBySlot[spec.position].find((c) => !trial.used.blocks(c.recipe));
          if (!pick) throw new InsufficientCandidatesError(spec.slot, spec.position);
          trial.used.add(pick.recipe);
          trial.items[spec.position] = {
            ...start[spec.position], recipe: pick.recipe, score: round4(pick.score),
          };
        }
        finish(trial.items, trial.used);
        const penalty = targetPenalty(
          trial.items.map(itemAsEaten), input.targetDailyCalories, input.nutritionTargets);
        if (penalty < best!.penalty - 1e-9) best = { ...trial, penalty };
      }
      items = best!.items;
      used = best!.used;
      addCuisineDishes(items, days.flatMap((day) => day.items));
    }
    days.push(
      summarizeDay(dayIndex, input.targetDailyCalories, items, input.nutritionTargets),
    );
  }
  const goals = input.micronutrientGoals;
  if (!goals) return days;
  // After every day is planned: a dish taken here would otherwise change the
  // candidates, and so the targets, of the days after it (dev seed 20261227).
  return days.map((day) => {
    addMicronutrientDishes(day.items, goals);
    return summarizeDay(day.dayIndex, input.targetDailyCalories, day.items, input.nutritionTargets);
  });
}

function cuisineCounts(items: PlannedItem[], cuisines: string[]): Map<string, number> {
  return new Map(cuisines.map((cuisine) => [
    cuisine, items.filter((item) => item.recipe.cuisines?.includes(cuisine)).length,
  ]));
}

/**
 * Whether the item at `index` may become `recipe` (step 6); absent = 'yes'.
 * 'any-score' = a usable dish of the cuisine of this meal: MAX_SCORE_DROP_FOR_BALANCE
 * does not apply, or a small cuisine could not be balanced within itself.
 */
type SwapRule = (index: number, recipe: RecipeSummary & { calories: number }) => 'yes' | 'any-score' | 'no';

function swapItem(
  items: PlannedItem[],
  index: number,
  candidate: ScoredCandidate,
  used: UsedRecipes,
): void {
  used.delete(items[index].recipe);
  used.add(candidate.recipe);
  items[index] = {
    ...items[index],
    score: round4(candidate.score),
    recipe: candidate.recipe,
  };
}

/** Local search that swaps single items to bring the day total closer. */
function balanceDay(
  items: PlannedItem[],
  scoredBySlot: ScoredCandidate[][],
  used: UsedRecipes,
  target: number,
  allowed?: SwapRule,
): void {
  for (let step = 0; step < MAX_BALANCE_STEPS; step += 1) {
    // Only kept dishes have a portion other than 1 here (ch.125).
    const total = items.reduce((sum, item) => sum + (itemAsEaten(item).calories ?? 0), 0);
    const deviation = Math.abs(total - target);
    if (deviation <= target * DAILY_TOLERANCE) return;

    let best: { index: number; candidate: ScoredCandidate; deviation: number } | null =
      null;
    items.forEach((item, index) => {
      if (item.locked) return;
      const current = item.recipe.calories ?? 0;
      for (const candidate of scoredBySlot[item.position]) {
        if (used.blocks(candidate.recipe, item.recipe)) continue;
        const tooLow = candidate.score < item.score - MAX_SCORE_DROP_FOR_BALANCE;
        if (tooLow && !allowed) break;
        const rule = allowed?.(index, candidate.recipe) ?? 'yes';
        if (rule === 'no' || (tooLow && rule !== 'any-score')) continue;
        const newDeviation = Math.abs(total - current + candidate.recipe.calories - target);
        if (newDeviation < (best?.deviation ?? deviation)) {
          best = { index, candidate, deviation: newDeviation };
        }
      }
    });
    if (!best) return;
    const { index, candidate } = best as { index: number; candidate: ScoredCandidate };
    swapItem(items, index, candidate, used);
  }
}

/** Local search on calories + macro ranges + saturated fat/sodium limits. */
function balanceDayNutrition(
  items: PlannedItem[],
  scoredBySlot: ScoredCandidate[][],
  used: UsedRecipes,
  target: number,
  targets: NutritionTargets,
  allowed?: SwapRule,
): void {
  for (let step = 0; step < MAX_NUTRITION_BALANCE_STEPS; step += 1) {
    const recipes = items.map(itemAsEaten);
    const current = dayPenalty(recipes, target, targets);
    if (current === 0) return;

    let best: { index: number; candidate: ScoredCandidate; penalty: number } | null = null;
    items.forEach((item, index) => {
      if (item.locked) return;
      for (const candidate of scoredBySlot[item.position]) {
        if (used.blocks(candidate.recipe, item.recipe)) continue;
        const tooLow = candidate.score < item.score - MAX_SCORE_DROP_FOR_BALANCE;
        if (tooLow && !allowed) break;
        const rule = allowed?.(index, candidate.recipe) ?? 'yes';
        if (rule === 'no' || (tooLow && rule !== 'any-score')) continue;
        const trial = recipes.slice();
        trial[index] = candidate.recipe;
        const penalty = dayPenalty(trial, target, targets);
        if (penalty < (best?.penalty ?? current) - 1e-9) {
          best = { index, candidate, penalty };
        }
      }
    });
    if (!best) return;
    const { index, candidate } = best as { index: number; candidate: ScoredCandidate };
    swapItem(items, index, candidate, used);
  }
}

/** Target penalty of the day as eaten: dayPenalty, or calorieTerm without targets. */
export function targetPenalty(
  eaten: RecipeSummary[], target: number, targets: NutritionTargets | undefined,
): number {
  const total = eaten.reduce((sum, r) => sum + (r.calories ?? 0), 0);
  return targets ? dayPenalty(eaten, target, targets) : calorieTerm(total, target);
}

/** Portion objective of step 5 for the day as eaten. */
export function servingObjective(
  eaten: RecipeSummary[],
  servings: number[],
  target: number,
  targets: NutritionTargets | undefined,
  tuning: ServingTuning,
): number {
  const total = eaten.reduce((sum, r) => sum + (r.calories ?? 0), 0);
  const steps = servings.reduce((sum, s) => sum + Math.abs(s - 1) / 0.5, 0);
  return (
    targetPenalty(eaten, target, targets) +
    tuning.closenessWeight * (Math.abs(total - target) / target) +
    tuning.servingCost * steps
  );
}

/** Step 5: single-item portion changes while the objective improves. */
function balanceServings(
  items: PlannedItem[],
  options: readonly number[],
  target: number,
  targets: NutritionTargets | undefined,
  tuning: ServingTuning,
  lockedServingsFree = false,
): void {
  for (let step = 0; step < MAX_SERVING_STEPS; step += 1) {
    const eaten = items.map(itemAsEaten);
    const servings = items.map((item) => item.servings);
    const current = servingObjective(eaten, servings, target, targets, tuning);
    const currentBase = targetPenalty(eaten, target, targets);
    let best: { index: number; servings: number; value: number } | null = null;
    items.forEach((item, index) => {
      if (item.locked && !lockedServingsFree) return;
      const kcal = item.recipe.calories ?? 0;
      for (const s of options) {
        if (s === item.servings || !servingAllowed(kcal, s, item.targetCalories)) continue;
        const trialEaten = eaten.slice();
        trialEaten[index] = scaleRecipe(item.recipe, s);
        // Never trade a target (macro range, limit, Ãƒâ€šÃ‚Â±DAILY_TOLERANCE calories) for closeness.
        if (tuning.strictTargets && targetPenalty(trialEaten, target, targets) > currentBase + 1e-9) continue;
        const trialServings = servings.slice();
        trialServings[index] = s;
        const value = servingObjective(trialEaten, trialServings, target, targets, tuning);
        if (value < (best?.value ?? current) - 1e-9) best = { index, servings: s, value };
      }
    });
    if (!best) return;
    const chosen = best as { index: number; servings: number };
    items[chosen.index] = { ...items[chosen.index], servings: chosen.servings };
  }
}

const PAIR_SEARCH_ROUNDS = 3;

/**
 * Ch.129: changes two dishes of the day at once (dish and portion) while the
 * day misses something. With a potassium limit the targets pull against each
 * other (fibre against potassium and protein), so changing one dish at a time
 * got stuck. Only for such plans: a dish may have any score here, which would
 * change every other plan. Among days that are equally good, the usual portion
 * and the higher score win.
 */
function searchPairs(
  items: PlannedItem[],
  scoredBySlot: ScoredCandidate[][],
  used: UsedRecipes,
  servingOptions: readonly number[],
  target: number,
  targets: NutritionTargets,
): void {
  interface Option { candidate: ScoredCandidate; servings: number; kcal: number; potassiumMg: number; n: Nutrients; cost: number }
  const maxMg = targets.potassiumMaxMg!;
  const option = (candidate: ScoredCandidate, servings: number): Option | null => {
    const eaten = scaleRecipe(candidate.recipe, servings);
    const n = sumNutrients([eaten]);
    const potassiumMg = potassiumOf(eaten);
    if (!n || potassiumMg === null || (checksFiber(targets) && typeof n.fiberG !== 'number')) return null;
    const cost = 0.01 * (1 - candidate.score) + 0.002 * (Math.abs(servings - 1) / 0.5);
    return { candidate, servings, kcal: eaten.calories ?? 0, potassiumMg, n, cost };
  };
  const penaltyNow = () => targetPenalty(items.map(itemAsEaten), target, targets);
  const free = items.flatMap((item, i) => (item.locked ? [] : [i]));
  const pairs = free.flatMap((a, i) => free.slice(i + 1).map((b) => [a, b] as const));
  for (let round = 0; round < PAIR_SEARCH_ROUNDS; round += 1) {
    let improved = false;
    for (const [a, b] of pairs) {
      const before = penaltyNow();
      if (before <= 1e-9) return;
      const rest = items.flatMap((item, i) => (i === a || i === b ? [] : [itemAsEaten(item)]));
      const fixed = sumNutrients(rest);
      if (!fixed || rest.some((recipe) => potassiumOf(recipe) === null)) return;
      const fixedKcal = rest.reduce((sum, recipe) => sum + (recipe.calories ?? 0), 0);
      const fixedMg = rest.reduce((sum, recipe) => sum + potassiumOf(recipe)!, 0);
      const options = [a, b].map((i) => scoredBySlot[items[i].position].flatMap((candidate) => {
        // The two dishes being changed are free again.
        if (used.blocks(candidate.recipe, items[i].recipe) && candidate.recipe.id !== items[a].recipe.id && candidate.recipe.id !== items[b].recipe.id) return [];
        return servingOptions.flatMap((s) =>
          (servingAllowed(candidate.recipe.calories, s, items[i].targetCalories) ? option(candidate, s) ?? [] : []));
      }));
      // Only days with the right calories: the portions of `b` are in order of kcal, so most are skipped.
      const [first, second] = [options[0], options[1].sort((x, y) => x.kcal - y.kcal)];
      const least = target * (1 - DAILY_TOLERANCE) - fixedKcal;
      const most = target * (1 + DAILY_TOLERANCE) - fixedKcal;
      const total: Nutrients = { ...fixed };
      let best: { x: Option; y: Option; value: number } | null = null;
      for (const x of first) {
        let low = 0;
        for (let high = second.length; low < high;) {
          const middle = (low + high) >> 1;
          if (second[middle].kcal < least - x.kcal) low = middle + 1;
          else high = middle;
        }
        for (; low < second.length && second[low].kcal <= most - x.kcal; low += 1) {
          const y = second[low];
          for (const key of PLANNER_NUTRIENTS) total[key] = fixed[key] + x.n[key] + y.n[key];
          total.fiberG = typeof fixed.fiberG === 'number' && typeof x.n.fiberG === 'number' && typeof y.n.fiberG === 'number'
            ? fixed.fiberG + x.n.fiberG + y.n.fiberG : null;
          const mg = fixedMg + x.potassiumMg + y.potassiumMg;
          const penalty = nutritionPenalty(total, targets) + POTASSIUM_WEIGHT * Math.max(0, mg - maxMg) / maxMg;
          if (penalty >= before - 1e-9) continue;
          const value = penalty + (penalty > 0 ? 1 : 0) + x.cost + y.cost;
          if (value >= (best?.value ?? Infinity)) continue;
          if (recipeNameKey(x.candidate.recipe.name) === recipeNameKey(y.candidate.recipe.name)) continue;
          best = { x, y, value };
        }
      }
      if (!best) continue;
      improved = true;
      [a, b].forEach((i) => used.delete(items[i].recipe));
      ([[a, best.x], [b, best.y]] as const).forEach(([i, { candidate, servings }]) => {
        used.add(candidate.recipe);
        items[i] = { ...items[i], recipe: candidate.recipe, score: round4(candidate.score), servings };
      });
    }
    if (!improved) return;
  }
}

/** The rest of the day and its targets, for a nutrition-aware swap. */
export interface ReplacementContext {
  /** Other items of the day as eaten (scaled by their servings). */
  otherRecipes: RecipeSummary[];
  targets: NutritionTargets;
}

/** Portion choice for a replacement (chapter 52). */
export interface ReplacementServings {
  options: readonly number[];
  /** Servings of the other items of the day (for the portion cost). */
  otherServings: number[];
  tuning?: ServingTuning;
}

/** Weight of the candidate score when the day penalty decides (tie-break only). */
const SWAP_SCORE_TIE_BREAK = 0.01;

/**
 * Choose a replacement for one plan item among unused candidates.
 * With nutrition targets (context given): minimize the same day penalty the
 * planner uses (calories outside Ãƒâ€šÃ‚Â±DAILY_TOLERANCE + macro/limit penalty), the candidate
 * score only breaking near-ties. Without targets (custom-calorie plans):
 * keep the day total closest to target, minus 0.5 ÃƒÆ’Ã¢â‚¬â€ candidate score.
 */
export function chooseReplacement(
  candidates: RecipeSummary[],
  slotTarget: number,
  otherItemsCalories: number,
  dailyTarget: number,
  excluded: ReadonlySet<number>,
  context?: ReplacementContext,
  /** Names already in the plan (incl. the replaced item); compared by recipeNameKey. */
  excludedNames: Iterable<string> = [],
  /** When given, the replacement may also take another portion (chapter 52). */
  servingChoice?: ReplacementServings,
): { recipe: RecipeSummary; score: number; servings: number } | null {
  const names = new Set([...excludedNames].map(recipeNameKey).filter(Boolean));
  const scored = scoreCandidates(candidates, slotTarget).filter(
    (candidate) =>
      !excluded.has(candidate.recipe.id) && !names.has(recipeNameKey(candidate.recipe.name)),
  );
  if (scored.length === 0) return null;
  const objective = context
    ? (candidate: ScoredCandidate) =>
        dayPenalty([...context.otherRecipes, candidate.recipe], dailyTarget, context.targets) -
        SWAP_SCORE_TIE_BREAK * candidate.score
    : (candidate: ScoredCandidate) =>
        Math.abs(otherItemsCalories + candidate.recipe.calories - dailyTarget) /
          dailyTarget -
        0.5 * candidate.score;
  if (!servingChoice || !servingChoice.options.some((s) => s !== 1)) {
    const best = scored.reduce((a, b) => (objective(b) < objective(a) ? b : a));
    return { recipe: best.recipe, score: round4(best.score), servings: 1 };
  }
  // With portions: same tie-breaks, the portion objective of step 5 decides.
  const tuning = servingChoice.tuning ?? DEFAULT_SERVING_TUNING;
  const others = context?.otherRecipes ?? [];
  const otherKcal = context
    ? others.reduce((sum, r) => sum + (r.calories ?? 0), 0)
    : otherItemsCalories;
  const scoreWeight = context ? SWAP_SCORE_TIE_BREAK : 0.5;
  let best: { candidate: ScoredCandidate; servings: number; value: number } | null = null;
  for (const candidate of scored) {
    for (const s of servingChoice.options) {
      if (!servingAllowed(candidate.recipe.calories, s, slotTarget)) continue;
      const eaten = scaleRecipe(candidate.recipe, s);
      const servings = [...servingChoice.otherServings, s];
      const value =
        (context
          ? servingObjective([...others, eaten], servings, dailyTarget, context.targets, tuning)
          : servingObjective(
              [{ calories: otherKcal } as RecipeSummary, eaten],
              servings,
              dailyTarget,
              undefined,
              tuning,
            )) - scoreWeight * candidate.score;
      if (!best || value < best.value - 1e-12) best = { candidate, servings: s, value };
    }
  }
  if (!best) return null;
  return { recipe: best.candidate.recipe, score: round4(best.candidate.score), servings: best.servings };
}

/** Ch.121: dishes listed for "Choose own dish" (measured: choose_dish_count_ch121.json). */
export const REPLACEMENT_CHOICES_MAX = 10;

export interface ReplacementChoice {
  recipe: RecipeSummary;
  score: number;
  servings: number;
  /** Target penalty of the day with this dish (0: every target met). */
  penalty: number;
}

/**
 * Ch.121 (user request): every dish the person may pick for one item. A dish
 * is listed with the portion chooseReplacement would give it, and only when
 * the day with it is no further from its targets than now: on a day that
 * meets every target (penaltyNow 0) the day must still meet them all; on a day
 * already off target it must not get worse. Targets are never loosened.
 * Order: dishes of the preferred cuisine groups first (in group order), then
 * the lowest day penalty, then the candidate score. One dish per name.
 */
export function replacementChoices(
  candidates: RecipeSummary[],
  slotTarget: number,
  otherItemsCalories: number,
  dailyTarget: number,
  excluded: ReadonlySet<number>,
  context: ReplacementContext | undefined,
  excludedNames: Iterable<string>,
  servingChoice: ReplacementServings | undefined,
  options: {
    penaltyNow: number;
    cuisineGroups?: readonly (readonly string[])[];
    limit?: number;
    /** Ch.122: among dishes of the same cuisine group that all keep the targets, more points first. */
    points?: (recipe: RecipeSummary) => number;
  },
): ReplacementChoice[] {
  const names = [...excludedNames];
  const allowed = Math.max(0, options.penaltyNow) + 1e-9;
  const groups = options.cuisineGroups ?? [];
  const rank = (recipe: RecipeSummary) => {
    const index = groups.findIndex((cuisines) => matchedCuisines(recipe, cuisines).length > 0);
    return index === -1 ? groups.length : index;
  };
  const fitting: Array<ReplacementChoice & { rank: number }> = [];
  for (const candidate of candidates) {
    const choice = chooseReplacement(
      [candidate], slotTarget, otherItemsCalories, dailyTarget, excluded, context, names, servingChoice,
    );
    if (!choice) continue;
    const eaten = scaleRecipe(choice.recipe, choice.servings);
    const penalty = context
      ? targetPenalty([...context.otherRecipes, eaten], dailyTarget, context.targets)
      : calorieTerm(otherItemsCalories + (eaten.calories ?? 0), dailyTarget);
    if (penalty > allowed) continue;
    fitting.push({ ...choice, penalty, rank: rank(candidate) });
  }
  const points = options.points ?? (() => 0);
  // Penalties of 1e-9 and below all mean "every target met".
  const missed = (choice: ReplacementChoice) => (choice.penalty <= 1e-9 ? 0 : choice.penalty);
  fitting.sort((a, b) => a.rank - b.rank || missed(a) - missed(b) || points(b.recipe) - points(a.recipe)
    || a.penalty - b.penalty || b.score - a.score);
  const seen = new Set<string>();
  const list: ReplacementChoice[] = [];
  for (const { rank: _rank, ...choice } of fitting) {
    const key = recipeNameKey(choice.recipe.name);
    if (key && seen.has(key)) continue;
    seen.add(key);
    list.push(choice);
    if (options.limit !== undefined && list.length >= options.limit) break;
  }
  return list;
}

/**
 * A replacement of one of the preferred groups, tried in order (chapter 83):
 * the first whose day is no further from its targets than with the best dish
 * of the whole pool. So a cuisine never costs a target.
 */
export function chooseWithinCuisines<T>(
  pool: RecipeSummary[],
  groups: readonly (readonly string[])[],
  choose: (candidates: RecipeSummary[]) => T | null,
  penalty: (choice: T) => number,
): T | null {
  const best = choose(pool);
  if (!best) return null;
  const limit = penalty(best) + 1e-9;
  for (const cuisines of groups) {
    const matching = pool.filter((recipe) => matchedCuisines(recipe, cuisines).length > 0);
    const choice = matching.length > 0 ? choose(matching) : null;
    if (choice && penalty(choice) <= limit) return choice;
  }
  return best;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * ch.107 (user choice): a new account plan avoids the dishes of the account's
 * latest plan, by recipe id and by normalised name (the catalogue holds
 * copies of one dish under several ids). Guests are not affected.
 */
export interface PreviousDishes {
  ids: ReadonlySet<number>;
  names: ReadonlySet<string>;
}

export function previousDishes(
  items: ReadonlyArray<{ recipeId: number; recipeName: string | null }>,
): PreviousDishes {
  return {
    ids: new Set(items.map((item) => item.recipeId)),
    names: new Set(items.map((item) => recipeNameKey(item.recipeName)).filter((key) => key !== '')),
  };
}

export function withoutPreviousDishes(
  recipes: RecipeSummary[],
  previous: PreviousDishes,
): RecipeSummary[] {
  return recipes.filter(
    (recipe) => !previous.ids.has(recipe.id) && !previous.names.has(recipeNameKey(recipe.name)),
  );
}

/**
 * Candidate lists of one meal slot, from the narrowest to the widest:
 * without the previous plan's dishes, then with them (ch.107 fallback), then
 * without meal-category restrictions (the retry kept from before ch.107).
 */
export type CandidateMode = 'avoid-previous' | 'strict' | 'relaxed';

const NEXT_MODE: Record<CandidateMode, CandidateMode | null> = {
  'avoid-previous': 'strict',
  strict: 'relaxed',
  relaxed: null,
};

/**
 * Builds a plan, widening the candidates of one slot at a time when the
 * planner runs out of dishes for it. Throws the planner's
 * InsufficientCandidatesError when a slot already has the widest list.
 */
export async function planWithFallbacks(
  positions: number,
  avoidPrevious: boolean,
  fetchSlot: (position: number, mode: CandidateMode) => Promise<RecipeSummary[]>,
  build: (candidates: RecipeSummary[][]) => PlannedDay[],
): Promise<{ days: PlannedDay[]; modes: CandidateMode[] }> {
  const modes: CandidateMode[] = Array.from(
    { length: positions },
    () => (avoidPrevious ? 'avoid-previous' : 'strict'),
  );
  const candidates = await Promise.all(modes.map((mode, position) => fetchSlot(position, mode)));
  for (;;) {
    try {
      return { days: build(candidates), modes };
    } catch (error) {
      if (!(error instanceof InsufficientCandidatesError)) throw error;
      const next = NEXT_MODE[modes[error.position]];
      if (next === null) throw error;
      modes[error.position] = next;
      candidates[error.position] = await fetchSlot(error.position, next);
    }
  }
}

// How many latest plans a new plan avoids: FREE_PLANS_AVOIDED / PREMIUM_PLANS_AVOIDED (subscriptions.ts, ch.107/ch.145).

/**
 * A day meets every target as the planner sees it: calories within the daily
 * tolerance and every nutrient target, fibre counting as missed when a dish
 * has no published fibre (as in the held-out scoring).
 */
export function dayMeetsTargets(day: PlannedDay, targets: NutritionTargets | undefined): boolean {
  if (!day.withinTolerance) return false;
  if (!targets) return true;
  const n = sumNutrients(day.items.map(itemAsEaten));
  if (!n) return false;
  if (checksFiber(targets) && typeof n.fiberG !== 'number') return false;
  return offTargets(n, targets).length === 0;
}

/**
 * ch.107 target guard (user choice): a day of the plan that avoids the
 * previous dishes is replaced by the same day of the plan built without
 * avoiding them, when only the latter meets every target and none of its
 * dishes (by id or normalised name) is already elsewhere in the plan.
 */
export function keepTargetDays(
  avoiding: PlannedDay[],
  plain: PlannedDay[],
  targets: NutritionTargets | undefined,
): { days: PlannedDay[]; replacedDays: number[] } {
  const days = [...avoiding];
  const replacedDays: number[] = [];
  for (let i = 0; i < days.length; i += 1) {
    if (dayMeetsTargets(days[i], targets) || !plain[i] || !dayMeetsTargets(plain[i], targets)) continue;
    const elsewhere = days.flatMap((day, k) => (k === i ? [] : day.items));
    const ids = new Set(elsewhere.map((item) => item.recipe.id));
    const names = new Set(elsewhere.map((item) => recipeNameKey(item.recipe.name)));
    if (plain[i].items.some((item) => ids.has(item.recipe.id) || names.has(recipeNameKey(item.recipe.name)))) continue;
    days[i] = plain[i];
    replacedDays.push(i);
  }
  return { days, replacedDays };
}

/**
 * Ch.118 (user choice): the same plan built only from candidates WITH an
 * estimate (a meal with none uses its micronutrient-rich ones), leaving out
 * the dishes of the usual plan so its days can be taken without repeats.
 * null when the candidates are too few.
 */
export function buildKnownPlan(input: PlanInput, usual: PlannedDay[]): PlannedDay[] | null {
  const rich = input.micronutrientCandidates;
  const candidates = input.candidates.map((list, position) => {
    const known = list.filter(hasMicronutrients);
    return known.length > 0 ? known : (rich?.[position] ?? []).filter(hasMicronutrients);
  });
  if (candidates.some((list) => list.length === 0)) return null;
  try {
    return buildMealPlan({
      ...input,
      candidates,
      excludedRecipeIds: new Set([
        ...(input.excludedRecipeIds ?? []),
        ...usual.flatMap((day) => day.items.map((item) => item.recipe.id)),
      ]),
    });
  } catch (error) {
    if (error instanceof InsufficientCandidatesError) return null;
    throw error;
  }
}

/** Ch.118: why a day of the plan with estimates was not taken. */
export interface MergeKnownStats {
  daysTaken: number;
  rejected: { notMoreKnown: number; cuisine: number; duplicate: number; targets: number };
}

/**
 * Ch.118: how the finished day is checked. `meets` = the day, with whatever
 * is added after planning (side foods), meets every target and ±5 %;
 * `accept` records the day kept (side foods used), in day order.
 */
export interface KnownDayCheck {
  meets: (day: PlannedDay) => boolean;
  accept: (day: PlannedDay) => void;
}

/**
 * Ch.118 (user choice, like keepTargetDays of ch.107): day by day, the day of
 * the plan with estimates replaces the usual one when it has more dishes with
 * an estimate, at least as many dishes of the chosen cuisines (as step 7
 * keeps them), none of its dishes (id or normalised name) is elsewhere in the
 * plan, and the finished day meets every target (check.meets). Otherwise the
 * usual day stays, so no target is traded for vitamins and minerals.
 */
export function mergeKnownDays(
  usual: PlannedDay[],
  known: PlannedDay[] | null,
  check: KnownDayCheck,
  stats?: MergeKnownStats,
  cuisines: readonly string[] = [],
): PlannedDay[] {
  const days = [...usual];
  const count = (day: PlannedDay) => day.items.filter((item) => hasMicronutrients(item.recipe)).length;
  const ofCuisines = (day: PlannedDay) =>
    day.items.filter((item) => matchedCuisines(item.recipe, cuisines).length > 0).length;
  for (let i = 0; i < days.length; i += 1) {
    const candidate = known?.[i];
    if (!candidate || count(candidate) <= count(days[i])) {
      if (stats) stats.rejected.notMoreKnown += 1;
    } else if (ofCuisines(candidate) < ofCuisines(days[i])) {
      if (stats) stats.rejected.cuisine += 1;
    } else {
      const elsewhere = days.flatMap((day, k) => (k === i ? [] : day.items));
      const ids = new Set(elsewhere.map((item) => item.recipe.id));
      const names = new Set(elsewhere.map((item) => recipeNameKey(item.recipe.name)));
      if (candidate.items.some((item) => ids.has(item.recipe.id) || names.has(recipeNameKey(item.recipe.name)))) {
        if (stats) stats.rejected.duplicate += 1;
      } else if (!check.meets(candidate)) {
        if (stats) stats.rejected.targets += 1;
      } else {
        days[i] = candidate;
        if (stats) stats.daysTaken += 1;
      }
    }
    check.accept(days[i]);
  }
  return days;
}

/**
 * Ch.122: the dish with the most points among those that stay in the cuisine
 * group of `chosen` and leave the day no further from its targets than it.
 */
export function preferPointsReplacement<T extends { recipe: RecipeSummary }>(
  pool: RecipeSummary[],
  chosen: T,
  points: (recipe: RecipeSummary) => number,
  groups: readonly (readonly string[])[],
  choose: (candidates: RecipeSummary[]) => T | null,
  penalty: (choice: T) => number,
): T {
  const limit = penalty(chosen) + 1e-9;
  const group = groups.find((cuisines) => matchedCuisines(chosen.recipe, cuisines).length > 0);
  const now = points(chosen.recipe);
  const better = pool
    .map((recipe) => ({ recipe, value: points(recipe) }))
    .filter(({ recipe, value }) => value > now && (!group || matchedCuisines(recipe, group).length > 0));
  for (const value of [...new Set(better.map((entry) => entry.value))].sort((a, b) => b - a)) {
    const choice = choose(better.filter((entry) => entry.value === value).map((entry) => entry.recipe));
    if (choice && penalty(choice) <= limit) return choice;
  }
  return chosen;
}

/**
 * Step 8 (ch.122, off unless the person chose a blood type): the foods of the
 * "blood type diet" lists. There is no evidence for these diets (see
 * blood-type-foods.ts), so this runs last and may cost nothing: a dish is
 * swapped only when the day gains points and
 *   - its target penalty does not rise, no target it meets is missed and a day
 *     shown within the tolerance stays so (as step 7);
 *   - the micronutrient shortfall does not rise and no dish with an estimate
 *     is lost;
 *   - each favourite cuisine the dish stood for is kept;
 *   - the candidate score drops by at most MAX_SCORE_DROP_FOR_BALANCE from the
 *     dish of the earlier steps;
 *   - a finished day (side foods included) that met every target still does;
 *   - no known amount goes above an upper limit of `upperLimits`.
 * Health conditions (ch.122) use the same step for iron, calcium, vitamin D and
 * sugar (condition-points.ts), counted before the blood type points.
 * `points` scores one dish (bloodTypePoints). Returns new days; `check` must
 * be a fresh one, because it counts the side foods used per plan.
 */
export function preferPointsDishes(
  input: PlanInput,
  planned: PlannedDay[],
  points: (recipe: RecipeSummary) => number,
  check: KnownDayCheck,
  upperLimits?: Partial<Record<EstimatedMicronutrient, number>>,
): PlannedDay[] {
  const daily = input.targetDailyCalories;
  const targets = input.nutritionTargets;
  const goals = input.micronutrientGoals;
  const cuisines = [...new Set(input.cuisines ?? [])];
  const scored = slotLayout(input.mealsPerDay).map((spec) =>
    scoreCandidates(
      input.candidates[spec.position], slotTargetCalories(daily, spec), input.preferredRecipeIds ?? new Set(),
    ).map((candidate) => ({ ...candidate, points: points(candidate.recipe) })),
  );
  const used = new UsedRecipes(new Set<number>(input.excludedRecipeIds ?? []));
  markLocked(input, used);
  for (const day of planned) for (const item of day.items) used.add(item.recipe);
  return planned.map((original) => {
    let day = original;
    const onTarget = check.meets(original);
    // Scores of another candidate list (days with estimates, ch.118) are taken in this one, as in step 7.
    const floors = original.items.map((item) =>
      (scored[item.position].find((c) => c.recipe.id === item.recipe.id)?.score ?? item.score)
        - MAX_SCORE_DROP_FOR_BALANCE);
    const kept = original.items.map((item) => matchedCuisines(item.recipe, cuisines));
    // Points rise with every swap, so this ends; the cap bounds the time.
    for (let step = 0; step < original.items.length * 2; step += 1) {
      const eaten = day.items.map(itemAsEaten);
      const limit = targetPenalty(eaten, daily, targets) + 1e-9;
      const shownOk = shownWithinTolerance(eaten, daily);
      const shortfall = goals ? micronutrientShortfall(eaten, goals) : 0;
      const options: Array<{ index: number; item: PlannedItem; gain: number; penalty: number }> = [];
      day.items.forEach((item, index) => {
        if (item.locked) return;
        const now = points(item.recipe);
        for (const candidate of scored[item.position]) {
          const { recipe } = candidate;
          if (candidate.score < floors[index]) break;
          if (candidate.points <= now || used.blocks(recipe, item.recipe)) continue;
          if (hasMicronutrients(item.recipe) && !hasMicronutrients(recipe)) continue;
          if (!kept[index].every((cuisine) => recipe.cuisines?.includes(cuisine))) continue;
          for (const s of input.servingOptions ?? [1]) {
            if (!servingAllowed(recipe.calories, s, item.targetCalories)) continue;
            const changed = { ...item, recipe, score: round4(candidate.score), servings: s };
            const trial = eaten.slice();
            trial[index] = itemAsEaten(changed);
            const penalty = targetPenalty(trial, daily, targets);
            if (penalty > limit) continue;
            if (shownOk && !shownWithinTolerance(trial, daily)) continue;
            if (missesNewTarget(eaten, trial, targets)) continue;
            if (goals && micronutrientShortfall(trial, goals) > shortfall + 1e-9) continue;
            if (upperLimits && passesUpperLimit(eaten, trial, upperLimits)) continue;
            options.push({ index, item: changed, gain: candidate.points - now, penalty });
          }
        }
      });
      // Most points first, then the best planner score; the side foods decide last (slow).
      options.sort((a, b) => b.gain - a.gain || b.item.score - a.item.score || a.penalty - b.penalty);
      let next: PlannedDay | null = null;
      for (const option of options) {
        const items = day.items.slice();
        items[option.index] = option.item;
        const trial = summarizeDay(day.dayIndex, daily, items, targets);
        if (onTarget && !check.meets(trial)) continue;
        used.delete(day.items[option.index].recipe);
        used.add(option.item.recipe);
        next = trial;
        break;
      }
      if (!next) break;
      day = next;
    }
    check.accept(day);
    return day;
  });
}

/** Ch.118 check for a plan without side foods: the day itself, as shown. */
export function plainDayCheck(targets: NutritionTargets | undefined): KnownDayCheck {
  return { meets: (day) => day.withinTolerance && dayMeetsTargets(day, targets), accept: () => undefined };
}

/**
 * The plan of the service (ch.107): avoid the previous dishes; when a day
 * then misses a target, build the plan once more without avoiding them and
 * keep that day where it meets every target (keepTargetDays).
 */
export async function planAvoidingPrevious(
  positions: number,
  avoidPrevious: boolean,
  fetchSlot: (position: number, mode: CandidateMode) => Promise<RecipeSummary[]>,
  build: (candidates: RecipeSummary[][]) => PlannedDay[],
  targets: NutritionTargets | undefined,
): Promise<{ days: PlannedDay[]; modes: CandidateMode[]; replacedDays: number[]; guardRan: boolean }> {
  const first = await planWithFallbacks(positions, avoidPrevious, fetchSlot, build);
  if (!avoidPrevious || first.days.every((day) => dayMeetsTargets(day, targets))) {
    return { ...first, replacedDays: [], guardRan: false };
  }
  let plain: { days: PlannedDay[] };
  try {
    plain = await planWithFallbacks(positions, false, fetchSlot, build);
  } catch (error) {
    if (error instanceof InsufficientCandidatesError) return { ...first, replacedDays: [], guardRan: true };
    throw error;
  }
  const kept = keepTargetDays(first.days, plain.days, targets);
  return { days: kept.days, modes: first.modes, replacedDays: kept.replacedDays, guardRan: true };
}
