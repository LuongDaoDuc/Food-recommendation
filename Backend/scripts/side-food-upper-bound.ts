/**
 * After ch.112 (measurement only; the app is not changed): UPPER BOUND of using
 * the whole USDA SR Legacy pool as side foods, against the 54 foods of the app.
 *
 * Input: the day dump of holdout-plan-experiment.ts (SIDE_FOODS=1,
 * SIDE_DAY_DUMP=<file>, held-out seed 20270123): the dishes of every day as
 * eaten, the day's targets, goals and upper limits. The dishes are planned
 * before the side foods and do not depend on the food table, so both tables
 * are compared on exactly the same dishes.
 *
 * The pool: Report/report_assets/side_food_pool_ch113.json, from
 * ML/src/preprocessing/../evaluation/side_food_pool_upper_bound.py (rules fixed
 * before this measurement; it contains the 54 app foods).
 *
 * Every rule of chooseSideFoods is kept: share 10 % (the dishes are as
 * planned), ±5 % calories, nutrition penalty first, upper limits, at most 2
 * foods a day, portions 0.5/1/1.5/2, at most 2 days per food in a plan (the
 * same order of preference). The app tries every single food and every pair;
 * so does this script (exact, not an approximation): fastChoose is a loop over
 * the same options in the same order, checked to give the same choice as
 * chooseSideFoods on every day with the 54 foods before it is run on the pool.
 *
 * Run (Backend/):
 *   $env:SIDE_DAY_DUMP='side_food_days_ch113.json'; $env:OUTPUT_NAME='side_food_upper_bound_ch113.json'
 *   npx ts-node scripts/side-food-upper-bound.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ESTIMATED_MICRONUTRIENTS, type EstimatedMicronutrient, type RecipeSummary } from '../src/ml/ml.types';
import {
  DAILY_TOLERANCE,
  knownMicronutrients,
  type MicronutrientGoals,
  nutritionPenalty,
  type NutritionTargets,
  sumNutrients,
} from '../src/meal-plans/meal-planner';
import {
  chooseSideFoods,
  MAX_DAYS_PER_SIDE_FOOD,
  SIDE_FOOD_PORTIONS,
  type SideFood,
  sideFoodTable,
} from '../src/meal-plans/side-foods';

const ASSETS = join(__dirname, '..', '..', 'Report', 'report_assets');
const DUMP = process.env.SIDE_DAY_DUMP;
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!DUMP || !OUTPUT_NAME) throw new Error('SIDE_DAY_DUMP and OUTPUT_NAME are required.');
const POOL_NAME = process.env.POOL_NAME ?? 'side_food_pool_ch113.json';
// ch113a: TABLE_NAMES=a.json,b.json also runs these tables (each { table: SideFood[] }, flags kept).
const TABLE_NAMES = (process.env.TABLE_NAMES ?? '').split(',').map((s) => s.trim()).filter(Boolean);

interface DumpDay {
  profile: string;
  dayIndex: number;
  dishes: RecipeSummary[];
  dailyCalories: number;
  targets: NutritionTargets;
  goals: MicronutrientGoals;
  upperLimits: Partial<Record<EstimatedMicronutrient, number>>;
  chosen: string[];
}

const dump = JSON.parse(readFileSync(join(ASSETS, DUMP), 'utf8')) as { seed: number; sideFoodTable: string; days: DumpDay[] };
const poolFile = JSON.parse(readFileSync(join(ASSETS, POOL_NAME), 'utf8')) as { table: SideFood[] };
const NO_FLAGS = { vegetarian: false, vegan: false, dairy_free: false, nut_free: false, gluten_free: false };
const pool: SideFood[] = poolFile.table.map((f) => ({ ...f, dietary: { ...NO_FLAGS }, words: [] }));
// The dumps of ch.113 (seeds 20270123/4) were made with the 54 foods, then the default table:
// APP_TABLE=ch112 names that table now that the default has 95 foods.
const app = [...sideFoodTable(process.env.APP_TABLE ?? dump.sideFoodTable)];

const M = ESTIMATED_MICRONUTRIENTS.length;

interface Single { food: SideFood; portions: number; cal: number; nut: number[]; micro: Float64Array; rank: number }

function singlesOf(foods: readonly SideFood[]): Single[] {
  const ranks = new Map([...foods].map((f) => f.key).sort().map((k, i) => [k, i]));
  return foods.flatMap((food) => SIDE_FOOD_PORTIONS.map((portions) => {
    const n = food.nutrition;
    return {
      food, portions, cal: n.calories * portions, rank: ranks.get(food.key)!,
      nut: [n.proteinG * portions, n.fatG * portions, n.carbohydrateG * portions,
        (n.saturatedFatG ?? 0) * portions, (n.sodiumMg ?? 0) * portions, (n.fiberG ?? 0) * portions],
      micro: Float64Array.from(ESTIMATED_MICRONUTRIENTS, (k) => (food.micronutrients[k] ?? 0) * portions),
    };
  }));
}

interface Choice { sides: Array<{ food: SideFood; portions: number }>; within: boolean; penalty: number; short: number; dev: number; amounts: Float64Array }

/** chooseSideFoods, same options in the same order, same comparisons (side-foods.ts). */
function fastChoose(day: DumpDay, singles: Single[], usage: Map<string, number>): Choice | null {
  const dishCal = day.dishes.reduce((s, r) => s + (r.nutrition?.calories ?? r.calories ?? 0), 0);
  const main = sumNutrients(day.dishes);
  const known = knownMicronutrients(day.dishes).amounts;
  const base = Float64Array.from(ESTIMATED_MICRONUTRIENTS, (k) => known[k]);
  const goal = Float64Array.from(ESTIMATED_MICRONUTRIENTS, (k) => {
    const g = day.goals[k];
    return typeof g === 'number' && g > 0 ? g : 0;
  });
  const nGoals = goal.filter((g) => g > 0).length;
  const limit = Float64Array.from(ESTIMATED_MICRONUTRIENTS, (k) => {
    const l = day.upperLimits[k];
    return typeof l === 'number' ? l : Infinity;
  });
  const daily = day.dailyCalories;
  const used = singles.map((s) => (usage.get(s.food.key) ?? 0) >= MAX_DAYS_PER_SIDE_FOOD);
  const amounts = new Float64Array(M);
  const optMicro = new Float64Array(M);
  const nut = [0, 0, 0, 0, 0, 0];

  type Best = { idx: number[]; within: boolean; penalty: number; short: number; dev: number };
  const keyOf = (idx: number[]) => idx.map((i) => `${singles[i].food.key}:${singles[i].portions}`).join(',');
  const better = (a: Best, b: Best) => {
    if (a.within !== b.within) return a.within;
    if (Math.abs(a.penalty - b.penalty) > 1e-9) return a.penalty < b.penalty;
    if (Math.abs(a.short - b.short) > 1e-6) return a.short < b.short;
    if (Math.abs(a.dev - b.dev) > 1e-6) return a.dev < b.dev;
    if (a.idx.length !== b.idx.length) return a.idx.length < b.idx.length;
    return keyOf(a.idx) < keyOf(b.idx);
  };

  function scan(limitDays: boolean, withinOnly: boolean): Best | null {
    let found: Best | null = null;
    const consider = (idx: number[], cal: number) => {
      const dev = Math.abs(dishCal + cal - daily) / daily;
      const within = dev <= DAILY_TOLERANCE;
      if (withinOnly && !within) return;
      for (let k = 0; k < M; k += 1) {
        amounts[k] = base[k] + optMicro[k];
        if (optMicro[k] > 0 && amounts[k] > limit[k]) return;
      }
      let short = 0;
      if (nGoals > 0) {
        for (let k = 0; k < M; k += 1) if (goal[k] > 0) short += Math.max(0, 1 - amounts[k] / goal[k]);
        short /= nGoals;
      }
      // Exact pruning: with found.penalty <= 1e-9 nothing beats it on penalty, so a clearly
      // larger shortfall loses (as in better(), which the app applies in the same order).
      if (found && found.within === within && found.penalty <= 1e-9 && short > found.short + 1e-6) return;
      let penalty = 0;
      if (main) {
        penalty = nutritionPenalty({
          proteinG: main.proteinG + nut[0], fatG: main.fatG + nut[1], carbohydrateG: main.carbohydrateG + nut[2],
          saturatedFatG: main.saturatedFatG + nut[3], sodiumMg: main.sodiumMg + nut[4],
          fiberG: typeof main.fiberG === 'number' ? main.fiberG + nut[5] : null,
        }, day.targets);
      }
      const candidate: Best = { idx, within, penalty, short, dev };
      if (!found || better(candidate, found)) found = candidate;
    };
    const lo = daily * (1 - DAILY_TOLERANCE) - dishCal - 1e-6;
    const hi = daily * (1 + DAILY_TOLERANCE) - dishCal + 1e-6;
    for (let i = 0; i < singles.length; i += 1) {
      if (limitDays && used[i]) continue;
      const a = singles[i];
      if (withinOnly && (a.cal < lo || a.cal > hi)) continue;
      for (let k = 0; k < 6; k += 1) nut[k] = a.nut[k];
      optMicro.set(a.micro);
      consider([i], a.cal);
    }
    for (let i = 0; i < singles.length; i += 1) {
      if (limitDays && used[i]) continue;
      const a = singles[i];
      for (let j = i + 1; j < singles.length; j += 1) {
        const b = singles[j];
        if (a.rank >= b.rank) continue;
        if (limitDays && used[j]) continue;
        const cal = a.cal + b.cal;
        if (withinOnly && (cal < lo || cal > hi)) continue;
        for (let k = 0; k < 6; k += 1) nut[k] = a.nut[k] + b.nut[k];
        for (let k = 0; k < M; k += 1) optMicro[k] = a.micro[k] + b.micro[k];
        consider([i, j], cal);
      }
    }
    return found;
  }
  const best = scan(true, true) ?? scan(true, false) ?? scan(false, true) ?? scan(false, false);
  if (!best) return null;
  const sides = best.idx.map((i) => ({ food: singles[i].food, portions: singles[i].portions }));
  const out = Float64Array.from(base);
  for (const i of best.idx) for (let k = 0; k < M; k += 1) out[k] += singles[i].micro[k];
  return { sides, within: best.within, penalty: best.penalty, short: best.short, dev: best.dev, amounts: out };
}

