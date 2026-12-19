/**
 * Held-out evaluation of the meal planner on profiles that were NOT used to
 * choose any setting (the 8 profiles of macro-plan-experiment.ts were).
 *
 * 64 random profiles (seeded PRNG): 16 per WHO BMI category, age 18-45,
 * gender, height, activity level and an allowed goal drawn at random.
 * Each profile is planned for 7 days x 3 meals with the service settings
 * (200 candidates/slot, macro targets from the health profile), plus the
 * calorie-only planner on the same candidates for reference.
 * Writes Report/report_assets/holdout_plan_experiment.json.
 *
 *   (repo root)  venv\Scripts\python.exe ML\src\service\server.py
 *   (Backend)    npx ts-node --transpile-only scripts/holdout-plan-experiment.ts
 */
import { ConfigService } from '@nestjs/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ADJUSTABLE_SERVING_OPTIONS,
  buildMealPlan,
  buildKnownPlan,
  mergeKnownDays,
  preferPointsDishes,
  DAILY_TOLERANCE,
  dayPenalty,
  DEFAULT_SERVING_TUNING,
  fiberSugarDay,
  itemAsEaten,
  knownMicronutrients,
  micronutrientShortfall,
  MicronutrientGoals,
  planMicronutrientGoals,
  splitMicronutrientRich,
  CandidateMode,
  planAvoidingPrevious,
  planWithFallbacks,
  previousDishes,
  RELAXED_CATEGORIES,
  withoutPreviousDishes,
  recipeFiberSugar,
  rebalanceServings,
  scaleRecipe,
  SERVING_OPTIONS,
  ServingTuning,
  targetMacroShares,
  NutritionTargets,
  PlannedDay,
  proteinBounds,
  recipeNameKey,
  recipeNutrients,
  SLOT_CATEGORIES,
  slotLayout,
  slotTargetCalories,
  sumNutrients,
} from '../src/meal-plans/meal-planner';
import { conditionPoints, conditionsPreferDishes } from '../src/meal-plans/condition-points';
import { hasRedOrOrganMeat, limitedFoods, sideFoodsForConditions } from '../src/meal-plans/condition-foods';
import { conditionExclusions, healthConditions } from '../src/nutrition/health-conditions';
import { MlClientService } from '../src/ml/ml-client.service';
import { RecipeSummary } from '../src/ml/ml.types';
import {
  ACTIVITY_LEVELS,
  ACTIVITY_MULTIPLIERS,
  adjustedBodyWeightKg,
  ALLOWED_GOALS,
  LEGACY_ACTIVITY_MULTIPLIERS,
  BmiCategory,
  bmiCategory,
  calculateHealthMetrics,
  ENERGY_SHARE_LIMITS,
  fiberSugarLimits,
  GENDERS,
  HealthInput,
  macroTargets,
  OBESE_LOSS_PROTEIN,
  usesAdjustedWeightProtein,
} from '../src/nutrition/nutrition.calculator';
import { micronutrientTargets } from '../src/nutrition/micronutrients';
import { ESTIMATED_MICRONUTRIENTS } from '../src/ml/ml.types';
import {
  allowedSideFoods,
  chooseSideFoods,
  dishCalories,
  reserveTargets,
  sideFoodRecipe,
  sideDayCheck,
  sideFoodTable,
  sideFoodUpperLimits,
  SIDE_FOOD_SHARE,
  MAX_DAYS_PER_SIDE_FOOD,
  storeSideFoods,
} from '../src/meal-plans/side-foods';
import { diagnoseSide, type SideDiagnosis, summarizeDiagnoses } from './side-alternatives-diagnose';
import { BLOOD_TYPES, bloodTypeMatch, bloodTypePoints } from '../src/meal-plans/blood-type-foods';

