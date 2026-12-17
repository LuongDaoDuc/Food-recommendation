/**
 * Diagnosis of side-food alternatives (measurement only, after ch.111).
 *
 * sideFoodAlternatives (src/meal-plans/side-foods.ts) keeps an alternative
 * food when, at one of ALTERNATIVE_PORTIONS, it passes five rules:
 *   micro   - covers >= ALTERNATIVE_TOTAL of what the chosen food covers
 *             (sum over its key nutrients) and >= ALTERNATIVE_EACH of each;
 *   kcal    - keeps the day within ±DAILY_TOLERANCE;
 *   ul      - no upper limit exceeded;
 *   penalty - nutrition penalty of the day not higher than with the chosen food.
 * Here every rule is checked separately for every food and portion, so the
 * rule that removes each food can be counted. The same rules are written
 * again (no app code is changed); `check` compares the result with the app's
 * function on every side food (must be 100 % equal).
 *
 * `variants` re-run the same search with one rule relaxed, to see how much
 * each rule matters. They are what-ifs only: none is used by the app.
 */
import { ESTIMATED_MICRONUTRIENTS, type EstimatedMicronutrient } from '../src/ml/ml.types';
import {
  DAILY_TOLERANCE,
  knownMicronutrients,
  nutritionPenalty,
  type Nutrients,
  sumNutrients,
} from '../src/meal-plans/meal-planner';
import {
  ALTERNATIVE_EACH,
  ALTERNATIVE_KEY_SHARE,
  ALTERNATIVE_PORTIONS,
  ALTERNATIVE_TOTAL,
  type AlternativeContext,
  type ChosenSideFood,
  MAX_SIDE_FOOD_ALTERNATIVES,
  type SideFood,
  sideFoodAlternatives,
} from '../src/meal-plans/side-foods';

const EPS = 1e-9;

export interface Params {
  portions: readonly number[];
  total: number;
  each: number;
  keyShare: number;
  kcal: boolean;
  ul: boolean;
  penalty: boolean;
  micro: boolean;
}

export const APP_PARAMS: Params = {
  portions: ALTERNATIVE_PORTIONS, total: ALTERNATIVE_TOTAL, each: ALTERNATIVE_EACH,
  keyShare: ALTERNATIVE_KEY_SHARE, kcal: true, ul: true, penalty: true, micro: true,
};

/** What-ifs: one rule relaxed at a time (and two combined). */
export const VARIANTS: Record<string, Partial<Params>> = {
  app: {},
  noPenalty: { penalty: false },
  noKcal: { kcal: false },
  noUl: { ul: false },
  noMicro: { micro: false },
  total75: { total: 0.75 },
  each50: { each: 0.5 },
  total75each50: { total: 0.75, each: 0.5 },
  portionsTo4: { portions: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4] },
  portionsQuarter: { portions: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3] },
  noPenaltyEach50: { penalty: false, each: 0.5 },
};

type Micros = Record<EstimatedMicronutrient, number>;

function sideMicros(food: SideFood, portions: number): Micros {
  return Object.fromEntries(
    ESTIMATED_MICRONUTRIENTS.map((key) => [key, (food.micronutrients[key] ?? 0) * portions]),
  ) as Micros;
}

function dayPenaltyWith(main: Nutrients | null, sides: ChosenSideFood[], targets: AlternativeContext['targets']): number {
  if (!main) return 0;
  const add = (pick: (n: SideFood['nutrition']) => number | null) =>
    sides.reduce((sum, s) => sum + (pick(s.food.nutrition) ?? 0) * s.portions, 0);
  return nutritionPenalty({
    proteinG: main.proteinG + add((n) => n.proteinG),
    fatG: main.fatG + add((n) => n.fatG),
    carbohydrateG: main.carbohydrateG + add((n) => n.carbohydrateG),
    saturatedFatG: main.saturatedFatG + add((n) => n.saturatedFatG),
    sodiumMg: main.sodiumMg + add((n) => n.sodiumMg),
    fiberG: typeof main.fiberG === 'number' ? main.fiberG + add((n) => n.fiberG) : null,
  }, targets);
}

interface PortionCheck { portions: number; micro: boolean; kcal: boolean; ul: boolean; penalty: boolean; calories: number; failedEach: string[] }

