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
 * Grams are estimated from Food.com %DV with the US FDA pre-2016 Daily
 * Values (fat 65 g, carbohydrate 300 g, protein 50 g, saturated fat 20 g,
 * sodium 2400 mg). Fitting kcal against the fat/carbohydrate/protein %DV of
 * the recipe data reproduces this reference best (median absolute error
 * 2.7 %, Report/report_assets/pdv_reference_check.json).
 */
import { MacroShares, RECIPE_CATEGORIES, RecipeCategory, RecipeSummary } from '../ml/ml.types';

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
          calories: g.calories * servings,
          proteinG: g.proteinG * servings,
          fatG: g.fatG * servings,
          carbohydrateG: g.carbohydrateG * servings,
          saturatedFatG: mul(g.saturatedFatG) ?? null,
          fiberG: mul(g.fiberG) ?? null,
          sugarG: mul(g.sugarG) ?? null,
          sodiumMg: mul(g.sodiumMg) ?? null,
          cholesterolMg: mul(g.cholesterolMg) ?? null,
        }
      : g,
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
}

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
}

/** One nutrient of a day outside the bounds the plan is checked against. */
export interface OffTarget {
  nutrient: 'protein' | 'fat' | 'carbohydrate' | 'saturatedFat' | 'sodium';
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
  /** Favourite cuisines (as in RecipeSummary.cuisines); see step 6. */
  cuisines?: readonly string[];
}

/** The chosen cuisines a recipe belongs to. */
export function matchedCuisines(recipe: RecipeSummary, cuisines: readonly string[]): string[] {
  return cuisines.filter((cuisine) => recipe.cuisines?.includes(cuisine));
}

/**
 * Same key as ML recommendation/dedup.normalized_name: lower case, non-ASCII
 * dropped, every run of non-alphanumerics -> one space, trimmed.
 */
export function recipeNameKey(name: string | null | undefined): string {
  if (typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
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

/** Sum of nutrients for a list of recipes; null if any recipe lacks data. */
export function sumNutrients(recipes: RecipeSummary[]): Nutrients | null {
  const total: Nutrients = {
    proteinG: 0,
    fatG: 0,
    carbohydrateG: 0,
    saturatedFatG: 0,
    sodiumMg: 0,
  };
  for (const recipe of recipes) {
    const nutrients = recipeNutrients(recipe);
    if (!nutrients) return null;
    for (const key of Object.keys(total) as Array<keyof Nutrients>) {
      total[key] += nutrients[key];
    }
  }
  return total;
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

/** Macro + limit penalty; 0 when every value is within its target. */
export function nutritionPenalty(n: Nutrients, targets: NutritionTargets): number {
  return (
    outside(n.proteinG, targets.proteinG, proteinBounds(targets).max) +
    outside(n.fatG, targets.fatG) +
    outside(n.carbohydrateG, targets.carbohydrateG) +
    Math.max(0, n.saturatedFatG - targets.saturatedFatMaxG) / targets.saturatedFatMaxG +
    Math.max(0, n.sodiumMg - targets.sodiumMaxMg) / targets.sodiumMaxMg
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
  const off: OffTarget[] = [];
  for (const [nutrient, value, min, max] of checks) {
    if (value < min) off.push({ nutrient, direction: 'below' });
    else if (value > max) off.push({ nutrient, direction: 'above' });
  }
  return off;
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

function calorieTerm(total: number, target: number): number {
  return Math.max(0, Math.abs(total - target) / target - DAILY_TOLERANCE);
}

/**
 * Larger than the penalty of any realistic day, so a day with fewer unchecked
 * dishes always wins; among equal counts the calories still decide.
 */
export const UNCHECKED_DISH_PENALTY = 1000;

/** Day objective used by the local search when targets are given. */
export function dayPenalty(
  recipes: RecipeSummary[],
  target: number,
  targets: NutritionTargets,
): number {
  const total = recipes.reduce((sum, r) => sum + (r.calories ?? 0), 0);
  const nutrients = sumNutrients(recipes);
  return (
    calorieTerm(total, target) +
    (nutrients
      ? nutritionPenalty(nutrients, targets)
      : UNCHECKED_DISH_PENALTY * recipes.filter((r) => !recipeNutrients(r)).length)
  );
}

function dayNutrition(
  recipes: RecipeSummary[],
  targets: NutritionTargets | undefined,
): DayNutrition | null {
  const n = sumNutrients(recipes);
  return n && summarizeNutrients(n, targets);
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
    withinTolerance: Math.abs(deviation) <= DAILY_TOLERANCE,
    estimatedProteinG,
    nutrition,
    items,
  };
}

export function buildMealPlan(input: PlanInput): PlannedDay[] {
  const layout = slotLayout(input.mealsPerDay);
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 7) {
    throw new RangeError('days must be from 1 to 7.');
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
      );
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
      if (matchedCuisines(item.recipe, cuisines).length > 0) return;
      const found = replacement(index);
      if (!found) return;
      used.delete(item.recipe);
      used.add(found.recipe);
      items[index] = found;
    });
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
  return days;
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
    const total = items.reduce((sum, item) => sum + (item.recipe.calories ?? 0), 0);
    const deviation = Math.abs(total - target);
    if (deviation <= target * DAILY_TOLERANCE) return;

    let best: { index: number; candidate: ScoredCandidate; deviation: number } | null =
      null;
    items.forEach((item, index) => {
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
    const recipes = items.map((item) => item.recipe);
    const current = dayPenalty(recipes, target, targets);
    if (current === 0) return;

    let best: { index: number; candidate: ScoredCandidate; penalty: number } | null = null;
    items.forEach((item, index) => {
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
): void {
  for (let step = 0; step < MAX_SERVING_STEPS; step += 1) {
    const eaten = items.map(itemAsEaten);
    const servings = items.map((item) => item.servings);
    const current = servingObjective(eaten, servings, target, targets, tuning);
    const currentBase = targetPenalty(eaten, target, targets);
    let best: { index: number; servings: number; value: number } | null = null;
    items.forEach((item, index) => {
      const kcal = item.recipe.calories ?? 0;
      for (const s of options) {
        if (s === item.servings || !servingAllowed(kcal, s, item.targetCalories)) continue;
        const trialEaten = eaten.slice();
        trialEaten[index] = scaleRecipe(item.recipe, s);
        // Never trade a target (macro range, limit, ±DAILY_TOLERANCE calories) for closeness.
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
 * planner uses (calories outside ±DAILY_TOLERANCE + macro/limit penalty), the candidate
 * score only breaking near-ties. Without targets (custom-calorie plans):
 * keep the day total closest to target, minus 0.5 × candidate score.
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
