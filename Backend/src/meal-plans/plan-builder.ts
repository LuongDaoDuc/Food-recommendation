import { EstimatedMicronutrient, MacroShares, PreferenceFilters, ProfileRecommendationRequest, RecipeSummary } from '../ml/ml.types';
import { HealthCondition } from '../nutrition/health-conditions';
import { RatingHistory, withoutBlockedNames } from '../recipes/ratings.service';
import { BloodType, bloodTypePoints } from './blood-type-foods';
import { conditionsLimitFoods, limitedFoods } from './condition-foods';
import { CONDITION_POINT_WEIGHT, conditionGoals, conditionPoints, conditionsPreferDishes } from './condition-points';
import {
  buildKnownPlan, buildMealPlan, CandidateMode, DAILY_TOLERANCE, InsufficientCandidatesError, itemAsEaten, KnownDayCheck, mergeKnownDays, type MicronutrientGoals, NutritionTargets,
  plainDayCheck, planAvoidingPrevious, PlanInput, PlannedDay, preferPointsDishes, PreviousDishes, RELAXED_CATEGORIES,
  recipeNameKey, SERVING_OPTIONS, SLOT_CATEGORIES, slotLayout, SlotSpec, slotTargetCalories, splitMicronutrientRich, targetPenalty, targetMacroShares,
  withoutPreviousDishes,
} from './meal-planner';
import {
  DayRank, dayPotassium, dayRank, isPerfectDay, POTASSIUM_DENSITY_STEPS, potassiumDensity, ranksBefore, withPotassiumLimit,
} from './potassium-limit';
import {
  chooseSideFoods, dishCalories, reserveTargets, type SideFood, sideDayCheck, type SideChoiceMemo, sideFoodRecipe, storeSideFoods, type StoredSideFood,
} from './side-foods';

const MACRO_CANDIDATES_PER_SLOT = 200;
/** Extra candidates per slot, shared by the favourite cuisines (ch.83); 7 days need at least 21 for 3 snacks a day. */
const CUISINE_CANDIDATES = 200;
const CUISINE_CANDIDATES_MIN = 25;
/** Ch.166: above this many days, days that miss a target are planned again (replanMissedDays). */
const LONG_PLAN_FROM_DAYS = 14;
/** Each round asks for dishes no earlier round used; a round that helps no day is the last. */
const REPLAN_ROUNDS = 4;
/** Ask the ML service to rank candidates by macro split (Report chapter 27). */
export const MACRO_AWARE_RETRIEVAL = true;

export interface CandidateSource {
  profileRecommendations(payload: ProfileRecommendationRequest): Promise<RecipeSummary[]>;
}

/** The ranked candidates of one meal; every list of dishes for a plan comes from here. */
export async function fetchCandidates(
  ml: CandidateSource,
  spec: SlotSpec,
  targetDailyCalories: number,
  filters: PreferenceFilters,
  options: {
    limit: number;
    exclude: number[];
    /** Ch.124: normalised names of the blocked recipes. */
    blockedNames: ReadonlySet<string>;
    relaxed: boolean;
    macroShares?: MacroShares;
    includeMicronutrients?: boolean;
    micronutrientRich?: { limit: number; needs: MicronutrientGoals };
    /** Ch.129: only dishes with a figure for potassium, at most this much. */
    maxPotassiumMgPer1000Kcal?: number;
    minFiberGPer1000Kcal?: number;
  },
): Promise<RecipeSummary[]> {
  const recipes = await ml.profileRecommendations({
    ...filters,
    targetMacroShares: options.macroShares,
    // Relaxed retries still exclude components (sauces, crusts, ...) and drinks.
    categories: options.relaxed ? RELAXED_CATEGORIES : SLOT_CATEGORIES[spec.slot],
    excludeRecipeIds: options.exclude.slice(0, 2000),
    targetCaloriesPerMeal: slotTargetCalories(targetDailyCalories, spec),
    strict: true,
    limit: options.limit,
    // Each cuisine gets its own candidates; a swap gets them too (ch.83).
    perCuisineLimit: filters.cuisines?.length
      ? Math.max(CUISINE_CANDIDATES_MIN, Math.floor(CUISINE_CANDIDATES / filters.cuisines.length))
      : undefined,
    ...(options.includeMicronutrients ? { includeMicronutrients: true } : {}),
    ...(options.micronutrientRich ? { micronutrientRich: options.micronutrientRich } : {}),
    ...(options.maxPotassiumMgPer1000Kcal ? { maxPotassiumMgPer1000Kcal: options.maxPotassiumMgPer1000Kcal } : {}),
    ...(options.minFiberGPer1000Kcal ? { minFiberGPer1000Kcal: options.minFiberGPer1000Kcal } : {}),
  });
  return withoutBlockedNames(recipes, options.blockedNames);
}