/** Every rule for every candidate food and portion (food in the day already: left out, as in the app). */
function checks(context: AlternativeContext, sides: ChosenSideFood[], index: number, p: Params) {
  const { dishes, dailyCalories, targets, goals = {}, upperLimits = {}, foods } = context;
  const original = sides[index];
  const others = sides.filter((_, k) => k !== index);
  const base = { ...knownMicronutrients(dishes).amounts };
  for (const other of others) {
    const m = sideMicros(other.food, other.portions);
    for (const key of ESTIMATED_MICRONUTRIENTS) base[key] += m[key];
  }
  const goalKeys = ESTIMATED_MICRONUTRIENTS.filter((key) => typeof goals[key] === 'number' && goals[key]! > 0);
  const coverage = (m: Micros) => Object.fromEntries(
    goalKeys.map((key) => [key, Math.min(m[key], Math.max(0, goals[key]! - base[key])) / goals[key]!]),
  ) as Record<string, number>;
  const originalCoverage = coverage(sideMicros(original.food, original.portions));
  const keys = goalKeys.filter((key) => originalCoverage[key] >= p.keyShare);
  const originalTotal = keys.reduce((sum, key) => sum + originalCoverage[key], 0);
  const fixedCalories = dishes.reduce((sum, r) => sum + (r.nutrition?.calories ?? r.calories ?? 0), 0)
    + others.reduce((sum, s) => sum + s.food.nutrition.calories * s.portions, 0);
  const originalCalories = original.food.nutrition.calories * original.portions;
  const main = sumNutrients(dishes);
  const originalPenalty = dayPenaltyWith(main, sides, targets);
  const taken = new Set(sides.map((s) => s.food.key));
  const perFood: Array<{ food: SideFood; portions: PortionCheck[] }> = [];
  for (const food of foods) {
    if (taken.has(food.key)) continue;
    const list: PortionCheck[] = [];
    for (const portions of p.portions) {
      const m = sideMicros(food, portions);
      let micro = true;
      const failedEach: string[] = [];
      if (keys.length > 0) {
        const c = coverage(m);
        const total = keys.reduce((sum, key) => sum + c[key], 0);
        for (const key of keys) if (c[key] < p.each * originalCoverage[key]) failedEach.push(key);
        micro = total >= p.total * originalTotal && failedEach.length === 0;
      }
      const calories = food.nutrition.calories * portions;
      const kcal = Math.abs(fixedCalories + calories - dailyCalories) / dailyCalories <= DAILY_TOLERANCE;
      const ul = !ESTIMATED_MICRONUTRIENTS.some((key) => {
        const limit = upperLimits[key];
        return typeof limit === 'number' && m[key] > 0 && base[key] + m[key] > limit;
      });
      const replaced = sides.map((s, k) => (k === index ? { food, portions } : s));
      const penalty = dayPenaltyWith(main, replaced, targets) <= originalPenalty + EPS;
      list.push({ portions, micro, kcal, ul, penalty, calories, failedEach });
    }
    perFood.push({ food, portions: list });
  }
  return {
    keys, originalCalories, perFood, originalPenalty,
    // calorie room left for this side food: the range that keeps the day within tolerance
    kcalRoom: {
      min: dailyCalories * (1 - DAILY_TOLERANCE) - fixedCalories,
      max: dailyCalories * (1 + DAILY_TOLERANCE) - fixedCalories,
    },
  };
}

function passes(c: PortionCheck, p: Params): boolean {
  return (!p.micro || c.micro) && (!p.kcal || c.kcal) && (!p.ul || c.ul) && (!p.penalty || c.penalty);
}

/** The alternatives found with params p (same order as the app: closest calories, then key). */
function alternativesWith(context: AlternativeContext, sides: ChosenSideFood[], index: number, p: Params): string[] {
  const { perFood, originalCalories } = checks(context, sides, index, p);
  const best: Array<{ key: string; portions: number; diff: number }> = [];
  for (const { food, portions } of perFood) {
    let kept: { key: string; portions: number; diff: number } | null = null;
    for (const c of portions) {
      if (!passes(c, p)) continue;
      const diff = Math.abs(c.calories - originalCalories);
      if (!kept || diff < kept.diff || (diff === kept.diff && c.portions < kept.portions)) kept = { key: food.key, portions: c.portions, diff };
    }
    if (kept) best.push(kept);
  }
  return best
    .sort((a, b) => a.diff - b.diff || (a.key < b.key ? -1 : 1))
    .slice(0, MAX_SIDE_FOOD_ALTERNATIVES)
    .map((a) => `${a.key}x${a.portions}`);
}