// HOLDOUT_SEED / MACRO_AWARE / OUTPUT_NAME select the run:
//   seed 20261125, no protein ranking -> holdout_plan_experiment.json (first held-out set)
//   seed 20261126, both settings      -> second held-out set (evaluates the protein ranking,
//                                        which was designed after seeing the first set)
// COMPARE_GRAMS=1 (requires OUTPUT_NAME): same candidates, planned once with %DV
// only (as before) and once with the published grams from recipe_enrichment.csv;
// each plan is scored with both nutrient views (chapter 47+).
const SEED = Number(process.env.HOLDOUT_SEED ?? 20261125);
const MACRO_AWARE = process.env.MACRO_AWARE === '1';
// FIBER_TARGET=0 (chapter 99, requires OUTPUT_NAME): plan without the fibre
// target, as up to chapter 98. Either way every day is also scored on fibre
// (daysOk.fiber, daysOk.allWithFiber) with the same minimum, so runs compare.
const FIBER_TARGET = process.env.FIBER_TARGET !== '0';
if (!FIBER_TARGET && !process.env.OUTPUT_NAME) {
  throw new Error('FIBER_TARGET=0 needs OUTPUT_NAME (do not overwrite older results).');
}
// SODIUM_LIMIT=1500 / SAT_FAT_SHARE=0.06 (health conditions, 2026-12-18, require OUTPUT_NAME):
// stricter daily targets than the service, to measure whether the catalogue can meet them.
// Both are only ever tightened; every day is scored against the limits used.
const SODIUM_LIMIT = process.env.SODIUM_LIMIT ? Number(process.env.SODIUM_LIMIT) : null;
const SAT_FAT_SHARE = process.env.SAT_FAT_SHARE ? Number(process.env.SAT_FAT_SHARE) : null;
if (SODIUM_LIMIT !== null && !(SODIUM_LIMIT > 0)) throw new Error('SODIUM_LIMIT must be a positive number (mg).');
if (SAT_FAT_SHARE !== null && !(SAT_FAT_SHARE > 0 && SAT_FAT_SHARE <= 0.1)) {
  throw new Error('SAT_FAT_SHARE must be a share of energy above 0 and at most 0.1.');
}
if ((SODIUM_LIMIT !== null || SAT_FAT_SHARE !== null) && !process.env.OUTPUT_NAME) {
  throw new Error('SODIUM_LIMIT / SAT_FAT_SHARE need OUTPUT_NAME (do not overwrite older results).');
}
// CONDITIONS=hypertension,type2_diabetes (chapter 122, requires MERGE_KNOWN=1): every profile has
// these health conditions: targets and dairy filter from health-conditions.ts, and the step that
// prefers dishes (condition-points.ts), measured before/after in `conditionStats`.
const CONDITIONS = healthConditions((process.env.CONDITIONS ?? '').split(',').map((s) => s.trim()));
if (CONDITIONS.length !== (process.env.CONDITIONS ?? '').split(',').filter((s) => s.trim()).length) {
  throw new Error('CONDITIONS has an unknown name.');
}
if (CONDITIONS.length && (process.env.MERGE_KNOWN !== '1' || !process.env.OUTPUT_NAME)) {
  throw new Error('CONDITIONS needs MERGE_KNOWN=1 and OUTPUT_NAME.');
}
const conditionSide = () => ({ dishes: 0, dishesWithLimitedFood: 0, limitedFoods: {} as Record<string, number>, dishesWithRedMeat: 0, days: 0, daysOnTarget: 0, sugarG: 0, sugarUnknownDishes: 0, iron: 0, calcium: 0, vitaminD: 0, dishesWithEstimate: 0, daysAboveUpperLimit: 0 });
const conditionStats = { before: conditionSide(), after: conditionSide(), dishesChanged: 0, daysLost: 0 };
const COMPARE_GRAMS = process.env.COMPARE_GRAMS === '1';
if (COMPARE_GRAMS && !process.env.OUTPUT_NAME) {
  throw new Error('COMPARE_GRAMS=1 needs OUTPUT_NAME (do not overwrite older results).');
}
const OUTPUT_NAME = process.env.OUTPUT_NAME ?? 'holdout_plan_experiment.json';
// EXCLUDED_INGREDIENTS=egg,nut (chapter 50+, requires OUTPUT_NAME): every
// profile excludes these ingredients, to measure the ingredient filter.
const EXCLUDED = (process.env.EXCLUDED_INGREDIENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean).concat(conditionExclusions(CONDITIONS));
if (EXCLUDED.length && !process.env.OUTPUT_NAME) {
  throw new Error('EXCLUDED_INGREDIENTS needs OUTPUT_NAME (do not overwrite older results).');
}
// PORTIONS=1 (chapter 52, requires OUTPUT_NAME): on the same candidates, the
// 1-serving plan (baseline) and portion plans (0.5/1/1.5/2) for every
// closenessWeight:servingCost pair of SERVING_GRID (default: the service setting).
const PORTIONS = process.env.PORTIONS === '1';
if (PORTIONS && !process.env.OUTPUT_NAME) {
  throw new Error('PORTIONS=1 needs OUTPUT_NAME (do not overwrite older results).');
}
const SERVING_GRID: ServingTuning[] = (process.env.SERVING_GRID ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((pair) => {
    // "c:s" or "c:s:strict"
    const [c, s, mode] = pair.split(':');
    return { closenessWeight: Number(c), servingCost: Number(s), strictTargets: mode === 'strict' };
  });
if (PORTIONS && SERVING_GRID.length === 0) SERVING_GRID.push(DEFAULT_SERVING_TUNING);
// REBALANCE=1 (chapter 94, requires PORTIONS=1 with one setting, and OUTPUT_NAME):
// every dish of the portion plan set to every other quarter-step serving, the
// day scored without and with rebalanceServings.
const REBALANCE = process.env.REBALANCE === '1';
if (REBALANCE && (!PORTIONS || SERVING_GRID.length !== 1)) {
  throw new Error('REBALANCE=1 needs PORTIONS=1 and one SERVING_GRID setting.');
}
const tuningKey = (t: ServingTuning) => `${t.closenessWeight}:${t.servingCost}${t.strictTargets ? ':strict' : ''}`;
// DIETARY=vegan / MAX_MINUTES=20 (chapter 52, require OUTPUT_NAME): every
// profile uses these preference filters, to test smaller candidate pools.
const DIETARY = (process.env.DIETARY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const MAX_MINUTES = process.env.MAX_MINUTES ? Number(process.env.MAX_MINUTES) : null;
if ((DIETARY.length || MAX_MINUTES) && !process.env.OUTPUT_NAME) {
  throw new Error('DIETARY / MAX_MINUTES need OUTPUT_NAME (do not overwrite older results).');
}
// CUISINES=vietnamese,korean (chapter 83, requires OUTPUT_NAME): every profile
// has these favourite cuisines, with the candidates and planner input of the service.
const CUISINES = (process.env.CUISINES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (CUISINES.length && !process.env.OUTPUT_NAME) {
  throw new Error('CUISINES needs OUTPUT_NAME (do not overwrite older results).');
}
// CUISINE_PLANNER=0: as before chapter 83 (cuisines only add to the ML score; no
// separate lists, no planner input). Same score as the old code for a choice
// whose tags did not change, except that several matches count once.
const CUISINE_PLANNER = process.env.CUISINE_PLANNER !== '0';
const pdvOnly = (r: RecipeSummary): RecipeSummary => ({ ...r, nutrition: null });
const PER_CATEGORY = 16;
const DAYS = 7;
// MEALS=4|5|6 (chapter 84, requires OUTPUT_NAME): meals per day, default 3.
const MEALS = Number(process.env.MEALS ?? 3);
if (MEALS !== 3 && !process.env.OUTPUT_NAME) {
  throw new Error('MEALS needs OUTPUT_NAME (do not overwrite older results).');
}
const CANDIDATES_PER_SLOT = 200;
const BMI_RANGES: Record<BmiCategory, [number, number]> = {
  Underweight: [16.0, 18.4],
  Normal: [18.5, 24.9],
  Overweight: [25.0, 29.9],
  Obese: [30.0, 40.0],
};
// OBESE_BANDS=1 (chapter 84, requires OUTPUT_NAME): only obese profiles, 16 in each
// BMI band, to measure the targets of very heavy users (the default set ends at BMI 40).
const OBESE_BANDS = process.env.OBESE_BANDS === '1';
if (OBESE_BANDS && !process.env.OUTPUT_NAME) {
  throw new Error('OBESE_BANDS needs OUTPUT_NAME (do not overwrite older results).');
}
const GROUPS: Array<{ name: string; category: BmiCategory; range: [number, number] }> = OBESE_BANDS
  ? ([[30, 34.9], [35, 39.9], [40, 49.9], [50, 60]] as Array<[number, number]>)
      .map((range) => ({ name: `Obese ${range[0]}-${range[1]}`, category: 'Obese', range }))
  : (Object.keys(BMI_RANGES) as BmiCategory[])
      .map((category) => ({ name: category, category, range: BMI_RANGES[category] }));
// DAY_DETAIL=1 (B4 diagnosis, 2026-12-02, requires OUTPUT_NAME): each evaluated plan
// also lists every day that misses a target (which nutrient, under or over, by how
// much), and each profile gets the protein share of energy of its candidates.
// Adds output only; planning and scoring are unchanged.
const DAY_DETAIL = process.env.DAY_DETAIL === '1';
if (DAY_DETAIL && !process.env.OUTPUT_NAME) {
  throw new Error('DAY_DETAIL needs OUTPUT_NAME (do not overwrite older results).');
}
// MICRO_CHECK=1 (chapter 101, requires OUTPUT_NAME): reads the precomputed USDA
// estimates (ML/data/processed/recipe_micronutrients.sqlite, trusted = 1 only) and
// (a) scores the service plan on them, (b) plans again on the same candidates
// restricted to trusted recipes and scores that plan on both the usual targets and
// the micronutrients. Day totals are compared with the RDA/AI of the profile
// (micronutrientTargets); upper limits only where they apply to the total intake.
// Adds output only; the service plan is unchanged.
const MICRO_CHECK = process.env.MICRO_CHECK === '1';
if (MICRO_CHECK && !process.env.OUTPUT_NAME) {
  throw new Error('MICRO_CHECK needs OUTPUT_NAME (do not overwrite older results).');
}
const MICRO_KEYS = [
  ['vitamin_a_ug_rae', 'vitaminA'], ['vitamin_c_mg', 'vitaminC'], ['vitamin_d_ug', 'vitaminD'],
  ['vitamin_e_mg', 'vitaminE'], ['vitamin_b6_mg', 'vitaminB6'], ['folate_ug_dfe', 'folate'],
  ['vitamin_b12_ug', 'vitaminB12'], ['calcium_mg', 'calcium'], ['iron_mg', 'iron'],
  ['magnesium_mg', 'magnesium'], ['zinc_mg', 'zinc'], ['potassium_mg', 'potassium'],
] as const;
type MicroKey = (typeof MICRO_KEYS)[number][1];
type MicroRow = Record<MicroKey, number | null>;
const microCache = new Map<number, MicroRow | null>();
let microStatement: { get(id: number): Record<string, number | null> | undefined } | null = null;
function microOf(id: number): MicroRow | null {
  if (!microStatement) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(join(__dirname, '..', '..', 'ML', 'data', 'processed', 'recipe_micronutrients.sqlite'), { readOnly: true });
    microStatement = db.prepare(`SELECT ${MICRO_KEYS.map(([c]) => c).join(', ')} FROM micros WHERE id = ? AND trusted = 1`);
  }
  if (!microCache.has(id)) {
    const row = microStatement!.get(id);
    microCache.set(id, row ? (Object.fromEntries(MICRO_KEYS.map(([c, k]) => [k, row[c] ?? null])) as MicroRow) : null);
  }
  return microCache.get(id)!;
}
// MICRO_PREF=1 (chapter 102, requires OUTPUT_NAME): candidates are fetched with
// includeMicronutrients, and the plan as the service makes it (targets, portions
// 0.5-2, favourite cuisines) is built twice on the same candidates: without and
// with micronutrientGoals (planner step 7). Both are scored on the usual targets
// and on the vitamins and minerals of the dishes that have a trusted estimate.
const MICRO_PREF = process.env.MICRO_PREF === '1';
// MICRO_RICH=N (chapter 110, requires OUTPUT_NAME): each slot also gets up to N trusted
// candidates richest in the profile's vitamins and minerals (micronutrientRich), as the
// service with PLAN_MICRONUTRIENT_CANDIDATES=N. Unset = 0 (as chapter 109c).
const MICRO_RICH = Number(process.env.MICRO_RICH ?? 0);
if (!Number.isInteger(MICRO_RICH) || MICRO_RICH < 0 || MICRO_RICH > 200) {
  throw new Error('MICRO_RICH must be an integer from 0 to 200.');
}
// MICRO_RICH_MODE: 'step7' (service, ch.110 option C) = the rich candidates are offered in
// planner step 7 only; 'pool' (option B) = they join the usual candidates of every step.
const MICRO_RICH_MODE = process.env.MICRO_RICH_MODE ?? 'step7';
if (MICRO_RICH_MODE !== 'step7' && MICRO_RICH_MODE !== 'pool') {
  throw new Error("MICRO_RICH_MODE must be 'step7' or 'pool'.");
}
if (MICRO_RICH && !process.env.OUTPUT_NAME) {
  throw new Error('MICRO_RICH needs OUTPUT_NAME (do not overwrite older results).');
}
// PREVIOUS_PLAN=1 (chapter 107, requires OUTPUT_NAME): per profile a first plan with the
// service settings, then a second plan as before chapter 107 (the same request again) and as
// after (dishes of the first plan avoided by id and name, slot fallbacks as in the service).
const PREVIOUS_PLAN = process.env.PREVIOUS_PLAN === '1';
if (PREVIOUS_PLAN && !process.env.OUTPUT_NAME) {
  throw new Error('PREVIOUS_PLAN=1 needs OUTPUT_NAME (do not overwrite older results).');
}
if (MICRO_PREF && !process.env.OUTPUT_NAME) {
  throw new Error('MICRO_PREF needs OUTPUT_NAME (do not overwrite older results).');
}
// SIDE_FOODS=1 (chapter 111, requires MICRO_PREF and OUTPUT_NAME): besides the service plan
// ("after", as chapter 110), the dishes are planned for 90 % of the calories and targets
// (candidates fetched again for that amount) and side foods fill the rest (side-foods.ts);
// reported as "side" next to "after", both scored against the full targets.
// KNOWN_FIRST=1 (chapter 118, requires MICRO_PREF and OUTPUT_NAME): step 7 first replaces dishes
// without an estimate (micronutrientKnownFirst; measurement only, the service does not use it). Both runs
// also count why the dishes left without an estimate could not be replaced (knownFirstDiagnostics).
const KNOWN_FIRST = process.env.KNOWN_FIRST === '1';
if (KNOWN_FIRST && (!process.env.MICRO_PREF || !process.env.OUTPUT_NAME)) {
  throw new Error('KNOWN_FIRST needs MICRO_PREF=1 and OUTPUT_NAME.');
}
// MERGE_KNOWN=1 (ch.118, requires SIDE_FOODS): a second dish plan is built from the candidates
// WITH an estimate only (the usual ones with an estimate; a meal with none uses its rich ones).
// Day by day, its day is taken when it has more dishes with an estimate, the day with its side
// foods meets every target and ±5 %, and none of its dishes (id or name) is elsewhere in the plan.
// Since the service has it (PLAN_MERGE_KNOWN), this runs the service's functions; the plan with
// an estimate always leaves out the usual plan's dishes (dev seed 20270128: the MERGE_KNOWN_EXCLUDE
// variant of the first version, merge_known_dev_ch118_exclude.json).
const MERGE_KNOWN = process.env.MERGE_KNOWN === '1';
if (MERGE_KNOWN && !process.env.SIDE_FOODS) throw new Error('MERGE_KNOWN needs SIDE_FOODS=1.');
const mergeStats = { plans: 0, knownPlanFailed: 0, days: 0, daysTaken: 0, rejected: { notMoreKnown: 0, cuisine: 0, duplicate: 0, targets: 0 } };
// KNOWN_FIRST_SLACK=x (ch.118, what-if): the dishes' penalty may rise by up to x in that phase.
// BLOOD_TYPES=1 (chapter 122, requires MERGE_KNOWN=1): the finished plan of the service, then the same
// plan after the blood type step for each of A, B, AB, O (same candidates). Counts listed foods and
// the days that meet every target with their side foods (sideDayCheck). It measures agreement with
// a list that has no evidence behind it, not health.
const BLOOD_TYPE_CHECK = process.env.BLOOD_TYPES === '1';
if (BLOOD_TYPE_CHECK && !MERGE_KNOWN) throw new Error('BLOOD_TYPES=1 needs MERGE_KNOWN=1.');
const bloodSide = () => ({ dishes: 0, points: 0, dishesWithRecommended: 0, dishesWithAvoid: 0, daysOnTarget: 0, dishesWithEstimate: 0 });
const bloodStats = Object.fromEntries(BLOOD_TYPES.map((type) => [type, {
  off: bloodSide(), on: bloodSide(), days: 0, dishesChanged: 0, daysLost: 0, planMs: 0,
}]));
const KNOWN_FIRST_SLACK = Number(process.env.KNOWN_FIRST_SLACK ?? 0);
const knownFirstDiagnostics = { after: { dishesLeft: 0, reasons: {} as Record<string, number> }, dishes: { dishesLeft: 0, reasons: {} as Record<string, number> } };
const SIDE_FOODS = process.env.SIDE_FOODS === '1';
if (SIDE_FOODS && (!MICRO_PREF || !process.env.OUTPUT_NAME)) {
  throw new Error('SIDE_FOODS needs MICRO_PREF=1 and OUTPUT_NAME.');
}
// SIDE_ALT_DIAG=1 (after chapter 111, requires SIDE_FOODS): for every side food, which rule of
// sideFoodAlternatives removes each candidate food, plus what-ifs with one rule relaxed
// (scripts/side-alternatives-diagnose.ts; measurement only).
const SIDE_ALT_DIAG = process.env.SIDE_ALT_DIAG === '1';
if (SIDE_ALT_DIAG && !SIDE_FOODS) throw new Error('SIDE_ALT_DIAG needs SIDE_FOODS=1.');
// ch.112 (with SIDE_FOODS): SIDE_FOOD_TABLE=ch111 uses the 47 foods of ch.111, ch112 the 54
// foods of ch.112 (default: all, 95 since ch.113); SIDE_ALT_ADJUST=0 = alternatives as ch.111 (no raising
// of the other side food). Both as PLAN_SIDE_FOOD_TABLE / PLAN_SIDE_ALT_ADJUST in the service.
const SIDE_FOOD_TABLE = process.env.SIDE_FOOD_TABLE ?? 'all';
const SIDE_ALT_ADJUST = process.env.SIDE_ALT_ADJUST !== '0';
// After ch.112 (with SIDE_FOODS, measurement only): SIDE_DAY_DUMP=<file name> also writes, for
// every day, what chooseSideFoods was given (the dishes as eaten, trimmed to their nutrients) and
// what it chose, to Report/report_assets/<file name>, so other food tables can be compared on the
// same dishes (scripts/side-food-upper-bound.ts).
const SIDE_DAY_DUMP = process.env.SIDE_DAY_DUMP ?? '';
if (SIDE_DAY_DUMP && !SIDE_FOODS) throw new Error('SIDE_DAY_DUMP needs SIDE_FOODS=1.');
const sideDayDump: Array<Record<string, unknown>> = [];

/** MICRO_PREF: dishes with numbers per day, shortfall, and known amount / need per nutrient. */
function microPrefEval(plan: PlannedDay[], goals: MicronutrientGoals) {
  const ratios: Record<string, number[]> = {};
  const met: Record<string, number> = {};
  const shortfalls: number[] = [];
  let known = 0;
  let items = 0;
  const knownPerDay: Record<string, number> = {};
  // ch118 (no UL in the DRI tables for potassium and B12): the day amounts and, per day, the
  // item that gives the most of each. Known part only (dishes without an estimate count as 0).
  const amounts: Record<string, number[]> = {};
  const top: Record<string, Array<{ id: number; name: string; amount: number; share: number }>> = {};
  for (const day of plan) {
    const eaten = day.items.map(itemAsEaten);
    const k = knownMicronutrients(eaten);
    known += k.known;
    items += eaten.length;
    knownPerDay[String(k.known)] = (knownPerDay[String(k.known)] ?? 0) + 1;
    shortfalls.push(micronutrientShortfall(eaten, goals));
    for (const key of ESTIMATED_MICRONUTRIENTS) {
      const ratio = k.amounts[key] / goals[key]!;
      (ratios[key] ??= []).push(ratio);
      if (ratio >= 1) met[key] = (met[key] ?? 0) + 1;
    }
    for (const key of HIGH_INTAKE_KEYS) {
      (amounts[key] ??= []).push(k.amounts[key]);
      let best = { id: 0, name: '', amount: 0, share: 0 };
      for (const r of eaten) {
        const v = r.estimatedMicronutrients?.perServing?.[key];
        if (typeof v === 'number' && Number.isFinite(v) && v > best.amount) best = { id: r.id, name: r.name, amount: v, share: 0 };
      }
      best.share = k.amounts[key] > 0 ? Math.round((best.amount / k.amounts[key]) * 1000) / 1000 : 0;
      (top[key] ??= []).push(best);
    }
  }
  return { items, knownItems: known, knownPerDay, shortfalls, ratios, met, amounts, top };
}

/** ch118: nutrients without a UL in the DRI tables (micronutrients.ts), measured for high intakes. */
const HIGH_INTAKE_KEYS = ['potassium', 'vitaminB12'] as const;

/** ch118: distribution of day amount / need, absolute amounts, and the top items on high days. */
function highIntakeSummary(evals: Array<{ micro: ReturnType<typeof microPrefEval> }>) {
  const q = (xs: number[], p: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] * 1000) / 1000 : null;
  };
  const out: Record<string, unknown> = {};
  for (const key of [...ESTIMATED_MICRONUTRIENTS]) {
    const ratios = evals.flatMap((e) => e.micro.ratios[key] ?? []);
    const entry: Record<string, unknown> = {
      days: ratios.length,
      ratio: { p50: q(ratios, 0.5), p90: q(ratios, 0.9), p95: q(ratios, 0.95), p99: q(ratios, 0.99), max: q(ratios, 1) },
      daysAtLeast: Object.fromEntries([1, 2, 3, 5, 10].map((m) => [`x${m}`, ratios.filter((r) => r >= m).length])),
    };
    if ((HIGH_INTAKE_KEYS as readonly string[]).includes(key)) {
      const amounts = evals.flatMap((e) => e.micro.amounts[key] ?? []);
      const tops = evals.flatMap((e) => e.micro.top[key] ?? []);
      entry.amount = { p50: q(amounts, 0.5), p95: q(amounts, 0.95), max: q(amounts, 1) };
      // Items that give the most on the days at >= 2x the need, counted by item.
      const highTops: Record<string, { name: string; days: number; maxAmount: number; meanShare: number }> = {};
      ratios.forEach((r, k) => {
        if (r < 2) return;
        const t = tops[k];
        const e = (highTops[String(t.id)] ??= { name: t.name, days: 0, maxAmount: 0, meanShare: 0 });
        e.meanShare = (e.meanShare * e.days + t.share) / (e.days + 1);
        e.days += 1;
        e.maxAmount = Math.max(e.maxAmount, Math.round(t.amount * 100) / 100);
      });
      for (const e of Object.values(highTops)) e.meanShare = Math.round(e.meanShare * 1000) / 1000;
      entry.topItemsOnDaysAtLeast2x = Object.fromEntries(Object.entries(highTops).sort((a, b) => b[1].days - a[1].days).slice(0, 15));
    }
    out[key] = entry;
  }
  return out;
}