/**
 * Points a dish gets from the person's conditions and blood type (ch.122), or
 * null when neither prefers dishes. Blood type points only break ties.
 */
export function dishPoints(
  conditions: readonly HealthCondition[],
  bloodType: BloodType | null,
  context: Parameters<typeof conditionPoints>[2],
): ((recipe: RecipeSummary) => number) | null {
  const preferred = conditionsPreferDishes(conditions);
  if (!preferred && !bloodType) return null;
  return (recipe) =>
    (preferred ? CONDITION_POINT_WEIGHT * conditionPoints(recipe, conditions, context) : 0)
    + (bloodType ? bloodTypePoints(recipe.ingredients, bloodType) : 0);
}

/**
 * Ch.127: the plan is built first from the dishes without a food to limit
 * (gout, fatty liver). A day that then misses a target is taken from a plan of
 * all dishes, when that day meets every target (finished day, side foods
 * included) or at least lies closer to them: no target is traded for this.
 * `build` makes a whole plan; `fresh` gives a new check, as it counts side foods.
 */
export function buildWithoutLimitedFoods(
  input: PlanInput,
  conditions: readonly HealthCondition[],
  build: (input: PlanInput) => PlannedDay[],
  fresh: () => KnownDayCheck,
): PlannedDay[] {
  if (!conditionsLimitFoods(conditions)) return build(input);
  const tryBuild = (attempt: PlanInput): PlannedDay[] | null => {
    if (attempt.candidates.some((list) => list.length === 0)) return null;
    try {
      return build(attempt);
    } catch (error) {
      if (error instanceof InsufficientCandidatesError) return null;
      throw error;
    }
  };
  const without = (list: readonly RecipeSummary[]) =>
    list.filter((recipe) => limitedFoods(recipe.ingredients, conditions).length === 0);
  const first = tryBuild({
    ...input,
    candidates: input.candidates.map(without),
    micronutrientCandidates: input.micronutrientCandidates?.map(without),
  });
  if (!first) return build(input);
  const firstCheck = fresh();
  const missed = first.filter((day) => {
    const ok = firstCheck.meets(day);
    firstCheck.accept(day);
    return !ok;
  });
  if (missed.length === 0) return first;
  // Its dishes are left out, so days of the two plans can be mixed without repeats.
  const all = tryBuild({
    ...input,
    excludedRecipeIds: new Set([
      ...(input.excludedRecipeIds ?? []),
      ...first.flatMap((day) => day.items.filter((item) => !item.locked).map((item) => item.recipe.id)),
    ]),
  });
  if (!all) return first;
  const days = [...first];
  const penalty = (day: PlannedDay) =>
    targetPenalty(day.items.map(itemAsEaten), input.targetDailyCalories, input.nutritionTargets);
  for (const day of missed) {
    const i = first.indexOf(day);
    const other = all[i];
    const elsewhere = new Set(days.flatMap((d, k) => (k === i ? [] : d.items.map((item) => recipeNameKey(item.recipe.name)))));
    if (other.items.some((item) => elsewhere.has(recipeNameKey(item.recipe.name)))) continue;
    if (fresh().meets(other) || penalty(other) < penalty(day) - 1e-9) days[i] = other;
  }
  return days;
}

