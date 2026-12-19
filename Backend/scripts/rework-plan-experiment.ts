/**
 * Chapter 125 on profiles no setting was chosen with: rebuilding a plan around
 * kept dishes, and using a plan again for changed body metrics.
 *
 * Per profile (16 per BMI category, as holdout-plan-experiment.ts) one 7-day x
 * 3-meal plan with the service settings, then on that plan, each from scratch:
 *   keep1    one random dish of every day kept, the rest planned again
 *   keep2    two random dishes of every day kept
 *   oneDay   one random day planned again, nothing kept
 *   reuse    the plan used again by the same person
 *   reuse3kg the plan used again after a weight change of 3 kg (towards normal)
 * The functions are the service's (plan-builder.ts, plan-rework.ts); days are
 * judged as the plan page shows them (judgeDay). Needs only the ML service.
 *
 *   SEED=20270136 OUTPUT_NAME=rework_plan_ch125.json npx ts-node --transpile-only scripts/rework-plan-experiment.ts
 *   PROFILES=2 limits the run (for trying the script with a used seed).
 */
import { ConfigService } from '@nestjs/config';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MlClientService } from '../src/ml/ml-client.service';
import { planMicronutrientGoals, previousDishes, recipeNameKey } from '../src/meal-plans/meal-planner';
import { BuiltDay, buildDays, PlanBasis } from '../src/meal-plans/plan-builder';
import { judgeDay, plannedItemData } from '../src/meal-plans/plan-items';
import { rebuildDays, rememberCandidates, reuseDays, StoredDay } from '../src/meal-plans/plan-rework';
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
const DAYS = 7;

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
    } as HealthInput;
  }));
}

function basisOf(input: HealthInput): PlanBasis {
  const metrics = calculateHealthMetrics(input);
  const goals = planMicronutrientGoals(metrics.micronutrientTargets);
  return {
    dailyCalories: metrics.targetDailyCalories,
    targets: metrics.macroTargets,
    mealsPerDay: 3,
    filters: { dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], maxCookMinutes: null },
    history: EMPTY_HISTORY,
    preferred: new Set(),
    conditions: [],
    bloodType: null,
    sugarMaxG: metrics.macroTargets.sugarMaxG,
    goals,
    pointGoals: goals,
    upperLimits: sideFoodUpperLimits(metrics.micronutrientTargets),
    sideFoods: allowedSideFoods({}, sideFoodTable()),
    richCandidates: 100,
    mergeKnown: true,
    adjustSideAlternatives: true,
  };
}

const ids = (days: readonly BuiltDay[]) => days.flatMap((d) => d.day.items.map((i) => i.recipe.id));
const repeats = (days: readonly BuiltDay[]) => {
  const items = days.flatMap((d) => d.day.items);
  const names = items.map((i) => recipeNameKey(i.recipe.name));
  return items.length - new Set(items.map((i) => i.recipe.id)).size + names.filter((n, k) => n && names.indexOf(n) !== k).length;
};
const onTarget = (days: readonly BuiltDay[], basis: PlanBasis) => days.filter((d) =>
  judgeDay(d.day.items.map(plannedItemData), d.sides ?? [], basis.dailyCalories, basis.targets).onTarget).length;

type Row = Record<string, number>;
const total: Record<string, Row> = {};
const add = (name: string, row: Row) => {
  const sum = (total[name] ??= {});
  for (const [key, value] of Object.entries(row)) sum[key] = Math.round(((sum[key] ?? 0) + value) * 10) / 10;
};
const maxMs: Row = {};
async function timed<T>(name: string, run: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  const result = await run();
  const ms = Math.round(performance.now() - t0);
  add('time', { [name]: ms / 1000 });
  maxMs[name] = Math.max(maxMs[name] ?? 0, ms);
  return result;
}