/**
 * Stage at which a food drops out, rules taken in the app's order
 * (micro, kcal, ul, penalty): the first rule that no portion still passing
 * the earlier ones passes.
 */
function stage(portions: PortionCheck[]): 'micro' | 'kcal' | 'ul' | 'penalty' | 'passes' {
  let left = portions.filter((c) => c.micro);
  if (!left.length) return 'micro';
  left = left.filter((c) => c.kcal);
  if (!left.length) return 'kcal';
  left = left.filter((c) => c.ul);
  if (!left.length) return 'ul';
  left = left.filter((c) => c.penalty);
  if (!left.length) return 'penalty';
  return 'passes';
}

export interface SideDiagnosis {
  food: string;
  portions: number;
  calories: number;
  kcalRoom: { min: number; max: number };
  /** Nutrition penalty of the day with the chosen side foods (0 = every target met). */
  originalPenalty: number;
  keys: string[];
  candidates: number;
  /** Foods dropping out at each rule (app order). */
  stages: Record<string, number>;
  /** Foods passing each rule alone at some portion. */
  alone: Record<string, number>;
  /** Of the foods failing micro: how often each key nutrient is below ALTERNATIVE_EACH at its best portion. */
  microEachFails: Record<string, number>;
  /** Foods with any amount of each key nutrient. */
  sourcesPerKey: Record<string, number>;
  app: string[];
  /** Same as the app's sideFoodAlternatives? */
  matchesApp: boolean;
  variants: Record<string, number>;
}

export function diagnoseSide(context: AlternativeContext, sides: ChosenSideFood[], index: number): SideDiagnosis {
  const { keys, perFood, kcalRoom, originalPenalty } = checks(context, sides, index, APP_PARAMS);
  const stages: Record<string, number> = { micro: 0, kcal: 0, ul: 0, penalty: 0, passes: 0 };
  const alone: Record<string, number> = { micro: 0, kcal: 0, ul: 0, penalty: 0 };
  const microEachFails: Record<string, number> = {};
  for (const { portions } of perFood) {
    stages[stage(portions)] += 1;
    for (const rule of ['micro', 'kcal', 'ul', 'penalty'] as const) if (portions.some((c) => c[rule])) alone[rule] += 1;
    if (!portions.some((c) => c.micro)) {
      // the portion with the fewest nutrients below EACH (largest portion on ties)
      const bestPortion = [...portions].sort((a, b) => a.failedEach.length - b.failedEach.length || b.portions - a.portions)[0];
      for (const key of bestPortion.failedEach) microEachFails[key] = (microEachFails[key] ?? 0) + 1;
    }
  }
  const sourcesPerKey = Object.fromEntries(keys.map((key) => [
    key, perFood.filter(({ food }) => (food.micronutrients[key as EstimatedMicronutrient] ?? 0) > 0).length,
  ]));
  const app = sideFoodAlternatives({ ...context, adjustOther: false }, sides, index).map((a) => `${a.key}x${a.portions}`);
  const mine = alternativesWith(context, sides, index, APP_PARAMS);
  const variants = Object.fromEntries(Object.entries(VARIANTS).map(([name, change]) => [
    name, alternativesWith(context, sides, index, { ...APP_PARAMS, ...change }).length,
  ]));
  const original = sides[index];
  return {
    food: original.food.key,
    portions: original.portions,
    calories: Math.round(original.food.nutrition.calories * original.portions),
    kcalRoom: { min: Math.round(kcalRoom.min), max: Math.round(kcalRoom.max) },
    originalPenalty,
    keys,
    candidates: perFood.length,
    stages, alone, microEachFails, sourcesPerKey,
    app,
    matchesApp: app.join(',') === mine.join(','),
    variants,
  };
}