function microPrefSummary(rows: Array<Record<string, any>>, totalDays: number) {
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s[Math.floor((s.length - 1) / 2)] * 1000) / 1000 : null;
  };
  const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000 : null);
  const side = (k: 'before' | 'after' | ((r: Record<string, any>) => any)) => {
    const evals = rows.map((r) => (typeof k === 'function' ? k(r) : r.microPref[k]));
    const sum = (f: (e: any) => number) => evals.reduce((s, e) => s + f(e), 0);
    const perDay: Record<string, number> = {};
    for (const e of evals) for (const [n, c] of Object.entries(e.micro.knownPerDay as Record<string, number>)) perDay[n] = (perDay[n] ?? 0) + c;
    return {
      daysAllOk: sum((e) => e.macroAware.daysOk.all),
      daysAllOkWithFiber: sum((e) => e.macroAware.daysOk.allWithFiber),
      daysCalories: sum((e) => e.macroAware.daysOk.calories),
      meanAbsDeviationPct: Math.round((sum((e) => e.macroAware.meanAbsDeviationPct) / evals.length) * 100) / 100,
      items: sum((e) => e.micro.items),
      knownItems: sum((e) => e.micro.knownItems),
      daysByKnownDishes: perDay,
      meanShortfall: mean(evals.flatMap((e) => e.micro.shortfalls)),
      medianKnownRatioToNeed: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, median(evals.flatMap((e) => e.micro.ratios[key]))])),
      daysKnownPartMeetsNeed: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, sum((e) => e.micro.met[key] ?? 0)])),
      highIntake: highIntakeSummary(evals),
      meanPlanMs: Math.round(sum((e) => e.planMs) / evals.length),
      maxPlanMs: Math.max(...evals.map((e) => e.planMs)),
    };
  };
  const before = side('before');
  const after = side('after');
  const withSides = rows.every((r) => r.microPref.side);
  const sideFoods = withSides
    ? (() => {
        const kcal = rows.flatMap((r) => r.microPref.side.sideCalories as number[]);
        const counts: Record<string, number> = {};
        for (const r of rows) for (const day of r.microPref.side.sideFoods as string[][]) for (const f of day) {
          const key = f.split('x')[0];
          counts[key] = (counts[key] ?? 0) + 1;
        }
        const pairs = rows.flatMap((r) => (r.microPref.side.shortfallDishes as Array<number | null>)
          .map((b, k) => [b, r.microPref.side.shortfallWithSides[k]] as [number | null, number | null]));
        return {
          share: SIDE_FOOD_SHARE,
          meanDishScore: mean(rows.map((r) => r.microPref.side.meanDishScore)),
          repeatedNames: rows.reduce((t, r) => t + r.microPref.side.repeatedNames, 0),
          cuisineDishes: rows.reduce((t, r) => t + r.microPref.side.cuisineDishes, 0),
          side: side((r) => r.microPref.side),
          dishesOnly: side((r) => r.microPref.side.dishesOnly),
          sideCalories: { mean: mean(kcal), median: median(kcal), min: Math.min(...kcal), max: Math.max(...kcal) },
          daysWithoutSide: rows.reduce((t, r) => t + r.microPref.side.daysWithoutSide, 0),
          maxDaysOneFoodInAPlan: Math.max(...rows.map((r) => r.microPref.side.maxDaysOneFood ?? 0)),
          alternatives: (() => {
            const all = rows.flatMap((r) => r.microPref.side.alternatives as string[][]);
            const byFood: Record<string, { sides: number; withAlternative: number; alternatives: Record<string, number> }> = {};
            // ch111 bug (fixed after ch111c): sides was never counted, and lists without an
            // alternative do not carry the food's key, so sides is counted from sideFoods.
            for (const r of rows) for (const day of r.microPref.side.sideFoods as string[][]) for (const f of day) {
              const key = f.slice(0, f.lastIndexOf('x'));
              (byFood[key] ??= { sides: 0, withAlternative: 0, alternatives: {} }).sides += 1;
            }
            for (const list of all) {
              const key = list[0]?.split('>')[0];
              if (!key) continue;
              const entry = (byFood[key] ??= { sides: 0, withAlternative: 0, alternatives: {} });
              entry.withAlternative += 1;
              for (const a of list) {
                const alt = a.split('>')[1].split('x')[0];
                entry.alternatives[alt] = (entry.alternatives[alt] ?? 0) + 1;
              }
            }
            return {
              sides: all.length,
              withAtLeastOne: all.filter((l) => l.length >= 1).length,
              withTwo: all.filter((l) => l.length >= 2).length,
              // ch.112: alternatives that raise the other side food ('+'), and sides whose only alternatives do
              alternativesWithAdjust: all.flat().filter((a) => a.includes('+')).length,
              alternativesTotal: all.flat().length,
              sidesOnlyAdjusted: all.filter((l) => l.length > 0 && l.every((a) => a.includes('+'))).length,
              byFood,
            };
          })(),
          ...(SIDE_ALT_DIAG ? {
            alternativeDiagnosis: summarizeDiagnoses(rows.flatMap((r) => r.microPref.side.altDiag as SideDiagnosis[])),
          } : {}),
          plansOverDayLimit: rows.filter((r) => (r.microPref.side.maxDaysOneFood ?? 0) > MAX_DAYS_PER_SIDE_FOOD).length,
          allowedFoodsMin: Math.min(...rows.map((r) => r.microPref.side.allowedFoods)),
          meanShortfallDishesOnly: mean(pairs.map((p) => p[0]!).filter((x) => x !== null)),
          meanShortfallWithSides: mean(pairs.map((p) => p[1]!).filter((x) => x !== null)),
          foodDays: Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1])),
          distinctFoods: Object.keys(counts).length,
        };
      })()
    : undefined;
  return {
    knownFirst: KNOWN_FIRST,
    knownFirstSlack: KNOWN_FIRST_SLACK,
    mergeKnown: MERGE_KNOWN ? mergeStats : undefined,
    knownFirstDiagnostics,
    sideFoods,
    totalDays,
    candidates: rows.reduce((s, r) => s + r.candidates, 0),
    candidatesWithEstimate: rows.reduce((s, r) => s + r.microPref.candidatesWithEstimate, 0),
    itemsChanged: rows.reduce((s, r) => s + r.microPref.itemsChanged, 0),
    profilesFewerDaysOk: rows.filter((r) => r.microPref.after.macroAware.daysOk.all < r.microPref.before.macroAware.daysOk.all).length,
    before,
    after,
  };
}

/** Upper limits that count the whole intake (others cover only supplements or one form). */
const TOTAL_UL = new Set(['total']);