const label = (sides: Array<{ food: SideFood; portions: number }>) => sides.map((s) => `${s.food.key}x${s.portions}`);

function byPlan(days: DumpDay[]): DumpDay[][] {
  const plans = new Map<string, DumpDay[]>();
  for (const d of days) (plans.get(d.profile) ?? plans.set(d.profile, []).get(d.profile)!).push(d);
  return [...plans.values()];
}

function run(name: string, foods: readonly SideFood[]) {
  const singles = singlesOf(foods);
  const t0 = Date.now();
  const rows: Array<{ day: DumpDay; choice: Choice | null }> = [];
  for (const plan of byPlan(dump.days)) {
    const usage = new Map<string, number>();
    for (const day of plan) {
      const choice = fastChoose(day, singles, usage);
      for (const s of choice?.sides ?? []) usage.set(s.food.key, (usage.get(s.food.key) ?? 0) + 1);
      rows.push({ day, choice });
    }
    process.stdout.write('.');
  }
  console.log(`\n${name}: ${foods.length} foods, ${singles.length} single options, ${Date.now() - t0} ms`);
  return { singles, rows, ms: Date.now() - t0 };
}

function summary(rows: Array<{ day: DumpDay; choice: Choice | null }>, foods: readonly SideFood[]) {
  const mean = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10000) / 10000;
  const met: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const { day, choice } of rows) {
    ESTIMATED_MICRONUTRIENTS.forEach((k, i) => {
      if ((choice?.amounts[i] ?? 0) >= (day.goals[k] ?? Infinity)) met[k] = (met[k] ?? 0) + 1;
    });
    for (const s of choice?.sides ?? []) counts[s.food.key] = (counts[s.food.key] ?? 0) + 1;
  }
  const names = new Map(foods.map((f) => [f.key, f.name]));
  return {
    days: rows.length,
    daysWithSide: rows.filter((r) => r.choice && r.choice.sides.length > 0).length,
    daysWithin: rows.filter((r) => r.choice?.within).length,
    daysPenaltyZero: rows.filter((r) => r.choice && r.choice.penalty <= 1e-9).length,
    meanAbsDeviationPct: Math.round(mean(rows.map((r) => r.choice?.dev ?? 0)) * 10000) / 100,
    meanShortfall: mean(rows.map((r) => r.choice?.short ?? 0)),
    daysKnownPartMeetsNeed: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((k) => [k, met[k] ?? 0])),
    daysAllTwelveMet: rows.filter(({ day, choice }) => ESTIMATED_MICRONUTRIENTS.every((k, i) => (choice?.amounts[i] ?? 0) >= (day.goals[k] ?? Infinity))).length,
    distinctFoods: Object.keys(counts).length,
    foodDays: Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1])),
    topFoods: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => ({ key: k, name: names.get(k), days: n })),
  };
}