async function main() {
  const ml = new MlClientService({ get: (key: string, fallback?: unknown) => (key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback) } as unknown as ConfigService);
  const profiles = makeProfiles().slice(0, LIMIT);
  const weightChanges: number[] = [];
  let done = 0;
  for (const input of profiles) {
    const source = rememberCandidates(ml);
    const basis = basisOf(input);
    const plan = await timed('plan', () => buildDays(source, basis, { days: DAYS, previous: null }));
    add('plan', { plans: 1, days: DAYS, onTarget: onTarget(plan, basis), repeats: repeats(plan) });
    const stored: StoredDay[] = plan.map(({ day, sides }, dayIndex) => ({
      dayIndex,
      dishes: day.items.map((i) => ({ position: i.position, recipe: i.recipe, servings: i.servings })),
      rows: day.items.map(plannedItemData),
      sides: sides ?? [],
    }));
    // As the service: the plan being changed is one of the two latest plans.
    const previous = previousDishes(plan.flatMap((d) => d.day.items.map((i) => ({ recipeId: i.recipe.id, recipeName: i.recipe.name }))));

    for (const count of [1, 2]) {
      const keep = stored.map(() => {
        const order = [0, 1, 2].sort(() => rand() - 0.5);
        return new Set(order.slice(0, count));
      });
      const name = `keep${count}`;
      const { changed, unchanged } = await timed(name, () => rebuildDays(source, basis, stored, {
        dayIndexes: stored.map((d) => d.dayIndex), keep: (d, p) => keep[d].has(p), previous,
      }));
      const result = plan.map((day, dayIndex) => changed.find((c) => c.dayIndex === dayIndex) ?? day);
      let keptSame = 0;
      for (const day of changed) {
        for (const p of keep[day.dayIndex]) {
          const now = day.day.items.find((i) => i.position === p)!;
          const was = plan[day.dayIndex].day.items.find((i) => i.position === p)!;
          if (now.recipe.id === was.recipe.id && now.servings === was.servings) keptSame += 1;
        }
      }
      add(name, {
        days: DAYS, changed: changed.length, unchanged: unchanged.length, onTargetBefore: onTarget(plan, basis),
        onTarget: onTarget(result, basis), changedOnTarget: onTarget(changed, basis), repeats: repeats(result),
        keptDishes: changed.length * count, keptSame,
        oldDishesBack: changed.flatMap((d) => d.day.items.filter((i) => !keep[d.dayIndex].has(i.position)))
          .filter((i) => previous.ids.has(i.recipe.id)).length,
      });
    }

    const one = Math.floor(rand() * DAYS);
    const single = await timed('oneDay', () => rebuildDays(source, basis, stored, { dayIndexes: [one], keep: () => false, previous }));
    const after = plan.map((day, dayIndex) => single.changed.find((c) => c.dayIndex === dayIndex) ?? day);
    add('oneDay', {
      days: 1, changed: single.changed.length, onTargetBefore: onTarget([plan[one]], basis),
      onTarget: onTarget([after[one]], basis), repeats: repeats(after),
    });

    const bmi = input.weightKg / (input.heightCm / 100) ** 2;
    const weightKg = Math.round((input.weightKg + (bmi < 22 ? 3 : -3)) * 10) / 10;
    let changedBasis: PlanBasis | null = null;
    try {
      changedBasis = basisOf({ ...input, weightKg });
    } catch {
      // The goal is not allowed in the BMI category the person is in now.
    }
    for (const [name, next] of [['reuse', basis], ['reuse3kg', changedBasis]] as const) {
      if (!next) { add(name, { goalNotAllowed: 1 }); continue; }
      const again = await timed(name, () => reuseDays(source, next, stored.map((d) => ({ dishes: d.dishes, refused: [] }))));
      if (name === 'reuse3kg') weightChanges.push(next.dailyCalories - basis.dailyCalories);
      add(name, {
        plans: 1, days: DAYS, dishes: ids(plan).length, keptDishes: again.keptDishes, servingsChanged: again.servingsChanged,
        onTargetOldPlan: stored.filter((d) => judgeDay(d.rows, d.sides, next.dailyCalories, next.targets).onTarget).length,
        onTarget: onTarget(again.days, next), repeats: repeats(again.days),
      });
    }
    done += 1;
    if (done % 8 === 0 || done === profiles.length) console.log(`${done}/${profiles.length}`, JSON.stringify(total.keep1), JSON.stringify(total.reuse3kg));
  }
  weightChanges.sort((a, b) => Math.abs(a) - Math.abs(b));
  const out = {
    seed: SEED, profiles: profiles.length, days: DAYS, mealsPerDay: 3, total, maxMs,
    calorieChange3kg: { medianAbs: Math.abs(weightChanges[Math.floor(weightChanges.length / 2)] ?? 0), maxAbs: Math.abs(weightChanges.at(-1) ?? 0) },
    note: 'No preferences or exclusions; time is the planning time of this script (candidates of one profile are fetched once), seconds in total.time.',
  };
  writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 1));
}
main().catch((error) => { console.error(error); process.exit(1); });