function microEval(plan: PlannedDay[], input: HealthInput) {
  const mt = micronutrientTargets({ gender: input.gender, age: input.age, activityLevel: input.activityLevel, goalAdjustmentKcal: 0, bmi: 0 });
  const need = new Map(mt.targets.map((t) => [t.nutrient, t]));
  const items = plan.flatMap((d) => d.items);
  const met: Record<string, number> = {};
  const aboveUl: Record<string, number> = {};
  const ratios: Record<string, number[]> = {};
  let daysAllTrusted = 0;
  let daysAllKnown = 0;
  for (const day of plan) {
    const rows = day.items.map((i) => ({ row: microOf(i.recipe.id), servings: i.servings ?? 1 }));
    if (rows.some((r) => !r.row)) continue;
    daysAllTrusted += 1;
    if (rows.some((r) => MICRO_KEYS.some(([, k]) => r.row![k] === null))) continue;
    daysAllKnown += 1;
    for (const [, k] of MICRO_KEYS) {
      const total = rows.reduce((s, r) => s + (r.row![k] as number) * r.servings, 0);
      const t = need.get(k)!;
      (ratios[k] ??= []).push(total / t.amount);
      if (total >= t.amount) met[k] = (met[k] ?? 0) + 1;
      if (t.upperLimit !== null && t.upperLimitScope && TOTAL_UL.has(t.upperLimitScope) && total > t.upperLimit) {
        aboveUl[k] = (aboveUl[k] ?? 0) + 1;
      }
    }
  }
  return {
    items: items.length,
    trustedItems: items.filter((i) => microOf(i.recipe.id)).length,
    days: plan.length,
    daysAllTrusted,
    daysAllKnown,
    met,
    aboveUl,
    ratios,
  };
}

// ACTIVITY_MULTIPLIERS=legacy (chapter 86, requires OUTPUT_NAME): the activity
// multipliers before chapter 86 (sedentary 1.2, light 1.375), to reproduce older runs.
const LEGACY_ACTIVITY = process.env.ACTIVITY_MULTIPLIERS === 'legacy';
if (LEGACY_ACTIVITY && !process.env.OUTPUT_NAME) {
  throw new Error('ACTIVITY_MULTIPLIERS=legacy needs OUTPUT_NAME (do not overwrite older results).');
}
// PROTEIN_RULE=legacy (chapter 87, requires OUTPUT_NAME): protein targets as before
// chapter 87 (25 % of energy and actual weight also for obese users losing weight).
const LEGACY_PROTEIN = process.env.PROTEIN_RULE === 'legacy';
// PROTEIN_RULE=ch87 (chapter 88, requires OUTPUT_NAME): the chapter 87 rule, whose
// upper protein limit is 35 % of energy for everyone (no 2 g/kg adjusted limit).
const CH87_PROTEIN = process.env.PROTEIN_RULE === 'ch87';
if ((LEGACY_PROTEIN || CH87_PROTEIN) && !process.env.OUTPUT_NAME) {
  throw new Error(`PROTEIN_RULE=${process.env.PROTEIN_RULE} needs OUTPUT_NAME (do not overwrite older results).`);
}
// Chapter 87: days above 2 g/kg adjusted body weight (EASO/EFAD/ECPO advise against
// prolonged intakes above it) are counted for obese profiles with a loss goal, under
// every rule. Since chapter 88 the current rule also checks it (proteinUpperLimitG).
let adviseAboveG: number | null = null;
const BEVERAGE_TAGS = new Set(['beverage', 'beverages', 'drink', 'drinks', 'cocktail', 'cocktails', 'smoothie', 'smoothies', 'shakes']);

/** mulberry32: small deterministic PRNG. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeProfiles(): Array<{ key: string; input: HealthInput }> {
  const rand = prng(SEED);
  const pick = <T>(items: readonly T[]) => items[Math.floor(rand() * items.length)];
  const uniform = (min: number, max: number) => min + rand() * (max - min);
  const profiles: Array<{ key: string; input: HealthInput }> = [];
  for (const { name, category, range } of GROUPS) {
    for (let i = 0; i < PER_CATEGORY; i += 1) {
      const gender = pick(GENDERS);
      const heightCm = Math.round(gender === 'male' ? uniform(160, 190) : uniform(150, 178));
      const age = Math.floor(uniform(18, 46));
      const [lo, hi] = range;
      const h = heightCm / 100;
      let weightKg = Math.round(uniform(lo, hi) * h * h * 10) / 10;
      // Rounding must not move the profile out of its category.
      while (bmiCategory(weightKg / (h * h)) !== category) {
        weightKg = Math.round((weightKg + (weightKg / (h * h) < lo ? 0.1 : -0.1)) * 10) / 10;
      }
      profiles.push({
        key: `${name}-${i + 1}`,
        input: {
          gender,
          age,
          heightCm,
          weightKg,
          activityLevel: pick(ACTIVITY_LEVELS),
          goal: pick(ALLOWED_GOALS[category]),
        },
      });
    }
  }
  return profiles;
}

function cuisineItems(plan: PlannedDay[]) {
  const recipes = plan.flatMap((d) => d.items.map((i) => i.recipe));
  return {
    any: recipes.filter((r) => CUISINES.some((c) => r.cuisines?.includes(c))).length,
    each: Object.fromEntries(CUISINES.map((c) => [c, recipes.filter((r) => r.cuisines?.includes(c)).length])),
  };
}

function within(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

/** view: 'as-planned' keeps the recipes as given; 'pdv' / 'grams' re-score with that nutrient source. */
function evaluate(
  plan: PlannedDay[],
  targets: NutritionTargets,
  view: 'as-planned' | 'pdv' | 'grams' = 'as-planned',
  full: Map<number, RecipeSummary> = new Map(),
) {
  const asViewed = (r: RecipeSummary) =>
    view === 'pdv' ? pdvOnly(r) : view === 'grams' ? (full.get(r.id) ?? r) : r;
  const ok = { calories: 0, protein: 0, fat: 0, carbohydrate: 0, saturatedFat: 0, sodium: 0, all: 0, fiber: 0, allWithFiber: 0 };
  let proteinPct = 0;
  let fatPct = 0;
  let carbPct = 0;
  let known = 0;
  let aboveAdvised = 0;
  let beverageBreakfasts = 0;
  const categories: Record<string, number> = {};
  const misses: Array<Record<string, unknown>> = [];
  for (const day of plan) {
    for (const item of day.items) {
      const c = item.recipe.category ?? 'null';
      categories[`${item.slot}:${c}`] = (categories[`${item.slot}:${c}`] ?? 0) + 1;
      if (item.slot === 'breakfast' && (item.recipe.tags ?? []).some((t) => BEVERAGE_TAGS.has(t))) {
        beverageBreakfasts += 1;
      }
    }
    const n = sumNutrients(day.items.map((i) => itemAsEaten({ recipe: asViewed(i.recipe), servings: i.servings })));
    if (!n) continue;
    known += 1;
    if (adviseAboveG !== null && n.proteinG > adviseAboveG) aboveAdvised += 1;
    const energy = n.proteinG * 4 + n.fatG * 9 + n.carbohydrateG * 4;
    proteinPct += (n.proteinG * 4) / energy;
    fatPct += (n.fatG * 9) / energy;
    carbPct += (n.carbohydrateG * 4) / energy;
    const p = proteinBounds(targets);
    const flags = {
      calories: day.withinTolerance,
      protein: within(n.proteinG, p.min, p.max),
      fat: within(n.fatG, targets.fatG.min, targets.fatG.max),
      carbohydrate: within(n.carbohydrateG, targets.carbohydrateG.min, targets.carbohydrateG.max),
      saturatedFat: n.saturatedFatG <= targets.saturatedFatMaxG,
      sodium: n.sodiumMg <= targets.sodiumMaxMg,
    };
    for (const [k, v] of Object.entries(flags)) if (v) ok[k as keyof typeof ok] += 1;
    if (Object.values(flags).every(Boolean)) ok.all += 1;
    // Chapter 99: fibre scored the same way in every run (unknown fibre = not met).
    const fiberMet = typeof n.fiberG === 'number' && n.fiberG >= fiberSugarLimits(day.targetCalories).fiberMinG;
    if (fiberMet) ok.fiber += 1;
    if (fiberMet && Object.values(flags).every(Boolean)) ok.allWithFiber += 1;
    if (DAY_DETAIL && !Object.values(flags).every(Boolean)) {
      const r = (x: number) => Math.round(x * 10) / 10;
      const side = (v: number, min: number, max: number) =>
        v < min ? { side: 'under', by: r(min - v) } : v > max ? { side: 'over', by: r(v - max) } : null;
      const failed: Record<string, unknown> = {};
      if (!flags.calories) failed.calories = { side: day.deviationPct < 0 ? 'under' : 'over', deviationPct: day.deviationPct };
      if (!flags.protein) failed.protein = side(n.proteinG, p.min, p.max);
      if (!flags.fat) failed.fat = side(n.fatG, targets.fatG.min, targets.fatG.max);
      if (!flags.carbohydrate) failed.carbohydrate = side(n.carbohydrateG, targets.carbohydrateG.min, targets.carbohydrateG.max);
      if (!flags.saturatedFat) failed.saturatedFat = side(n.saturatedFatG, 0, targets.saturatedFatMaxG);
      if (!flags.sodium) failed.sodium = side(n.sodiumMg, 0, targets.sodiumMaxMg);
      misses.push({
        day: day.dayIndex,
        totalCalories: day.totalCalories,
        targetCalories: day.targetCalories,
        proteinG: r(n.proteinG),
        proteinBounds: { min: p.min, max: p.max },
        proteinPctEnergy: r((n.proteinG * 400) / energy),
        failed,
      });
    }
  }
  const r1 = (x: number) => Math.round(x * 1000) / 10;
  const items = plan.flatMap((d) => d.items);
  // Chapter 98: fibre and sugar advice, as the API computes it (advice only; the plan is not changed by it).
  const fs = plan.map((d) => fiberSugarDay(
    d.items.map((i) => ({ ...recipeFiberSugar(i.recipe), servings: i.servings })),
    d.totalCalories,
    d.targetCalories,
  ));
  const fiberSugar = {
    items: items.length,
    itemsWithFiber: items.filter((i) => recipeFiberSugar(i.recipe).fiberG !== null).length,
    itemsWithSugar: items.filter((i) => recipeFiberSugar(i.recipe).sugarG !== null).length,
    daysWithFiber: fs.filter((d) => d.fiberG !== null).length,
    daysWithSugar: fs.filter((d) => d.sugarG !== null).length,
    daysMoreFiber: fs.filter((d) => d.advice.includes('more_fiber')).length,
    daysLessSugar: fs.filter((d) => d.advice.includes('less_sugar')).length,
    fiberG: fs.map((d) => d.fiberG),
    sugarG: fs.map((d) => d.sugarG),
    sugarPct: fs.map((d) => d.sugarPct),
    fiberMinG: fs[0]?.fiberMinG ?? null,
    sugarMaxG: fs[0]?.sugarMaxG ?? null,
  };
  const servings: Record<string, number> = {};
  for (const i of items) servings[String(i.servings)] = (servings[String(i.servings)] ?? 0) + 1;
  return {
    daysWithNutritionData: known,
    // Chapter 87: days above 2 g/kg adjusted weight (null: rule not relevant to the profile).
    daysProteinAboveAdvised: adviseAboveG !== null ? aboveAdvised : null,
    daysOk: ok,
    meanAbsDeviationPct: Math.round((plan.reduce((s, d) => s + Math.abs(d.deviationPct), 0) / plan.length) * 10) / 10,
    // Chapter 52: signed day deviations (for medians / shares), portions, item size vs slot target.
    deviationsPct: plan.map((d) => d.deviationPct),
    servings,
    maxItemToSlotRatio: Math.round(Math.max(...items.map((i) => (itemAsEaten(i).calories ?? 0) / i.targetCalories)) * 100) / 100,
    meanProteinPct: r1(proteinPct / (known || 1)),
    meanFatPct: r1(fatPct / (known || 1)),
    meanCarbohydratePct: r1(carbPct / (known || 1)),
    uniqueRecipes: new Set(plan.flatMap((d) => d.items.map((i) => i.recipe.id))).size,
    // Items whose normalized name already appeared earlier in the plan (chapter 51).
    sameNameRepeats:
      plan.flatMap((d) => d.items).length -
      new Set(plan.flatMap((d) => d.items.map((i) => recipeNameKey(i.recipe.name)))).size,
    // Items from the extended (Kaggle-only) catalogue, chapter 49.
    kaggleItems: plan.flatMap((d) => d.items).filter((i) => i.recipe.catalogue === 'foodcom_kaggle').length,
    beverageBreakfasts,
    slotCategories: categories,
    missedDays: DAY_DETAIL ? misses : undefined,
    fiberSugar,
  };
}