/** What every day of a plan is made for. */
export interface PlanBasis {
  dailyCalories: number;
  targets: NutritionTargets;
  mealsPerDay: number;
  filters: PreferenceFilters;
  history: RatingHistory;
  /** Recipes similar to the ones the person rated 4-5 stars. */
  preferred: ReadonlySet<number>;
  conditions: readonly HealthCondition[];
  bloodType: BloodType | null;
  sugarMaxG: number;
  /** Daily needs (DRI; conditionGoals raises some for a condition); undefined = the plan does not look at vitamins and minerals (PLAN_MICRONUTRIENTS=0). */
  goals: MicronutrientGoals | undefined;
  /** Needs the points of a condition are counted against (also without `goals`). */
  pointGoals: MicronutrientGoals | undefined;
  upperLimits: Partial<Record<EstimatedMicronutrient, number>>;
  /** Ch.129: the most potassium a day a doctor gave, mg; null or left out = none. */
  potassiumLimitMg?: number | null;
  /** Side foods that pass the filters; empty = the dishes have all the calories. */
  sideFoods: readonly SideFood[];
  /** Micronutrient-rich candidates per meal (ch.110). */
  richCandidates: number;
  /** ch.118: take days of a plan made from dishes with an estimate. */
  mergeKnown: boolean;
  adjustSideAlternatives: boolean;
}

export interface DaysToBuild {
  days: number;
  previous: PreviousDishes | null;
  /** Ch.125, see PlanInput. */
  locked?: ReadonlyArray<ReadonlyArray<{ position: number; recipe: RecipeSummary; servings: number }>>;
  lockedServingsFree?: boolean;
  usedElsewhere?: readonly RecipeSummary[];
  /** Days each side food is already on in the rest of the plan. */
  sideUsage?: ReadonlyMap<string, number>;
}

export interface BuiltDay {
  day: PlannedDay;
  /** null = this plan has no side foods. */
  sides: StoredSideFood[] | null;
}

/**
 * The days of a new plan, or (ch.125) the days of a plan made again around the
 * dishes that stay. `dayIndex` counts from 0 within these days. Throws
 * InsufficientCandidatesError when too few dishes pass the filters.
 */