function main() {
  const days = dump.days;
  const dishesOnlyShortfall = days.map((d) => {
    const known = knownMicronutrients(d.dishes).amounts;
    const keys = ESTIMATED_MICRONUTRIENTS.filter((k) => (d.goals[k] ?? 0) > 0);
    return keys.reduce((s, k) => s + Math.max(0, 1 - known[k] / d.goals[k]!), 0) / keys.length;
  });

  // Check 1: the app's chooseSideFoods on the dump gives what the held-out run chose.
  let appSame = 0;
  for (const plan of byPlan(days)) {
    const usage = new Map<string, number>();
    for (const d of plan) {
      const c = chooseSideFoods({ dishes: d.dishes, dailyCalories: d.dailyCalories, targets: d.targets, goals: d.goals, upperLimits: d.upperLimits, foods: app, usage });
      for (const s of c.sides) usage.set(s.food.key, (usage.get(s.food.key) ?? 0) + 1);
      if (label(c.sides).join(',') === d.chosen.join(',')) appSame += 1;
    }
  }
  console.log(`check 1 (dump reproduced by chooseSideFoods): ${appSame}/${days.length}`);

  // Check 2: fastChoose gives the same choice as chooseSideFoods with the app's foods.
  const appRun = run('app', app);
  const fastSame = appRun.rows.filter((r) => label(r.choice?.sides ?? []).join(',') === r.day.chosen.join(',')).length;
  console.log(`check 2 (fastChoose = app on the 54 foods): ${fastSame}/${days.length}`);
  if (fastSame !== days.length || appSame !== days.length) throw new Error('fastChoose does not reproduce the app; not run on the pool.');

  const tables = TABLE_NAMES.map((name) => {
    const t = JSON.parse(readFileSync(join(ASSETS, name), 'utf8')) as { table: SideFood[] };
    const foods = t.table.map((f) => ({ ...f, dietary: f.dietary ?? { ...NO_FLAGS }, words: f.words ?? [] }));
    const r = run(name, foods);
    return { name, foods: foods.length, ms: r.ms, summary: summary(r.rows, foods) };
  });
  const poolRun = run('pool', pool);
  const appSummary = summary(appRun.rows, app);
  const poolSummary = summary(poolRun.rows, pool);
  const perDay = appRun.rows.map((r, i) => (r.choice?.short ?? 0) - (poolRun.rows[i].choice?.short ?? 0));
  const sorted = [...perDay].sort((a, b) => a - b);
  const output = {
    generatedUtc: new Date().toISOString(),
    seed: dump.seed,
    note: 'Measurement only. Exact search over every single food and pair (as the app), all app rules kept; dishes identical for both tables. Pool foods have no dietary flags (no filter in this run). Shortfall and met days count only the dishes with a trusted USDA estimate plus the side foods.',
    rules: { share: 0.1, dailyTolerance: DAILY_TOLERANCE, portions: SIDE_FOOD_PORTIONS, maxFoodsPerDay: 2, maxDaysPerFood: MAX_DAYS_PER_SIDE_FOOD },
    checks: { dumpReproduced: `${appSame}/${days.length}`, fastChooseMatchesApp: `${fastSame}/${days.length}` },
    foods: { app: app.length, pool: pool.length },
    pool_name: POOL_NAME,
    runMs: { app: appRun.ms, pool: poolRun.ms },
    tables: tables.map((t) => ({ name: t.name, foods: t.foods, ms: t.ms, ...t.summary,
      shareOfPoolGainKept: Math.round(((appSummary.meanShortfall - t.summary.meanShortfall) / (appSummary.meanShortfall - poolSummary.meanShortfall)) * 1000) / 1000 })),
    dishesOnly: { meanShortfall: Math.round((dishesOnlyShortfall.reduce((a, b) => a + b, 0) / days.length) * 10000) / 10000 },
    app: appSummary,
    pool: poolSummary,
    gap: {
      meanShortfallReduction: Math.round((appSummary.meanShortfall - poolSummary.meanShortfall) * 10000) / 10000,
      shareOfAppShortfallRemoved: Math.round(((appSummary.meanShortfall - poolSummary.meanShortfall) / appSummary.meanShortfall) * 1000) / 1000,
      perDayReduction: { min: sorted[0], median: sorted[Math.floor((sorted.length - 1) / 2)], p90: sorted[Math.floor(0.9 * (sorted.length - 1))], max: sorted[sorted.length - 1] },
      daysPoolBetter: perDay.filter((x) => x > 1e-6).length,
      daysPoolWorse: perDay.filter((x) => x < -1e-6).length,
    },
  };
  writeFileSync(join(ASSETS, OUTPUT_NAME!), JSON.stringify(output, null, 1), 'utf8');
  console.log(JSON.stringify({ checks: output.checks, dishesOnly: output.dishesOnly, gap: output.gap,
    app: { ...appSummary, topFoods: undefined, foodDays: undefined }, pool: { ...poolSummary, topFoods: poolSummary.topFoods.slice(0, 10), foodDays: undefined },
    tables: output.tables.map((t) => ({ ...t, topFoods: undefined, foodDays: undefined })) }, null, 1));
}

main();