/** MICRO_CHECK: totals over profiles; medians of day total / RDA-AI per nutrient. */
function microSummary(rows: Array<Record<string, any>>, totalDays: number) {
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s[Math.floor((s.length - 1) / 2)] * 100) / 100 : null;
  };
  const part = (pick: (r: Record<string, any>) => any) => {
    const evals = rows.map(pick).filter(Boolean);
    const sum = (f: (e: any) => number) => evals.reduce((s, e) => s + f(e), 0);
    const keys = MICRO_KEYS.map(([, k]) => k);
    return {
      plans: evals.length,
      items: sum((e) => e.items),
      trustedItems: sum((e) => e.trustedItems),
      days: sum((e) => e.days),
      daysAllTrusted: sum((e) => e.daysAllTrusted),
      daysAllKnown: sum((e) => e.daysAllKnown),
      daysMet: Object.fromEntries(keys.map((k) => [k, sum((e) => e.met[k] ?? 0)])),
      daysAboveTotalUl: Object.fromEntries(keys.map((k) => [k, sum((e) => e.aboveUl[k] ?? 0)])),
      medianRatioToNeed: Object.fromEntries(keys.map((k) => [k, median(evals.flatMap((e) => e.ratios[k] ?? []))])),
    };
  };
  const trusted = rows.map((r) => r.micro.trustedOnly).filter(Boolean);
  const tsum = (f: (t: any) => number) => trusted.reduce((s, t) => s + f(t), 0);
  return {
    totalDays,
    candidates: rows.reduce((s, r) => s + r.candidates, 0),
    candidatesTrusted: rows.reduce((s, r) => s + (r.micro.candidatesTrustedPerSlot as number[]).reduce((a, b) => a + b, 0), 0),
    minTrustedCandidatesInASlot: Math.min(...rows.flatMap((r) => r.micro.candidatesTrustedPerSlot as number[])),
    profilesWithoutTrustedPlan: rows.filter((r) => !r.micro.trustedOnly).length,
    service: part((r) => r.micro.service),
    trustedOnly: {
      ...part((r) => r.micro.trustedOnly?.micro),
      daysAllOk: tsum((t) => t.macroAware.daysOk.all),
      daysAllOkWithFiber: tsum((t) => t.macroAware.daysOk.allWithFiber),
      daysCalories: tsum((t) => t.macroAware.daysOk.calories),
      meanAbsDeviationPct: trusted.length
        ? Math.round((tsum((t) => t.macroAware.meanAbsDeviationPct) / trusted.length) * 100) / 100 : null,
    },
    serviceDaysAllOk: rows.reduce((s, r) => s + r.macroAware.daysOk.all, 0),
    serviceDaysAllOkWithFiber: rows.reduce((s, r) => s + r.macroAware.daysOk.allWithFiber, 0),
    serviceMeanAbsDeviationPct: Math.round((rows.reduce((s, r) => s + r.macroAware.meanAbsDeviationPct, 0) / rows.length) * 100) / 100,
  };
}

/** DAY_DETAIL: protein share of energy (grams view) of the candidates of each slot. */
function candidateProtein(candidates: RecipeSummary[][], layout: Array<{ slot: string }>) {
  const q = (xs: number[], f: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s[Math.floor(f * (s.length - 1))] * 10) / 10 : null;
  };
  return layout.map((spec, i) => {
    const shares = candidates[i]
      .map((r) => recipeNutrients(r))
      .filter((n): n is NonNullable<typeof n> => !!n)
      .map((n) => {
        const e = n.proteinG * 4 + n.fatG * 9 + n.carbohydrateG * 4;
        return e > 0 ? (n.proteinG * 400) / e : 0;
      });
    return {
      slot: spec.slot,
      n: shares.length,
      p10: q(shares, 0.1),
      median: q(shares, 0.5),
      p90: q(shares, 0.9),
      atLeast25Pct: shares.filter((x) => x >= 25).length,
    };
  });
}

/** Chapter 52: one block per planner variant (1 serving vs each tuning). */
/**
 * Chapter 94 (REBALANCE=1): on the portion plan of the service, the user sets
 * one dish of a day to each other ADJUSTABLE_SERVING_OPTIONS value in turn.
 * Each change is scored as the day would be without adjusting the other dishes
 * and with rebalanceServings (what PATCH ... adjustOthers=true does).
 */
function rebalanceCheck(plan: PlannedDay[], dailyTarget: number, targets: NutritionTargets) {
  const counts = {
    changes: 0,
    // Days that met every target before the change (the base the change starts from).
    startDaysAllOk: plan.filter((d) => dayPenalty(d.items.map(itemAsEaten), dailyTarget, targets) === 0).length,
    without: { withinCalories: 0, allOk: 0, absDeviationPctSum: 0 },
    adjusted: { withinCalories: 0, allOk: 0, absDeviationPctSum: 0 },
    otherDishesChanged: 0,
    changesWithOthersChanged: 0,
    servingsMoved: 0,
    msTotal: 0,
    msMax: 0,
  };
  const score = (servings: number[], items: PlannedDay['items'], into: typeof counts.without) => {
    const eaten = items.map((item, i) => scaleRecipe(item.recipe, servings[i]));
    const total = eaten.reduce((s, r) => s + (r.calories ?? 0), 0);
    const deviation = Math.abs(total - dailyTarget) / dailyTarget;
    if (deviation <= DAILY_TOLERANCE + 1e-9) into.withinCalories += 1;
    if (dayPenalty(eaten, dailyTarget, targets) === 0) into.allOk += 1;
    into.absDeviationPctSum += deviation * 100;
  };
  for (const day of plan) {
    const start = day.items.map((item) => item.servings ?? 1);
    day.items.forEach((_, index) => {
      for (const value of ADJUSTABLE_SERVING_OPTIONS) {
        if (value === start[index]) continue;
        const set = start.slice();
        set[index] = value;
        counts.changes += 1;
        score(set, day.items, counts.without);
        const t = performance.now();
        const chosen = rebalanceServings(
          day.items.map((item, i) => ({ recipe: item.recipe, servings: set[i] })), index, dailyTarget, targets,
        );
        const ms = performance.now() - t;
        counts.msTotal += ms;
        counts.msMax = Math.max(counts.msMax, ms);
        score(chosen, day.items, counts.adjusted);
        const changed = chosen.filter((s, i) => s !== set[i]).length;
        counts.otherDishesChanged += changed;
        if (changed) counts.changesWithOthersChanged += 1;
        counts.servingsMoved += chosen.reduce((s, v, i) => s + Math.abs(v - set[i]), 0);
      }
    });
  }
  return counts;
}

function rebalanceSummary(rows: Array<Record<string, any>>) {
  const all = rows.map((r) => (Object.values(r.portions)[0] as Record<string, any>).rebalance);
  const sum = (f: (c: Record<string, any>) => number) => all.reduce((s, c) => s + f(c), 0);
  const changes = sum((c) => c.changes);
  const pct = (x: number) => Math.round((x / changes) * 1000) / 10;
  const side = (k: 'without' | 'adjusted') => ({
    withinCalories: sum((c) => c[k].withinCalories),
    withinCaloriesShare: pct(sum((c) => c[k].withinCalories)),
    allOk: sum((c) => c[k].allOk),
    allOkShare: pct(sum((c) => c[k].allOk)),
    meanAbsDeviationPct: Math.round((sum((c) => c[k].absDeviationPctSum) / changes) * 100) / 100,
  });
  return {
    servingOptions: ADJUSTABLE_SERVING_OPTIONS,
    changes,
    startDaysAllOk: sum((c) => c.startDaysAllOk),
    without: side('without'),
    adjusted: side('adjusted'),
    changesWithOthersChanged: sum((c) => c.changesWithOthersChanged),
    meanOtherDishesChanged: Math.round((sum((c) => c.otherDishesChanged) / changes) * 100) / 100,
    meanServingsMoved: Math.round((sum((c) => c.servingsMoved) / changes) * 100) / 100,
    meanMs: Math.round((sum((c) => c.msTotal) / changes) * 100) / 100,
    maxMs: Math.round(Math.max(...all.map((c) => c.msMax)) * 100) / 100,
  };
}

function portionSummary(rows: Array<Record<string, any>>, totalDays: number) {
  const r1 = (x: number) => Math.round(x * 1000) / 10;
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const block = (evals: Array<ReturnType<typeof evaluate>>) => {
    const devs = evals.flatMap((e) => e.deviationsPct);
    const abs = devs.map(Math.abs);
    const servings: Record<string, number> = {};
    for (const e of evals) for (const [k, v] of Object.entries(e.servings)) servings[k] = (servings[k] ?? 0) + v;
    const items = Object.values(servings).reduce((a, b) => a + b, 0);
    const okKeys = ['calories', 'protein', 'fat', 'carbohydrate', 'saturatedFat', 'sodium', 'all', 'fiber', 'allWithFiber'] as const;
    return {
      daysAllOk: evals.reduce((s, e) => s + e.daysOk.all, 0),
      share: r1(evals.reduce((s, e) => s + e.daysOk.all, 0) / totalDays),
      daysOk: Object.fromEntries(okKeys.map((k) => [k, evals.reduce((s, e) => s + e.daysOk[k], 0)])),
      daysProteinAboveAdvised: evals.reduce((s, e) => s + (e.daysProteinAboveAdvised ?? 0), 0),
      daysWithAdvisedLimit: evals.filter((e) => e.daysProteinAboveAdvised !== null).length * DAYS,
      meanAbsDeviationPct: Math.round((abs.reduce((a, b) => a + b, 0) / abs.length) * 100) / 100,
      medianAbsDeviationPct: Math.round(median(abs) * 100) / 100,
      p90AbsDeviationPct: [...abs].sort((a, b) => a - b)[Math.floor(0.9 * (abs.length - 1))],
      maxAbsDeviationPct: Math.max(...abs),
      meanDeviationPct: Math.round((devs.reduce((a, b) => a + b, 0) / devs.length) * 100) / 100,
      daysWithin5Pct: abs.filter((x) => x <= 5).length,
      daysWithin2Pct: abs.filter((x) => x <= 2).length,
      servings,
      itemsNotOneServingShare: r1((items - (servings['1'] ?? 0)) / items),
      maxItemToSlotRatio: Math.max(...evals.map((e) => e.maxItemToSlotRatio)),
    };
  };
  const keys = Object.keys(rows[0].portions);
  return {
    baselineMacro: block(rows.map((r) => r.macroAware)),
    baselineCalorieOnly: block(rows.map((r) => r.calorieOnlyEval)),
    tunings: Object.fromEntries(
      keys.map((k) => [k, {
        macro: block(rows.map((r) => r.portions[k].macroAware)),
        calorieOnly: block(rows.map((r) => r.portions[k].calorieOnly)),
        meanPlanMs: Math.round(rows.reduce((s, r) => s + r.portions[k].planMs, 0) / rows.length),
        sameRecipesAsBaselineShare: r1(
          rows.reduce((s, r) => s + (r.portions[k].recipeIds as number[]).filter((id, i) => r.planRecipeIds[i] === id).length, 0) /
            rows.reduce((s, r) => s + r.planRecipeIds.length, 0),
        ),
      }]),
    ),
  };
}