export async function buildDays(ml: CandidateSource, basis: PlanBasis, request: DaysToBuild): Promise<BuiltDay[]> {
  const { dailyCalories, targets, filters, history, sideFoods } = basis;
  const limitMg = basis.potassiumLimitMg ?? null;
  const upperLimits = withPotassiumLimit(basis.upperLimits, limitMg, []);
  const goals = conditionGoals(basis.goals, basis.conditions);
  const { days, previous } = request;
  const layout = slotLayout(basis.mealsPerDay);
  // ch.111 (user decision): the dishes get 90 % of the calories and of every
  // target; side foods (USDA) fill the rest, chosen for the vitamins and
  // minerals the dishes lack. No side food fits the filters (or
  // PLAN_SIDE_FOODS=0): the dishes get everything, as in ch.110.
  const withSides = sideFoods.length > 0;
  const dishKcal = withSides ? dishCalories(dailyCalories) : dailyCalories;
  const dishTargets: NutritionTargets = {
    ...(withSides ? reserveTargets(targets) : targets),
    ...(limitMg === null ? {} : { potassiumMaxMg: Math.floor((limitMg * dishKcal) / dailyCalories) }),
  };
  // ch.110: extra trusted candidates rich in the person's vitamins and
  // minerals, so step 7 has more to choose from; 0 = as ch.109c.
  const richCount = goals === undefined ? 0 : basis.richCandidates;
  const excluded = [...history.disliked];
  const fetchSlot = (position: number, mode: CandidateMode, density?: number, leftOut: readonly number[] = []) => {
    const list = (minFiberGPer1000Kcal?: number) => fetchCandidates(ml, layout[position], dishKcal, filters, {
      // A larger pool gives the macro balancing more options. Macro-plan
      // experiment (Report/report_assets/macro_plan_experiment*.json), days
      // meeting every target out of 56: 42 -> 120 candidates/slot 17 -> 39; with
      // the goal protein shares (25 % loss, 15 % gain) 120 -> 200 gave 38 -> 48.
      limit: MACRO_CANDIDATES_PER_SLOT,
      exclude: [...leftOut, ...(mode === 'avoid-previous' && previous ? previous.ids : []), ...excluded],
      blockedNames: history.blockedNames,
      relaxed: mode === 'relaxed',
      includeMicronutrients: goals !== undefined || limitMg !== null,
      maxPotassiumMgPer1000Kcal: density,
      minFiberGPer1000Kcal,
      micronutrientRich: richCount > 0 && goals ? { limit: richCount, needs: goals } : undefined,
      macroShares: MACRO_AWARE_RETRIEVAL ? targetMacroShares(dishTargets, dishKcal) : undefined,
    });
    // Ch.129: dishes low in potassium are mostly low in fibre too (1-3 % of such a list had enough for a
    // day and little protein), so the ones with enough are asked for as well and take every other place.
    const fetched = density !== undefined && targets.fiberMinG
      ? Promise.all([list(), list((targets.fiberMinG * 1000) / dailyCalories)]).then(([usual, fiber]) => takeTurns(usual, fiber))
      : list();
    return mode === 'avoid-previous' && previous
      ? fetched.then((recipes) => withoutPreviousDishes(recipes, previous))
      : fetched;
  };
  const dayCheck = (memo?: SideChoiceMemo) => (withSides
    ? sideDayCheck({ dailyCalories, targets, goals, upperLimits, foods: sideFoods, usage: request.sideUsage, memo })
    : plainDayCheck(targets));
  /** `dayIndexes`: the days to make; `density`: potassium per 1,000 kcal of the dishes (ch.129); `leftOut`: dishes of the days made before. */
  const everyDay = Array.from({ length: days }, (_, i) => i);
  const planDays = async (dayIndexes: readonly number[], density?: number, leftOut: readonly number[] = []) => (await planAvoidingPrevious(
    layout.length,
    previous !== null,
    (position, mode) => fetchSlot(position, mode, density, leftOut),
    (fetched) => {
      const input: PlanInput = {
        targetDailyCalories: dishKcal,
        days: dayIndexes.length,
        mealsPerDay: basis.mealsPerDay,
        // ch.110: the micronutrient-rich candidates are offered in step 7 only.
        candidates: fetched.map((list) => splitMicronutrientRich(list).usual),
        micronutrientCandidates: richCount > 0 ? fetched.map((list) => splitMicronutrientRich(list).rich) : undefined,
        preferredRecipeIds: basis.preferred,
        excludedRecipeIds: new Set([...leftOut, ...excluded]),
        nutritionTargets: dishTargets,
        servingOptions: SERVING_OPTIONS,
        cuisines: filters.cuisines,
        micronutrientGoals: goals,
        locked: request.locked && dayIndexes.map((i) => request.locked![i] ?? []),
        lockedServingsFree: request.lockedServingsFree,
        usedElsewhere: request.usedElsewhere,
      };
      // ch.118 (user choice): days of a plan built from dishes with an
      // estimate replace usual days where the finished day (side foods
      // included) still meets every target; PLAN_MERGE_KNOWN=0 = ch.117.
      const build = (from: PlanInput) => {
        const usual = buildMealPlan(from);
        return goals !== undefined && basis.mergeKnown && density === undefined
          ? mergeKnownDays(usual, buildKnownPlan(from, usual), dayCheck(), undefined, filters.cuisines ?? [])
          : usual;
      };
      const merged = buildWithoutLimitedFoods(input, basis.conditions, build, dayCheck);
      // ch.122: last, and only for a health condition that prefers some dishes or a chosen blood
      // type (no evidence for these diets, so the condition's points always decide first).
      const points = dishPoints(basis.conditions, basis.bloodType, { goals: basis.pointGoals, sugarMaxG: basis.sugarMaxG });
      return points ? preferPointsDishes(input, merged, points, dayCheck(), upperLimits) : merged;
    },
    dishTargets,
  )).days;
  const planned = limitMg !== null
    ? await planWithinPotassium(basis, limitMg, request, planDays, dayCheck)
    : days > LONG_PLAN_FROM_DAYS && !request.locked
      ? await replanMissedDays(await planDays(everyDay), planDays, dayCheck)
      : await planDays(everyDay);
  const usage = new Map(request.sideUsage ?? []);
  return planned.map((day) => {
    const sides = chooseDaySides(basis, day, usage);
    addSideUsage(usage, sides ?? []);
    return { day, sides };
  });
}

/**
 * Ch.166: 28 days use up the dishes of one list (200 a meal) that fit the targets together, so the last days
 * missed some (held-out seed 20270145). The days that miss a target, side foods included, are planned again from
 * the next dishes, without any dish used or tried so far; such a day is taken only when it meets every target.
 * No target is changed. Plans of up to 14 days are made as before.
 */
