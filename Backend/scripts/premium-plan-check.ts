/**
 * Chapter 145 (user decision 2026-12-20): before Premium gets plans of up to
 * 14 days that avoid the dishes of the 5 latest plans, check on held-out
 * profiles that the planner still keeps the days on target (calories within
 * ±5 % and every nutrition target), and how many dishes come back.
 *
 * Per profile (16 per WHO BMI category, generated as rework-plan-experiment.ts)
 * a chain of plans, each avoiding the dishes of the latest plans before it, as
 * the service does (previousDishes + buildDays of plan-builder.ts):
 *   free     CHAIN_FREE plans of 7 days, avoiding the 2 latest (as now)
 *   premium7 CHAIN_PREMIUM plans of 7 days, avoiding the 5 latest
 *   premium  CHAIN_PREMIUM plans of 14 days, avoiding the 5 latest
 * Days are judged as the plan page shows them (judgeDay). Needs only the ML service.
 *
 *   SEED=20270144 OUTPUT_NAME=premium_plan_check_ch145.json npx ts-node --transpile-only scripts/premium-plan-check.ts
 * Ch.166: scenario year5 (28 days, avoiding the 5 latest; year2, year1 for comparison), CASE=plain|meals6|vegan|strict|gout|kidney,
 * PROFILE_OFFSET + PROFILES to run a part of the profiles.
 *   PROFILE_STEP=4 takes every 4th profile (16, 4 per BMI category). PROFILES=2 limits the run (for trying the script); SCENARIOS=free,premium picks scenarios.
 */
import { ConfigService } from '@nestjs/config';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MlClientService } from '../src/ml/ml-client.service';
import { planMicronutrientGoals, previousDishes, recipeNameKey } from '../src/meal-plans/meal-planner';
import { BuiltDay, buildDays, PlanBasis } from '../src/meal-plans/plan-builder';
import { judgeDay, plannedItemData } from '../src/meal-plans/plan-items';
import { sideFoodsForConditions, sideFoodTableFor } from '../src/meal-plans/condition-foods';
import { HealthCondition, withConditionExclusions } from '../src/nutrition/health-conditions';
import { rememberCandidates } from '../src/meal-plans/plan-rework';
import { allowedSideFoods, sideFoodTable, sideFoodUpperLimits } from '../src/meal-plans/side-foods';
import {
  ACTIVITY_LEVELS, ALLOWED_GOALS, BmiCategory, bmiCategory, calculateHealthMetrics, GENDERS, HealthInput,
} from '../src/nutrition/nutrition.calculator';
import { EMPTY_HISTORY } from '../src/recipes/ratings.service';