async function main() {
  const baseUrl = process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001';
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok && ((await res.json()) as { status?: string }).status === 'ready') break;
    } catch {
      // not ready
    }
    if (attempt > 120) throw new Error('ML service did not become ready.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  const config = {
    get: (key: string, fallback?: unknown) =>
      key === 'ML_SERVICE_URL' ? baseUrl : key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback,
  } as unknown as ConfigService;
  const ml = new MlClientService(config);
  const layout = slotLayout(MEALS);
  const results: Record<string, unknown>[] = [];
  for (const profile of makeProfiles()) {
    const metrics = calculateHealthMetrics({ ...profile.input, conditions: CONDITIONS }, LEGACY_ACTIVITY ? LEGACY_ACTIVITY_MULTIPLIERS : ACTIVITY_MULTIPLIERS);
    const { goal, weightKg, heightCm } = profile.input;
    const m = LEGACY_PROTEIN
      ? macroTargets(metrics.targetDailyCalories, goal, weightKg)
      : metrics.macroTargets;
    adviseAboveG = usesAdjustedWeightProtein(goal, weightKg, heightCm)
      ? OBESE_LOSS_PROTEIN.adviseAgainstAboveGPerAdjustedKg * adjustedBodyWeightKg(weightKg, heightCm)
      : null;
    const targets: NutritionTargets = {
      proteinG: m.proteinG,
      proteinUpperLimitG: CH87_PROTEIN
        ? Math.round((ENERGY_SHARE_LIMITS.protein.max * metrics.targetDailyCalories) / 4)
        : m.proteinUpperLimitG,
      fatG: m.fatG,
      carbohydrateG: m.carbohydrateG,
      saturatedFatMaxG: SAT_FAT_SHARE === null
        ? m.saturatedFatMaxG
        : Math.min(m.saturatedFatMaxG, Math.round((SAT_FAT_SHARE * metrics.targetDailyCalories) / 9)),
      sodiumMaxMg: Math.min(m.sodiumMaxMg, SODIUM_LIMIT ?? Infinity),
      ...(FIBER_TARGET ? { fiberMinG: metrics.macroTargets.fiberMinG } : {}),
    };
    const t0 = Date.now();
    const fetchSlot = (
      spec: (typeof layout)[number],
      extra: { exclude?: number[]; relaxed?: boolean; dailyCalories?: number; targets?: NutritionTargets } = {},
    ) =>
        ml.profileRecommendations({
          categories: extra.relaxed ? RELAXED_CATEGORIES : SLOT_CATEGORIES[spec.slot],
          ...(extra.exclude ? { excludeRecipeIds: extra.exclude } : {}),
          targetCaloriesPerMeal: slotTargetCalories(extra.dailyCalories ?? metrics.targetDailyCalories, spec),
          targetMacroShares: MACRO_AWARE
            ? targetMacroShares(extra.targets ?? targets, extra.dailyCalories ?? metrics.targetDailyCalories)
            : undefined,
          strict: true,
          excludedIngredients: EXCLUDED.length ? EXCLUDED : undefined,
          dietary: DIETARY.length ? DIETARY : undefined,
          maxCookMinutes: MAX_MINUTES ?? undefined,
          limit: CANDIDATES_PER_SLOT,
          ...(MICRO_PREF || PREVIOUS_PLAN ? { includeMicronutrients: true } : {}),
          ...(MICRO_RICH
            ? { micronutrientRich: { limit: MICRO_RICH, needs: planMicronutrientGoals(metrics.micronutrientTargets) } }
            : {}),
          ...(CUISINES.length
            ? {
                cuisines: CUISINES,
                ...(CUISINE_PLANNER ? { perCuisineLimit: Math.max(25, Math.floor(200 / CUISINES.length)) } : {}),
              }
            : {}),
        });
    const candidates = await Promise.all(layout.map((spec) => fetchSlot(spec)));
    const t1 = Date.now();
    const stepSevenOnly = MICRO_RICH > 0 && MICRO_RICH_MODE === 'step7';
    const base = {
      targetDailyCalories: metrics.targetDailyCalories, days: DAYS, mealsPerDay: MEALS,
      candidates: stepSevenOnly ? candidates.map((list) => splitMicronutrientRich(list).usual) : candidates,
      ...(CUISINES.length && CUISINE_PLANNER ? { cuisines: CUISINES } : {}),
    };
    if (COMPARE_GRAMS) {
      const full = new Map(candidates.flat().map((r) => [r.id, r]));
      const withGrams = candidates.flat().filter((r) => r.nutrition).length;
      const pdvBase = { ...base, candidates: candidates.map((slot) => slot.map(pdvOnly)) };
      const tp = Date.now();
      const pdvPlan = buildMealPlan({ ...pdvBase, nutritionTargets: targets });
      const tg = Date.now();
      const gramsPlan = buildMealPlan({ ...base, nutritionTargets: targets });
      const te = Date.now();
      const compared = {
        key: profile.key,
        input: profile.input,
        bmiCategory: metrics.bmiCategory,
        targetDailyCalories: metrics.targetDailyCalories,
        macroTargets: m,
        candidates: candidates.flat().length,
        candidatesWithGrams: withGrams,
        planMs: { pdv: tg - tp, grams: te - tg },
        pdvPlanScoredPdv: evaluate(pdvPlan, targets, 'pdv'),
        pdvPlanScoredGrams: evaluate(pdvPlan, targets, 'grams', full),
        gramsPlanScoredGrams: evaluate(gramsPlan, targets, 'grams', full),
        sameRecipesShare:
          pdvPlan.flatMap((d) => d.items.map((i) => i.recipe.id))
            .filter((id, k) => gramsPlan.flatMap((d) => d.items.map((i) => i.recipe.id))[k] === id).length /
          (DAYS * MEALS),
      };
      results.push(compared);
      console.log(
        `${profile.key}: pdv/pdv ${compared.pdvPlanScoredPdv.daysOk.all}/7, pdv/grams ${compared.pdvPlanScoredGrams.daysOk.all}/7, ` +
          `grams/grams ${compared.gramsPlanScoredGrams.daysOk.all}/7 (grams on ${withGrams}/${compared.candidates})`,
      );
      continue;
    }
    if (PREVIOUS_PLAN) {
      const goals = planMicronutrientGoals(metrics.micronutrientTargets);
      const service = (c: RecipeSummary[][]) => buildMealPlan({
        ...base, candidates: c, nutritionTargets: targets, servingOptions: SERVING_OPTIONS, micronutrientGoals: goals,
      });
      const plain = (position: number, mode: string) =>
        fetchSlot(layout[position], { relaxed: mode === 'relaxed' });
      const first = await planWithFallbacks(layout.length, false,
        (position, mode) => (mode === 'strict' ? Promise.resolve(candidates[position]) : plain(position, mode)), service);
      const dishesOf = (...plans: Array<{ days: PlannedDay[] }>) => previousDishes(plans.flatMap((plan) =>
        plan.days.flatMap((d) => d.items.map((i) => ({ recipeId: i.recipe.id, recipeName: i.recipe.name })))));
      const prev = dishesOf(first);
      // ch.107 as in the service: avoid the dishes of the two latest plans, target guard (planAvoidingPrevious).
      const next = (avoid: ReturnType<typeof dishesOf>, guard: boolean) => {
        const fetchAvoiding = (position: number, mode: CandidateMode) => (mode === 'avoid-previous'
          ? fetchSlot(layout[position], { exclude: [...avoid.ids] }).then((r) => withoutPreviousDishes(r, avoid))
          : plain(position, mode));
        return guard
          ? planAvoidingPrevious(layout.length, true, fetchAvoiding, service, targets)
          : planWithFallbacks(layout.length, true, fetchAvoiding, service).then((r) => ({ ...r, replacedDays: [] as number[], guardRan: false }));
      };
      const ta = Date.now();
      const before = await planWithFallbacks(layout.length, false, plain, service);
      const tb = Date.now();
      // Without the guard (first ch.107 version, for comparison).
      const unguarded = await next(prev, false);
      const tc = Date.now();
      const after = await next(prev, true);
      const td = Date.now();
      const third = await next(dishesOf(first, after), true);
      const te = Date.now();
      const fourth = await next(dishesOf(after, third), true);
      const tf = Date.now();
      const overlap = (plan: PlannedDay[]) => {
        const items = plan.flatMap((d) => d.items);
        const names = (x: { days: PlannedDay[] }) => new Set(x.days.flatMap((d) => d.items.map((i) => recipeNameKey(i.recipe.name))));
        const n2 = names(after);
        const n3 = names(third);
        return {
          items: items.length,
          sameId: items.filter((i) => prev.ids.has(i.recipe.id)).length,
          sameName: items.filter((i) => prev.names.has(recipeNameKey(i.recipe.name))).length,
          sameNameAsSecond: items.filter((i) => n2.has(recipeNameKey(i.recipe.name))).length,
          sameNameAsThird: items.filter((i) => n3.has(recipeNameKey(i.recipe.name))).length,
        };
      };
      const side = (run: { days: PlannedDay[]; modes: string[]; replacedDays?: number[]; guardRan?: boolean }, ms: number | null) => ({
        ms, modes: run.modes, replacedDays: run.replacedDays ?? [], guardRan: run.guardRan ?? false,
        overlap: overlap(run.days), macroAware: evaluate(run.days, targets),
      });
      const row = {
        key: profile.key, input: profile.input, bmiCategory: metrics.bmiCategory,
        targetDailyCalories: metrics.targetDailyCalories,
        first: side(first, null), secondBefore: side(before, tb - ta), secondUnguarded: side(unguarded, tc - tb),
        secondAfter: side(after, td - tc), thirdAfter: side(third, te - td), fourthAfter: side(fourth, tf - te),
      };
      results.push(row);
      const f = (x: ReturnType<typeof side>) => `${x.macroAware.daysOk.allWithFiber}/7 same ${x.overlap.sameName}/${x.overlap.items}`;
      console.log(`${profile.key}: first ${f(row.first)} | before ${f(row.secondBefore)} | unguarded ${f(row.secondUnguarded)} | after ${f(row.secondAfter)} replaced ${after.replacedDays.length} | third ${f(row.thirdAfter)} | fourth ${f(row.fourthAfter)}`);
      continue;
    }
    const macroPlan = buildMealPlan({ ...base, nutritionTargets: targets });
    const t2 = Date.now();
    let micro: Record<string, unknown> | undefined;
    if (MICRO_CHECK) {
      const trustedCandidates = candidates.map((slot) => slot.filter((r) => microOf(r.id)));
      const possible = trustedCandidates.every((slot) => slot.length > 0);
      const trustedPlan = possible ? buildMealPlan({ ...base, candidates: trustedCandidates, nutritionTargets: targets }) : null;
      micro = {
        candidatesTrustedPerSlot: trustedCandidates.map((slot) => slot.length),
        service: microEval(macroPlan, profile.input),
        trustedOnly: trustedPlan
          ? { macroAware: evaluate(trustedPlan, targets), micro: microEval(trustedPlan, profile.input) }
          : null,
      };
    }
    let microPref: Record<string, any> | undefined;
    if (MICRO_PREF) {
      const goals = planMicronutrientGoals(metrics.micronutrientTargets);
      const service = { ...base, nutritionTargets: targets, servingOptions: SERVING_OPTIONS };
      const side = (plan: PlannedDay[], planMs: number) => ({
        planMs, macroAware: evaluate(plan, targets), micro: microPrefEval(plan, goals),
      });
      const ta = Date.now();
      const before = buildMealPlan(service);
      const tb = Date.now();
      const after = buildMealPlan({
        ...service, micronutrientGoals: goals,
        micronutrientKnownFirst: KNOWN_FIRST, micronutrientKnownFirstSlack: KNOWN_FIRST_SLACK, micronutrientDiagnostics: knownFirstDiagnostics.after,
        ...(stepSevenOnly ? { micronutrientCandidates: candidates.map((list) => splitMicronutrientRich(list).rich) } : {}),
      });
      const tc = Date.now();
      const ids = (plan: PlannedDay[]) => plan.flatMap((d) => d.items.map((i) => `${i.recipe.id}x${i.servings}`));
      const afterIds = ids(after);
      microPref = {
        goals,
        candidatesWithEstimate: candidates.flat().filter((r) => r.estimatedMicronutrients).length,
        itemsChanged: ids(before).filter((id, k) => afterIds[k] !== id).length,
        before: side(before, tb - ta),
        after: side(after, tc - tb),
      };
      if (SIDE_FOODS) {
        const reserved = reserveTargets(targets);
        const dishKcal = dishCalories(metrics.targetDailyCalories);
        const sideCandidates = await Promise.all(
          layout.map((spec) => fetchSlot(spec, { dailyCalories: dishKcal, targets: reserved })),
        );
        const td = Date.now();
        const dishInput = {
          ...service,
          targetDailyCalories: dishKcal,
          nutritionTargets: reserved,
          micronutrientKnownFirst: KNOWN_FIRST, micronutrientKnownFirstSlack: KNOWN_FIRST_SLACK,
          candidates: stepSevenOnly ? sideCandidates.map((list) => splitMicronutrientRich(list).usual) : sideCandidates,
          micronutrientGoals: goals,
          ...(stepSevenOnly ? { micronutrientCandidates: sideCandidates.map((list) => splitMicronutrientRich(list).rich) } : {}),
        };
        const dishPlanUsual = buildMealPlan({ ...dishInput, micronutrientDiagnostics: knownFirstDiagnostics.dishes });
        const foods = sideFoodsForConditions(
          allowedSideFoods({ dietary: DIETARY, excludedIngredients: EXCLUDED }, sideFoodTable(SIDE_FOOD_TABLE)), CONDITIONS);
        const upperLimits = sideFoodUpperLimits(metrics.micronutrientTargets);
        let dishPlan = dishPlanUsual;
        if (MERGE_KNOWN) {
          // ch.118: the service's functions (buildKnownPlan, mergeKnownDays, sideDayCheck).
          mergeStats.plans += 1;
          mergeStats.days += dishPlanUsual.length;
          const known = buildKnownPlan(dishInput, dishPlanUsual);
          if (!known) mergeStats.knownPlanFailed += 1;
          dishPlan = mergeKnownDays(dishPlanUsual, known, sideDayCheck({
            dailyCalories: metrics.targetDailyCalories, targets, goals, upperLimits, foods,
          }), mergeStats, (dishInput as { cuisines?: readonly string[] }).cuisines ?? []);
        }
        if (conditionsPreferDishes(CONDITIONS)) {
          const fresh = () => sideDayCheck({ dailyCalories: metrics.targetDailyCalories, targets, goals, upperLimits, foods });
          const before = dishPlan;
          dishPlan = preferPointsDishes(dishInput, before, (recipe) => 1000 * conditionPoints(
            recipe, CONDITIONS, { goals, sugarMaxG: metrics.macroTargets.sugarMaxG }), fresh(), upperLimits);
          const onTarget = [before, dishPlan].map((plan, side) => {
            const check = fresh();
            const stats = side === 0 ? conditionStats.before : conditionStats.after;
            return plan.map((day) => {
              const ok = check.meets(day);
              check.accept(day);
              const eaten = day.items.map(itemAsEaten);
              const { amounts, known } = knownMicronutrients(eaten);
              stats.days += 1;
              stats.daysOnTarget += ok ? 1 : 0;
              stats.dishesWithEstimate += known;
              for (const { recipe } of day.items) {
                const limited = limitedFoods(recipe.ingredients, CONDITIONS);
                stats.dishes += 1;
                stats.dishesWithLimitedFood += limited.length > 0 ? 1 : 0;
                for (const name of limited) stats.limitedFoods[name] = (stats.limitedFoods[name] ?? 0) + 1;
                stats.dishesWithRedMeat += hasRedOrOrganMeat(recipe.ingredients) ? 1 : 0;
              }
              for (const r of eaten) {
                if (typeof r.nutrition?.sugarG === 'number') stats.sugarG += r.nutrition.sugarG;
                else stats.sugarUnknownDishes += 1;
              }
              stats.iron += amounts.iron / goals.iron!;
              stats.calcium += amounts.calcium / goals.calcium!;
              stats.vitaminD += amounts.vitaminD / goals.vitaminD!;
              if (Object.entries(upperLimits).some(([k, v]) => amounts[k as keyof typeof amounts] > v!)) stats.daysAboveUpperLimit += 1;
              return ok;
            });
          });
          conditionStats.daysLost += onTarget[0].filter((ok, i) => ok && !onTarget[1][i]).length;
          conditionStats.dishesChanged += before.flatMap((day, d) =>
            day.items.filter((item, i) => item.recipe.id !== dishPlan[d].items[i].recipe.id)).length;
        }
        if (BLOOD_TYPE_CHECK) {
          const check = () => sideDayCheck({ dailyCalories: metrics.targetDailyCalories, targets, goals, upperLimits, foods });
          const onTarget = (plan: PlannedDay[]) => {
            const fresh = check();
            return plan.map((day) => { const ok = fresh.meets(day); fresh.accept(day); return ok; });
          };
          const offDays = onTarget(dishPlan);
          for (const type of BLOOD_TYPES) {
            const stats = bloodStats[type];
            const started = Date.now();
            const preferred = preferPointsDishes(
              dishInput, dishPlan, (recipe) => bloodTypePoints(recipe.ingredients, type), check());
            stats.planMs += Date.now() - started;
            const onDays = onTarget(preferred);
            for (const [key, plan, ok] of [['off', dishPlan, offDays], ['on', preferred, onDays]] as const) {
              for (const item of plan.flatMap((day) => day.items)) {
                const match = bloodTypeMatch(item.recipe.ingredients, type);
                stats[key].dishes += 1;
                stats[key].points += match.recommended.length - match.avoid.length;
                if (match.recommended.length > 0) stats[key].dishesWithRecommended += 1;
                if (match.avoid.length > 0) stats[key].dishesWithAvoid += 1;
                if (item.recipe.estimatedMicronutrients) stats[key].dishesWithEstimate += 1;
              }
              stats[key].daysOnTarget += ok.filter(Boolean).length;
            }
            stats.days += dishPlan.length;
            stats.daysLost += offDays.filter((ok, i) => ok && !onDays[i]).length;
            stats.dishesChanged += dishPlan.flatMap((day, d) =>
              day.items.filter((item, i) => item.recipe.id !== preferred[d].items[i].recipe.id)).length;
          }
        }
        const usage = new Map<string, number>();
        const choices: Array<ReturnType<typeof chooseSideFoods>> = [];
        const alternatives: string[][] = [];
        const altDiag: SideDiagnosis[] = [];
        const withSides: PlannedDay[] = dishPlan.map((day) => {
          const context = {
            dishes: day.items.map(itemAsEaten),
            dailyCalories: metrics.targetDailyCalories,
            targets, goals, upperLimits, foods, adjustOther: SIDE_ALT_ADJUST,
          };
          const choice = chooseSideFoods({ ...context, usage });
          choices.push(choice);
          if (SIDE_DAY_DUMP) {
            sideDayDump.push({
              profile: profile.key, dayIndex: day.dayIndex,
              dishes: context.dishes.map((r) => ({
                id: r.id, calories: r.calories, nutrition: r.nutrition, nutritionPdv: r.nutritionPdv,
                estimatedMicronutrients: r.estimatedMicronutrients,
              })),
              dailyCalories: context.dailyCalories, targets, goals, upperLimits,
              usageBefore: Object.fromEntries(usage),
              chosen: choice.sides.map((x) => `${x.food.key}x${x.portions}`),
              shortfallBefore: choice.shortfallBefore, shortfallAfter: choice.shortfallAfter,
              penalty: choice.penalty, withinTolerance: choice.withinTolerance,
            });
          }
          for (const stored of storeSideFoods(choice.sides, context)) {
            alternatives.push((stored.alternatives ?? []).map((a) => `${stored.key}>${a.key}x${a.portions}${a.adjust ? `+${a.adjust.key}x${a.adjust.portions}` : ''}`));
          }
          if (SIDE_ALT_DIAG) choice.sides.forEach((_, k) => altDiag.push(diagnoseSide(context, choice.sides, k)));
          for (const s of choice.sides) usage.set(s.food.key, (usage.get(s.food.key) ?? 0) + 1);
          const total = day.totalCalories + choice.calories;
          return {
            ...day,
            targetCalories: metrics.targetDailyCalories,
            totalCalories: total,
            deviationPct: Math.round(((total - metrics.targetDailyCalories) / metrics.targetDailyCalories) * 10000) / 100,
            withinTolerance: choice.withinTolerance,
            items: [
              ...day.items,
              ...choice.sides.map((s, k) => ({
                position: day.items.length + k, slot: day.items[0].slot, targetCalories: 0, score: 0,
                recipe: sideFoodRecipe(s.food, s.portions), servings: 1,
              })),
            ],
          };
        });
        const te = Date.now();
        microPref.side = {
          ...side(withSides, te - td),
          dishesOnly: side(dishPlan, te - td),
          // ch.118: rank score of the dishes (higher = suits the person better) and repeated names.
          meanDishScore: dishPlan.flatMap((d) => d.items).reduce((t, i) => t + i.score, 0) / dishPlan.flatMap((d) => d.items).length,
          cuisineDishes: dishPlan.flatMap((d) => d.items).filter((i) => CUISINES.some((c) => i.recipe.cuisines?.includes(c))).length,
          repeatedNames: (() => {
            const keys = dishPlan.flatMap((d) => d.items.map((i) => recipeNameKey(i.recipe.name)));
            return keys.length - new Set(keys).size;
          })(),
          allowedFoods: foods.length,
          sideCalories: choices.map((c) => Math.round(c.calories)),
          sideFoods: choices.map((c) => c.sides.map((s) => `${s.food.key}x${s.portions}`)),
          shortfallDishes: choices.map((c) => c.shortfallBefore),
          shortfallWithSides: choices.map((c) => c.shortfallAfter),
          daysWithoutSide: choices.filter((c) => c.sides.length === 0).length,
          maxDaysOneFood: Math.max(0, ...usage.values()),
          alternatives,
          ...(SIDE_ALT_DIAG ? { altDiag } : {}),
        };
      }
    }
    const calorieOnly = buildMealPlan(base);
    const result = {
      key: profile.key,
      input: profile.input,
      bmi: metrics.bmi,
      bmiCategory: metrics.bmiCategory,
      targetDailyCalories: metrics.targetDailyCalories,
      calorieFloorApplied: metrics.calorieFloorApplied,
      macroTargets: m,
      fetchMs: t1 - t0,
      planMs: t2 - t1,
      candidates: candidates.flat().length,
      candidatesKaggle: candidates.flat().filter((r) => r.catalogue === 'foodcom_kaggle').length,
      // Candidates and planned items without all five nutrients (chapter 78).
      candidatesUnchecked: candidates.flat().filter((r) => !recipeNutrients(r)).length,
      planItemsUnchecked: macroPlan.flatMap((d) => d.items).filter((i) => !recipeNutrients(i.recipe)).length,
      // Candidates repeating a name already earlier in the same slot list (chapter 51).
      candidateSameNameRepeats: candidates.reduce(
        (s, slot) => s + slot.length - new Set(slot.map((r) => recipeNameKey(r.name))).size,
        0,
      ),
      planRecipeIds: macroPlan.flatMap((d) => d.items.map((i) => i.recipe.id)),
      candidateProtein: DAY_DETAIL ? candidateProtein(candidates, layout) : undefined,
      macroAware: evaluate(macroPlan, targets),
      micro,
      microPref,
      calorieOnlyDaysAllOk: evaluate(calorieOnly, targets).daysOk.all,
      calorieOnlyEval: PORTIONS ? evaluate(calorieOnly, targets) : undefined,
      portions: PORTIONS
        ? Object.fromEntries(
            SERVING_GRID.map((tuning) => {
              const ts = Date.now();
              const plan = buildMealPlan({ ...base, nutritionTargets: targets, servingOptions: SERVING_OPTIONS, servingTuning: tuning });
              const calorieOnlyPortions = buildMealPlan({ ...base, servingOptions: SERVING_OPTIONS, servingTuning: tuning });
              return [tuningKey(tuning), {
                planMs: Date.now() - ts,
                recipeIds: plan.flatMap((d) => d.items.map((i) => i.recipe.id)),
                // Chapter 83: planned dishes of each cuisine, and of any.
                cuisineItems: CUISINES.length ? cuisineItems(plan) : undefined,
                macroAware: evaluate(plan, targets),
                calorieOnly: evaluate(calorieOnlyPortions, targets),
                rebalance: REBALANCE ? rebalanceCheck(plan, metrics.targetDailyCalories, targets) : undefined,
              }];
            }),
          )
        : undefined,
    };
    results.push(result);
    const extra = PORTIONS
      ? ' | portions ' + Object.entries(result.portions as Record<string, any>).map(([k, v]) => `${k}=${v.macroAware.daysOk.all}/7 dev ${v.macroAware.meanAbsDeviationPct}%`).join(' ')
      : '';
    if (microPref) {
      console.log(`  microPref: daysOk ${microPref.before.macroAware.daysOk.all} -> ${microPref.after.macroAware.daysOk.all}, known dishes ${microPref.before.micro.knownItems} -> ${microPref.after.micro.knownItems}, changed ${microPref.itemsChanged}, ${microPref.after.planMs} ms`);
    }
    console.log(`${profile.key} ${profile.input.goal} ${metrics.targetDailyCalories} kcal: ${result.macroAware.daysOk.all}/7 dev ${result.macroAware.meanAbsDeviationPct}% (calorie-only ${result.calorieOnlyDaysAllOk}/7)${extra}`);
  }
  const previousSummary = (rows: Array<Record<string, any>>) => {
    const totalDays = rows.length * DAYS;
    const sides = ['first', 'secondBefore', 'secondUnguarded', 'secondAfter', 'thirdAfter', 'fourthAfter'] as const;
    const out: Record<string, unknown> = { totalDays };
    for (const k of sides) {
      const days = rows.flatMap((r) => r[k].macroAware.deviationsPct as number[]);
      out[k] = {
        daysAllOk: rows.reduce((s, r) => s + r[k].macroAware.daysOk.all, 0),
        daysAllWithFiber: rows.reduce((s, r) => s + r[k].macroAware.daysOk.allWithFiber, 0),
        daysCalories: rows.reduce((s, r) => s + r[k].macroAware.daysOk.calories, 0),
        meanAbsDeviationPct: Math.round((days.reduce((s, d) => s + Math.abs(d), 0) / days.length) * 100) / 100,
        items: rows.reduce((s, r) => s + r[k].overlap.items, 0),
        sameIdAsFirst: rows.reduce((s, r) => s + r[k].overlap.sameId, 0),
        sameNameAsFirst: rows.reduce((s, r) => s + r[k].overlap.sameName, 0),
        sameNameAsSecond: rows.reduce((s, r) => s + r[k].overlap.sameNameAsSecond, 0),
        sameNameAsThird: rows.reduce((s, r) => s + r[k].overlap.sameNameAsThird, 0),
        replacedDays: rows.reduce((s, r) => s + r[k].replacedDays.length, 0),
        plansGuardRan: rows.filter((r) => r[k].guardRan).length,
        plansIdenticalToFirst: rows.filter((r) => r[k].overlap.sameId === r[k].overlap.items).length,
        slotsStrict: rows.reduce((s, r) => s + r[k].modes.filter((m: string) => m === 'strict').length, 0),
        slotsRelaxed: rows.reduce((s, r) => s + r[k].modes.filter((m: string) => m === 'relaxed').length, 0),
        plansWithFallback: k !== 'first' && k !== 'secondBefore' ? rows.filter((r) => r[k].modes.some((m: string) => m !== 'avoid-previous')).length : undefined,
        meanMs: k === 'first' ? undefined : Math.round(rows.reduce((s, r) => s + r[k].ms, 0) / rows.length),
      };
    }
    return out;
  };
  const summary = PREVIOUS_PLAN ? previousSummary(results as Array<Record<string, any>>) : COMPARE_GRAMS
    ? (['pdvPlanScoredPdv', 'pdvPlanScoredGrams', 'gramsPlanScoredGrams'] as const).reduce(
        (acc, k) => {
          const days = results.reduce((s, r) => s + ((r as Record<string, any>)[k].daysOk.all as number), 0);
          acc[k] = { daysAllOk: days, totalDays: results.length * DAYS, share: Math.round((days / (results.length * DAYS)) * 1000) / 10 };
          return acc;
        },
        {} as Record<string, { daysAllOk: number; totalDays: number; share: number }>,
      )
    : (() => {
        const rows = results as Array<Record<string, any>>;
        const sum = (f: (r: Record<string, any>) => number) => rows.reduce((s, r) => s + f(r), 0);
        const totalDays = rows.length * DAYS;
        const items = totalDays * MEALS;
        const r1 = (x: number) => Math.round(x * 1000) / 10;
        return {
          macroAware: {
            daysAllOk: sum((r) => r.macroAware.daysOk.all), totalDays, share: r1(sum((r) => r.macroAware.daysOk.all) / totalDays),
            daysProteinAboveAdvised: sum((r) => r.macroAware.daysProteinAboveAdvised ?? 0),
          },
          calorieOnly: { daysAllOk: sum((r) => r.calorieOnlyDaysAllOk), totalDays, share: r1(sum((r) => r.calorieOnlyDaysAllOk) / totalDays) },
          distinctRecipesAllPlans: new Set(rows.flatMap((r) => r.planRecipeIds as number[])).size,
          meanUniqueRecipesPerPlan: Math.round((sum((r) => r.macroAware.uniqueRecipes) / rows.length) * 10) / 10,
          kaggleItemsShare: r1(sum((r) => r.macroAware.kaggleItems) / items),
          kaggleCandidatesShare: r1(sum((r) => r.candidatesKaggle) / sum((r) => r.candidates)),
          candidates: sum((r) => r.candidates),
          candidatesUnchecked: sum((r) => r.candidatesUnchecked),
          planItemsUnchecked: sum((r) => r.planItemsUnchecked),
          meanFetchMs:Math.round(sum((r) => r.fetchMs) / rows.length),
          plansWithSameNameRepeat: rows.filter((r) => r.macroAware.sameNameRepeats > 0).length,
          sameNameRepeatItems: sum((r) => r.macroAware.sameNameRepeats),
          candidateSameNameRepeats: sum((r) => r.candidateSameNameRepeats),
          portions: PORTIONS ? portionSummary(rows, totalDays) : undefined,
          // Chapter 98 (advice only): data coverage and days that get the advice.
          fiberSugar: {
            items: sum((r) => r.macroAware.fiberSugar.items),
            itemsWithFiber: sum((r) => r.macroAware.fiberSugar.itemsWithFiber),
            itemsWithSugar: sum((r) => r.macroAware.fiberSugar.itemsWithSugar),
            daysWithFiber: sum((r) => r.macroAware.fiberSugar.daysWithFiber),
            daysWithSugar: sum((r) => r.macroAware.fiberSugar.daysWithSugar),
            daysMoreFiber: sum((r) => r.macroAware.fiberSugar.daysMoreFiber),
            daysLessSugar: sum((r) => r.macroAware.fiberSugar.daysLessSugar),
            totalDays,
          },
          rebalance: REBALANCE ? rebalanceSummary(rows) : undefined,
          micro: MICRO_CHECK ? microSummary(rows, totalDays) : undefined,
          microPref: MICRO_PREF ? microPrefSummary(rows, totalDays) : undefined,
        };
      })();
  if (summary) console.log(JSON.stringify(summary));
  const output = { generatedUtc: new Date().toISOString(), seed: SEED, activityMultipliers: LEGACY_ACTIVITY ? 'legacy' : 'ch86', proteinRule: LEGACY_PROTEIN ? 'legacy' : CH87_PROTEIN ? 'ch87' : 'ch88', macroAwareRetrieval: MACRO_AWARE, fiberTarget: FIBER_TARGET, sodiumLimitMg: SODIUM_LIMIT ?? undefined, satFatShare: SAT_FAT_SHARE ?? undefined, conditions: CONDITIONS.length ? CONDITIONS : undefined, conditionStats: conditionsPreferDishes(CONDITIONS) ? conditionStats : undefined, bloodTypes: BLOOD_TYPE_CHECK ? bloodStats : undefined, compareGrams: COMPARE_GRAMS, microCheck: MICRO_CHECK, microPref: MICRO_PREF, previousPlan: PREVIOUS_PLAN, microRich: MICRO_RICH, microRichMode: MICRO_RICH ? MICRO_RICH_MODE : undefined, sideFoodTable: SIDE_FOODS ? SIDE_FOOD_TABLE : undefined, sideAltAdjust: SIDE_FOODS ? SIDE_ALT_ADJUST : undefined, excludedIngredients: EXCLUDED, dietary: DIETARY, cuisines: CUISINES, cuisinePlanner: CUISINES.length ? CUISINE_PLANNER : undefined, maxCookMinutes: MAX_MINUTES, portions: PORTIONS, servingOptions: PORTIONS ? SERVING_OPTIONS : undefined, servingGrid: PORTIONS ? SERVING_GRID : undefined, summary, days: DAYS, mealsPerDay: MEALS, candidatesPerSlot: CANDIDATES_PER_SLOT, profiles: results };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  if (SIDE_DAY_DUMP) {
    writeFileSync(join(__dirname, '..', '..', 'Report', 'report_assets', SIDE_DAY_DUMP),
      JSON.stringify({ seed: SEED, sideFoodTable: SIDE_FOOD_TABLE, days: sideDayDump }), 'utf8');
  }
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