export async function replanMissedDays(
  planned: PlannedDay[],
  planDays: (dayIndexes: readonly number[], density?: number, leftOut?: readonly number[]) => Promise<PlannedDay[]>,
  dayCheck: (memo?: SideChoiceMemo) => KnownDayCheck,
): Promise<PlannedDay[]> {
  const memo: SideChoiceMemo = new WeakMap();
  const ids = (days: readonly PlannedDay[]) => days.flatMap((day) => day.items.map((item) => item.recipe.id));
  const missedOf = (days: readonly PlannedDay[]) => {
    const check = dayCheck(memo);
    return days.flatMap((day, i) => {
      const ok = check.meets(day);
      check.accept(day);
      return ok ? [] : [i];
    });
  };
  let best = planned;
  const tried = new Set(ids(planned));
  let missed = missedOf(best);
  for (let round = 0; round < REPLAN_ROUNDS && missed.length > 0; round += 1) {
    let made: PlannedDay[];
    try {
      made = await planDays(missed, undefined, [...tried]);
    } catch (error) {
      if (error instanceof InsufficientCandidatesError) break; // no more dishes: the days stay as they are
      throw error;
    }
    ids(made).forEach((id) => tried.add(id));
    const left = new Set(made.keys());
    const next = [...best];
    const check = dayCheck(memo);
    for (let i = 0; i < next.length; i += 1) {
      if (!check.meets(next[i])) {
        const elsewhere = new Set(next.flatMap((day, k) => (k === i ? [] : day.items.map((item) => recipeNameKey(item.recipe.name)))));
        for (const from of left) {
          if (made[from].items.some((item) => elsewhere.has(recipeNameKey(item.recipe.name)))) continue;
          const day = { ...made[from], dayIndex: next[i].dayIndex };
          left.delete(from); // taken, or it misses a target itself: not tried for the other days
          if (!check.meets(day)) continue;
          next[i] = day;
          break;
        }
      }
      check.accept(next[i]);
    }
    // A changed day changes the side foods left for later days, so the whole plan is checked again.
    const now = missedOf(next);
    if (now.length >= missed.length) break;
    best = next;
    missed = now;
  }
  return best;
}

/**
 * Ch.129: the days are planned from dishes with a figure for potassium, with
 * the limit as the first target of each day. While a day is above it or its
 * calories are off, the open days are planned again from a freer list, and last
 * from the usual dishes; such a day is taken when it ranks better (dayRank):
 * calories, then the limit, then the targets. No target is changed for this; a
 * day that misses one is shown so, as in every plan.
 */