/** Summary over every side food of the run. */
export function summarizeDiagnoses(all: SideDiagnosis[]) {
  const count = (f: (d: SideDiagnosis) => boolean) => all.filter(f).length;
  const none = all.filter((d) => d.app.length === 0);
  const sumOf = (list: SideDiagnosis[], pick: (d: SideDiagnosis) => Record<string, number>) => {
    const out: Record<string, number> = {};
    for (const d of list) for (const [k, v] of Object.entries(pick(d))) out[k] = (out[k] ?? 0) + v;
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  // For sides with no alternative: the rule that removed the LAST foods standing
  // (the latest stage any food reached), i.e. what would have to change first.
  const order = ['micro', 'kcal', 'ul', 'penalty'] as const;
  const blocker = (d: SideDiagnosis) => {
    for (let k = order.length - 1; k >= 0; k -= 1) if (d.stages[order[k]] > 0) return order[k];
    return 'noCandidates';
  };
  const blockers: Record<string, number> = {};
  for (const d of none) blockers[blocker(d)] = (blockers[blocker(d)] ?? 0) + 1;
  const penaltyBlockedDayPenalty = {
    zero: none.filter((d) => blocker(d) === 'penalty' && d.originalPenalty <= EPS).length,
    positive: none.filter((d) => blocker(d) === 'penalty' && d.originalPenalty > EPS).length,
  };
  const sidesOnDaysWithPenalty = {
    all: count((d) => d.originalPenalty > EPS),
    withNone: none.filter((d) => d.originalPenalty > EPS).length,
  };
  const byFood: Record<string, { sides: number; none: number; keys: Record<string, number> }> = {};
  for (const d of all) {
    const e = (byFood[d.food] ??= { sides: 0, none: 0, keys: {} });
    e.sides += 1;
    if (d.app.length === 0) {
      e.none += 1;
      for (const k of d.keys) e.keys[k] = (e.keys[k] ?? 0) + 1;
    }
  }
  const keyCount: Record<string, number> = {};
  for (const d of none) keyCount[String(d.keys.length)] = (keyCount[String(d.keys.length)] ?? 0) + 1;
  const keyCountAll: Record<string, number> = {};
  for (const d of all) keyCountAll[String(d.keys.length)] = (keyCountAll[String(d.keys.length)] ?? 0) + 1;
  const withAlt = all.filter((d) => d.app.length > 0);
  const roomWidth = (d: SideDiagnosis) => d.kcalRoom.max - d.kcalRoom.min;
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
  };
  return {
    sides: all.length,
    matchesApp: count((d) => d.matchesApp),
    withAtLeastOne: withAlt.length,
    withTwo: count((d) => d.app.length >= 2),
    withNone: none.length,
    blockersOfSidesWithNone: blockers,
    penaltyBlockedDayPenalty,
    sidesOnDaysWithPenalty,
    // foods per stage, summed over sides with none / with some
    stagesSidesWithNone: sumOf(none, (d) => d.stages),
    stagesSidesWithSome: sumOf(withAlt, (d) => d.stages),
    passingAloneSidesWithNone: sumOf(none, (d) => d.alone),
    microEachFailsSidesWithNone: sumOf(none, (d) => d.microEachFails),
    keyNutrientsSidesWithNone: sumOf(none, (d) => Object.fromEntries(d.keys.map((k) => [k, 1]))),
    keyNutrientsSidesWithSome: sumOf(withAlt, (d) => Object.fromEntries(d.keys.map((k) => [k, 1]))),
    numberOfKeysSidesWithNone: keyCount,
    numberOfKeysAllSides: keyCountAll,
    medianCandidates: median(all.map((d) => d.candidates)),
    medianKcalRoomWidth: { none: median(none.map(roomWidth)), some: median(withAlt.map(roomWidth)) },
    variantsWithAtLeastOne: Object.fromEntries(Object.keys(VARIANTS).map((name) => [
      name, all.filter((d) => d.variants[name] > 0).length,
    ])),
    variantsWithTwo: Object.fromEntries(Object.keys(VARIANTS).map((name) => [
      name, all.filter((d) => d.variants[name] >= 2).length,
    ])),
    byFood: Object.fromEntries(Object.entries(byFood).sort((a, b) => b[1].sides - a[1].sides)),
  };
}