const SEED = Number(process.env.SEED);
const OUTPUT_NAME = process.env.OUTPUT_NAME ?? '';
if (!Number.isInteger(SEED) || !OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set SEED and OUTPUT_NAME.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another name.`);
const LIMIT = Number(process.env.PROFILES ?? 64);
/** Every PROFILE_STEP-th profile of the same generated list (4 -> 4 per BMI category), for a shorter run. */
const PROFILE_STEP = Number(process.env.PROFILE_STEP ?? 1);
const CHAIN_FREE = Number(process.env.CHAIN_FREE ?? 3);
const CHAIN_PREMIUM = Number(process.env.CHAIN_PREMIUM ?? 6);
/** Ch.166: skips this many profiles after PROFILE_STEP, so the run can be split into parts. */
const PROFILE_OFFSET = Number(process.env.PROFILE_OFFSET ?? 0);
/** Ch.166: hard cases, where the dishes run out first. */
const CASES: Record<string, { mealsPerDay: number; dietary?: string[]; excluded?: string[]; cuisines?: string[]; maxCookMinutes?: number; conditions?: HealthCondition[]; potassiumLimitMg?: number }> = {
  plain: { mealsPerDay: 3 },
  meals6: { mealsPerDay: 6 },
  vegan: { mealsPerDay: 3, dietary: ['vegan'] },
  strict: { mealsPerDay: 4, dietary: ['vegetarian', 'gluten_free'], excluded: ['nuts'], maxCookMinutes: 30 },
  gout: { mealsPerDay: 3, conditions: ['gout', 'hypertension'] },
  kidney: { mealsPerDay: 3, conditions: ['ckd_stage_3_5', 'ckd_limit_potassium'], potassiumLimitMg: 2500 },
};
const CASE = process.env.CASE ?? 'plain';
const theCase = CASES[CASE];
if (!theCase) throw new Error(`CASE: ${Object.keys(CASES).join(',')}`);
const CHAIN_YEAR = Number(process.env.CHAIN_YEAR ?? 4);

const ALL_SCENARIOS = {
  free: { days: 7, avoid: 2, chain: CHAIN_FREE },
  premium7: { days: 7, avoid: 5, chain: CHAIN_PREMIUM },
  premium: { days: 14, avoid: 5, chain: CHAIN_PREMIUM },
  // Ch.166: 28-day plans of the 12-month plan; how many latest plans they avoid is what is compared.
  year5: { days: 28, avoid: 5, chain: CHAIN_YEAR },
  year2: { days: 28, avoid: 2, chain: CHAIN_YEAR },
  year1: { days: 28, avoid: 1, chain: CHAIN_YEAR },
} as const;
type ScenarioName = keyof typeof ALL_SCENARIOS;
const SCENARIOS = (process.env.SCENARIOS ?? 'free,premium7,premium').split(',').map((s) => s.trim()) as ScenarioName[];
if (SCENARIOS.some((s) => !(s in ALL_SCENARIOS))) throw new Error(`SCENARIOS: ${Object.keys(ALL_SCENARIOS).join(',')}`);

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
const rand = prng(SEED);
const pick = <T>(items: readonly T[]) => items[Math.floor(rand() * items.length)];
const uniform = (min: number, max: number) => min + rand() * (max - min);
const BMI_RANGES: Record<BmiCategory, [number, number]> = {
  Underweight: [16.0, 18.4], Normal: [18.5, 24.9], Overweight: [25.0, 29.9], Obese: [30.0, 40.0],
};

function makeProfiles(): HealthInput[] {
  return (Object.keys(BMI_RANGES) as BmiCategory[]).flatMap((category) => Array.from({ length: 16 }, () => {
    const gender = pick(GENDERS);
    const heightCm = Math.round(gender === 'male' ? uniform(160, 190) : uniform(150, 178));
    const age = Math.floor(uniform(18, 46));
    const [lo, hi] = BMI_RANGES[category];
    const h = heightCm / 100;
    let weightKg = Math.round(uniform(lo, hi) * h * h * 10) / 10;
    while (bmiCategory(weightKg / (h * h)) !== category) {
      weightKg = Math.round((weightKg + (weightKg / (h * h) < lo ? 0.1 : -0.1)) * 10) / 10;
    }
    return {
      gender, age, heightCm, weightKg, activityLevel: pick(ACTIVITY_LEVELS), goal: pick(ALLOWED_GOALS[category]),
      conditions: theCase.conditions, potassiumLimitMg: theCase.potassiumLimitMg,
    } as HealthInput;
  }));
}

function basisOf(input: HealthInput): PlanBasis {
  const metrics = calculateHealthMetrics(input);
  const goals = planMicronutrientGoals(metrics.micronutrientTargets);
  const conditions = theCase.conditions ?? [];
  const filters = withConditionExclusions({
    dietary: theCase.dietary ?? [], cuisines: [], favoriteIngredients: [], excludedIngredients: theCase.excluded ?? [],
    maxCookMinutes: theCase.maxCookMinutes ?? null,
  }, conditions);
  return {
    dailyCalories: metrics.targetDailyCalories,
    targets: metrics.macroTargets,
    potassiumLimitMg: metrics.potassiumLimitMg,
    mealsPerDay: theCase.mealsPerDay,
    filters,
    history: EMPTY_HISTORY,
    preferred: new Set(),
    conditions,
    bloodType: null,
    sugarMaxG: metrics.macroTargets.sugarMaxG,
    goals,
    pointGoals: goals,
    upperLimits: sideFoodUpperLimits(metrics.micronutrientTargets),
    sideFoods: sideFoodsForConditions(allowedSideFoods(filters, sideFoodTableFor(conditions, sideFoodTable())), conditions),
    richCandidates: 100,
    mergeKnown: true,
    adjustSideAlternatives: true,
  };
}

const judged = (days: readonly BuiltDay[], basis: PlanBasis) =>
  days.map((d) => judgeDay(d.day.items.map(plannedItemData), d.sides ?? [], basis.dailyCalories, basis.targets));
const namesOf = (days: readonly BuiltDay[]) => days.flatMap((d) => d.day.items.map((i) => recipeNameKey(i.recipe.name)));
const repeats = (days: readonly BuiltDay[]) => {
  const names = namesOf(days);
  return names.length - new Set(names).size;
};
/** Largest number of days one side food is on in the plan. */
const maxSideDays = (days: readonly BuiltDay[]) => {
  const count = new Map<string, number>();
  for (const d of days) for (const s of d.sides ?? []) count.set(s.key, (count.get(s.key) ?? 0) + 1);
  return Math.max(0, ...count.values());
};

type Row = Record<string, number>;
/** total[scenario][plan index] */
const total: Record<string, Row[]> = {};
const add = (scenario: string, index: number, row: Row) => {
  const list = (total[scenario] ??= []);
  const sum = (list[index] ??= {});
  for (const [key, value] of Object.entries(row)) sum[key] = Math.round(((sum[key] ?? 0) + value) * 1000) / 1000;
};
const maxMs: Record<string, number> = {};
const failures: Record<string, number> = {};
/** Largest number of days one side food is on in one plan, over all profiles. */
const maxSide: Record<string, number> = {};

async function main() {
  const ml = new MlClientService({ get: (key: string, fallback?: unknown) => (key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback) } as unknown as ConfigService);
  const profiles = makeProfiles().filter((_, k) => k % PROFILE_STEP === 0).slice(PROFILE_OFFSET, PROFILE_OFFSET + LIMIT);
  let done = 0;
  for (const input of profiles) {
    const basis = basisOf(input);
    for (const name of SCENARIOS) {
      const { days, avoid, chain } = ALL_SCENARIOS[name];
      // One cache per scenario, as each request of the service fetches its own candidates.
      const source = rememberCandidates(ml);
      const plans: BuiltDay[][] = [];
      for (let index = 0; index < chain; index += 1) {
        const latest = plans.slice(-avoid);
        const previous = latest.length === 0 ? null : previousDishes(latest.flatMap((plan) => plan.flatMap((d) =>
          d.day.items.map((i) => ({ recipeId: i.recipe.id, recipeName: i.recipe.name })))));
        const t0 = performance.now();
        let plan: BuiltDay[];
        try {
          plan = await buildDays(source, basis, { days, previous });
        } catch (error) {
          failures[`${name}#${index + 1}`] = (failures[`${name}#${index + 1}`] ?? 0) + 1;
          console.error(name, index + 1, (error as Error).message);
          break;
        }
        const ms = Math.round(performance.now() - t0);
        maxMs[name] = Math.max(maxMs[name] ?? 0, ms);
        const judgements = judged(plan, basis);
        const own = new Set(namesOf(plan));
        const avoided = new Set(latest.flatMap(namesOf));
        const first = plans.length > 0 ? new Set(namesOf(plans[0])) : null;
        const deviations = judgements.map((j) => Math.abs(j.totalCalories - basis.dailyCalories) / basis.dailyCalories);
        add(name, index, {
          plans: 1,
          days: plan.length,
          calorieDaysWithin5: judgements.filter((j) => j.withinTolerance).length,
          onTarget: judgements.filter((j) => j.onTarget).length,
          meanCalorieDeviationPct: (100 * deviations.reduce((a, b) => a + b, 0)) / deviations.length,
          dishes: namesOf(plan).length,
          repeatsInPlan: repeats(plan),
          dishesFromAvoidedPlans: [...own].filter((n) => avoided.has(n)).length,
          dishesFromFirstPlan: first ? [...own].filter((n) => first.has(n)).length : 0,
          seconds: ms / 1000,
        });
        const sideKey = `${name}#${index}`;
        maxSide[sideKey] = Math.max(maxSide[sideKey] ?? 0, maxSideDays(plan));
        plans.push(plan);
      }
    }
    done += 1;
    if (done % 4 === 0 || done === profiles.length) {
      const brief = Object.fromEntries(Object.entries(total).map(([k, rows]) => [k, rows.map((r) => `${r.onTarget}/${r.days}`).join(' ')]));
      console.log(`${done}/${profiles.length}`, JSON.stringify(brief));
    }
  }
  const summary = Object.fromEntries(Object.entries(total).map(([name, rows]) => [name, {
    ...ALL_SCENARIOS[name as ScenarioName],
    perPlan: rows.map((r, k) => ({
      plan: k + 1,
      plans: r.plans,
      days: r.days,
      calorieDaysWithin5: r.calorieDaysWithin5,
      calorieShare: Math.round((1000 * r.calorieDaysWithin5) / r.days) / 10,
      onTarget: r.onTarget,
      onTargetShare: Math.round((1000 * r.onTarget) / r.days) / 10,
      meanCalorieDeviationPct: Math.round((100 * r.meanCalorieDeviationPct) / r.plans) / 100,
      dishes: r.dishes,
      repeatsInPlan: r.repeatsInPlan,
      dishesFromAvoidedPlans: r.dishesFromAvoidedPlans,
      dishesFromFirstPlan: r.dishesFromFirstPlan,
      maxDaysOneSideFood: maxSide[`${name}#${k}`] ?? 0,
      meanSeconds: Math.round((100 * r.seconds) / r.plans) / 100,
    })),
  }]));
  const out = {
    seed: SEED, profileStep: PROFILE_STEP, profileOffset: PROFILE_OFFSET, profiles: profiles.length, case: CASE, ...theCase, scenarios: SCENARIOS, summary, maxMs, failures,
    note: 'Held-out profiles, no preferences or exclusions, no ratings. Each scenario starts with an empty history; '
      + 'a plan avoids the dishes of the `avoid` latest plans of its own chain (by id and normalised name, with the '
      + 'service fallbacks and target guard). '
      + 'Time is the planning time of this script, candidates fetched once per scenario and profile.',
  };
  writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 1));
}
main().catch((error) => { console.error(error); process.exit(1); });