async function planWithinPotassium(
  basis: PlanBasis,
  limitMg: number,
  request: DaysToBuild,
  planDays: (dayIndexes: readonly number[], density?: number, leftOut?: readonly number[]) => Promise<PlannedDay[]>,
  dayCheck: () => KnownDayCheck,
): Promise<PlannedDay[]> {
  /** What the rank of a day depends on besides the day: the side foods of the days before it. */
  const start = () => ({ usage: new Map(request.sideUsage ?? []), check: dayCheck() });
  const rankDay = (day: PlannedDay, { usage, check }: ReturnType<typeof start>) => {
    const dishes = day.items.map(itemAsEaten);
    const sides = basis.sideFoods.length === 0 ? [] : chooseSideFoods({ ...sideContext(basis, dishes), usage }).sides;
    const foods = [...dishes, ...sides.map(({ food, portions }) => sideFoodRecipe(food, portions))];
    const calories = foods.reduce((sum, food) => sum + (food.nutrition?.calories ?? food.calories ?? 0), 0);
    const rank = dayRank({
      caloriesOff: Math.abs(calories - basis.dailyCalories) > DAILY_TOLERANCE * basis.dailyCalories,
      potassium: dayPotassium(foods, limitMg),
      meetsTargets: check.meets(day),
      penalty: targetPenalty(foods, basis.dailyCalories, basis.targets),
    });
    return { rank, sides };
  };
  const take = (day: PlannedDay, before: ReturnType<typeof start>): DayRank => {
    const { rank, sides } = rankDay(day, before);
    before.check.accept(day);
    addSideUsage(before.usage, sides.map(({ food }) => food));
    return rank;
  };
  const rankDays = (days: readonly PlannedDay[]): DayRank[] => {
    const before = start();
    return days.map((day) => take(day, before));
  };
  let best: PlannedDay[] | null = null;
  for (const step of [...POTASSIUM_DENSITY_STEPS, null]) {
    // The freer lists are slower to search and only for a day the stricter one could not keep in the limit.
    if (best && rankDays(best).every((rank) => rank[0] === 0 && rank[1] === 0)) break;
    // Good days stay; the others are planned again, without any dish used so far.
    const open: number[] = best ? rankDays(best).flatMap((rank, i) => (isPerfectDay(rank) ? [] : [i])) : Array.from({ length: request.days }, (_, i) => i);
    if (open.length === 0) break;
    const leftOut: number[] = (best ?? []).flatMap((day) => day.items.filter((item) => !item.locked).map((item) => item.recipe.id));
    let made: PlannedDay[];
    try {
      made = await planDays(open, step === null ? undefined : potassiumDensity(limitMg, basis.dailyCalories, step), leftOut);
    } catch (error) {
      // Too few dishes have a figure: the next list is longer. The usual one fails as any plan does.
      if (!(error instanceof InsufficientCandidatesError) || (step === null && !best)) throw error;
      continue;
    }
    if (!best) {
      best = made;
      continue;
    }
    const left = new Set(made.keys());
    let ranks = rankDays(best);
    for (const i of open) {
      const elsewhere = new Set(best.flatMap((day, k) => (k === i ? [] : day.items.map((item) => recipeNameKey(item.recipe.name)))));
      let chosen: { from: number; days: PlannedDay[]; rank: DayRank } | null = null;
      // Ch.166: every choice for day i has the same days before it, so they are ranked once and not for each choice
      // (a 28-day plan with a potassium limit: 60 s before, 30 s now, dev); the result is the same.
      const before = start();
      for (const day of best.slice(0, i)) take(day, before);
      for (const from of left) {
        // Kept dishes belong to their own day.
        if (request.locked && open[from] !== i) continue;
        if (made[from].items.some((item) => elsewhere.has(recipeNameKey(item.recipe.name)))) continue;
        const days: PlannedDay[] = [...best];
        days[i] = { ...made[from], dayIndex: best[i].dayIndex };
        const { rank } = rankDay(days[i], before);
        if (ranksBefore(rank, chosen?.rank ?? ranks[i])) chosen = { from, days, rank };
        if (chosen && isPerfectDay(chosen.rank)) break;
      }
      if (!chosen) continue;
      best = chosen.days;
      ranks = rankDays(best);
      left.delete(chosen.from);
    }
  }
  return best!;
}

/** The two lists, a dish of each in turn, without repeats. */
function takeTurns(a: readonly RecipeSummary[], b: readonly RecipeSummary[]): RecipeSummary[] {
  const all = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]]).flat().filter(Boolean);
  return [...new Map(all.map((recipe) => [recipe.id, recipe])).values()];
}

/** What the side foods of a day are chosen with. */
function sideContext(
  basis: Pick<PlanBasis, 'dailyCalories' | 'targets' | 'goals' | 'conditions' | 'upperLimits' | 'potassiumLimitMg' | 'sideFoods'>,
  dishes: RecipeSummary[],
) {
  return {
    dishes,
    dailyCalories: basis.dailyCalories,
    targets: basis.targets,
    goals: conditionGoals(basis.goals, basis.conditions),
    upperLimits: withPotassiumLimit(basis.upperLimits, basis.potassiumLimitMg, dishes),
    foods: basis.sideFoods,
  };
}

/** The side foods of one day; null = this plan has none. */
export function chooseDaySides(
  basis: Pick<PlanBasis, 'dailyCalories' | 'targets' | 'goals' | 'conditions' | 'upperLimits' | 'potassiumLimitMg' | 'sideFoods' | 'adjustSideAlternatives'>,
  day: PlannedDay,
  usage: ReadonlyMap<string, number>,
): StoredSideFood[] | null {
  if (basis.sideFoods.length === 0) return null;
  const context = { ...sideContext(basis, day.items.map(itemAsEaten)), adjustOther: basis.adjustSideAlternatives };
  return storeSideFoods(chooseSideFoods({ ...context, usage }).sides, context);
}

/** Counts a day's side foods towards the two days each food may be on. */
export function addSideUsage(usage: Map<string, number>, sides: readonly Pick<StoredSideFood, 'key'>[]): void {
  for (const { key } of sides) usage.set(key, (usage.get(key) ?? 0) + 1);
}
