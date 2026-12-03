/**
 * Does "swap one meal" (POST /meal-plans/:id/items/:itemId/replace) keep the
 * day on target? Replays MealPlansService.replaceItem without the database:
 * same candidate request (60 candidates, slot categories then relaxed,
 * whole plan excluded, macro shares) and the same chooseReplacement().
 *
 * Profiles: held-out set 2 (seed 20261126, Report chapter 27), planned with
 * the service settings. Every item of every day is swapped once, each swap
 * starting from the original plan.
 * Writes Report/report_assets/replace_item_experiment.json.
 *
 *   (repo root)  venv\Scripts\python.exe ML\src\service\server.py
 *   (Backend)    npx ts-node --transpile-only scripts/replace-item-experiment.ts
 */
import { ConfigService } from '@nestjs/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildMealPlan,
  chooseReplacement,
  DAILY_TOLERANCE,
  NutritionTargets,
  proteinBounds,
  RELAXED_CATEGORIES,
  SLOT_CATEGORIES,
  slotLayout,
  slotTargetCalories,
  sumNutrients,
  targetMacroShares,
} from '../src/meal-plans/meal-planner';
import { MlClientService } from '../src/ml/ml-client.service';
import { RecipeSummary } from '../src/ml/ml.types';
import {
  ACTIVITY_LEVELS,
  ALLOWED_GOALS,
  BmiCategory,
  bmiCategory,
  calculateHealthMetrics,
  GENDERS,
  HealthInput,
} from '../src/nutrition/nutrition.calculator';

const SEED = Number(process.env.HOLDOUT_SEED ?? 20261126);
const PER_CATEGORY = 16;
const DAYS = 7;
const MEALS = 3;
const CANDIDATES_PER_SLOT = 200;
/** MACRO_SWAP=1: nutrition-aware chooseReplacement (chapter 34); default = calorie-only (chapter 28). */
const MACRO_SWAP = process.env.MACRO_SWAP === '1';
const REPLACE_CANDIDATES = Number(process.env.REPLACE_CANDIDATES ?? 60); // MealPlansService.replaceItem
if (MACRO_SWAP && !process.env.OUTPUT_NAME) {
  throw new Error('Set OUTPUT_NAME so the chapter-28 baseline (replace_item_experiment.json) is not overwritten.');
}
const BMI_RANGES: Record<BmiCategory, [number, number]> = {
  Underweight: [16.0, 18.4],
  Normal: [18.5, 24.9],
  Overweight: [25.0, 29.9],
  Obese: [30.0, 40.0],
};

// Same generator as holdout-plan-experiment.ts (identical profiles for a seed).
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
  for (const category of Object.keys(BMI_RANGES) as BmiCategory[]) {
    for (let i = 0; i < PER_CATEGORY; i += 1) {
      const gender = pick(GENDERS);
      const heightCm = Math.round(gender === 'male' ? uniform(160, 190) : uniform(150, 178));
      const age = Math.floor(uniform(18, 46));
      const [lo, hi] = BMI_RANGES[category];
      const h = heightCm / 100;
      let weightKg = Math.round(uniform(lo, hi) * h * h * 10) / 10;
      while (bmiCategory(weightKg / (h * h)) !== category) {
        weightKg = Math.round((weightKg + (weightKg / (h * h) < lo ? 0.1 : -0.1)) * 10) / 10;
      }
      profiles.push({
        key: `${category}-${i + 1}`,
        input: { gender, age, heightCm, weightKg, activityLevel: pick(ACTIVITY_LEVELS), goal: pick(ALLOWED_GOALS[category]) },
      });
    }
  }
  return profiles;
}

function dayCheck(recipes: RecipeSummary[], target: number, t: NutritionTargets) {
  const kcal = recipes.reduce((s, r) => s + (r.calories ?? 0), 0);
  const calories = Math.abs(kcal - target) / target <= DAILY_TOLERANCE;
  const n = sumNutrients(recipes);
  if (!n) return { calories, all: false, failed: ['no_data'] };
  const p = proteinBounds(t);
  const flags: Record<string, boolean> = {
    calories,
    protein: n.proteinG >= p.min && n.proteinG <= p.max,
    fat: n.fatG >= t.fatG.min && n.fatG <= t.fatG.max,
    carbohydrate: n.carbohydrateG >= t.carbohydrateG.min && n.carbohydrateG <= t.carbohydrateG.max,
    saturatedFat: n.saturatedFatG <= t.saturatedFatMaxG,
    sodium: n.sodiumMg <= t.sodiumMaxMg,
  };
  return { calories, all: Object.values(flags).every(Boolean), failed: Object.keys(flags).filter((k) => !flags[k]) };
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

  const totals = {
    swaps: 0,
    noReplacement: 0,
    relaxedUsed: 0,
    fromOkDay: 0,
    okDayStillOk: 0,
    okDayStillCalories: 0,
    fromFailedDay: 0,
    failedDayNowOk: 0,
  };
  const failedAfter: Record<string, number> = {};
  const bySlot: Record<string, { fromOk: number; stillOk: number }> = {};
  const swapMs: number[] = [];
  const profiles = [];

  for (const profile of makeProfiles()) {
    const metrics = calculateHealthMetrics(profile.input);
    const m = metrics.macroTargets;
    const targets: NutritionTargets = {
      proteinG: m.proteinG,
      proteinUpperLimitG: m.proteinUpperLimitG,
      fatG: m.fatG,
      carbohydrateG: m.carbohydrateG,
      saturatedFatMaxG: m.saturatedFatMaxG,
      sodiumMaxMg: m.sodiumMaxMg,
    };
    const shares = targetMacroShares(targets, metrics.targetDailyCalories);
    const candidates = await Promise.all(
      layout.map((spec) =>
        ml.profileRecommendations({
          categories: SLOT_CATEGORIES[spec.slot],
          targetCaloriesPerMeal: slotTargetCalories(metrics.targetDailyCalories, spec),
          targetMacroShares: shares,
          strict: true,
          limit: CANDIDATES_PER_SLOT,
        }),
      ),
    );
    const plan = buildMealPlan({
      targetDailyCalories: metrics.targetDailyCalories,
      days: DAYS,
      mealsPerDay: MEALS,
      candidates,
      nutritionTargets: targets,
    });
    const planIds = new Set(plan.flatMap((d) => d.items.map((i) => i.recipe.id)));
    let pOkBefore = 0;
    let pStillOk = 0;
    for (const day of plan) {
      const before = dayCheck(day.items.map((i) => i.recipe), metrics.targetDailyCalories, targets);
      for (const item of day.items) {
        const spec = layout[item.position];
        const others = day.items.filter((o) => o !== item);
        const otherCalories = others.reduce((s, o) => s + (o.recipe.calories ?? 0), 0);
        const t0 = Date.now();
        let replacement: { recipe: RecipeSummary } | null = null;
        for (const relaxed of [false, true]) {
          const pool = await ml.profileRecommendations({
            targetMacroShares: shares,
            categories: relaxed ? RELAXED_CATEGORIES : SLOT_CATEGORIES[spec.slot],
            excludeRecipeIds: [...planIds],
            targetCaloriesPerMeal: slotTargetCalories(metrics.targetDailyCalories, spec),
            strict: true,
            limit: REPLACE_CANDIDATES,
          });
          replacement = chooseReplacement(pool, item.targetCalories, otherCalories, metrics.targetDailyCalories, planIds,
            MACRO_SWAP ? { otherRecipes: others.map((o) => o.recipe), targets } : undefined);
          if (replacement) {
            if (relaxed) totals.relaxedUsed += 1;
            break;
          }
        }
        swapMs.push(Date.now() - t0);
        totals.swaps += 1;
        if (!replacement) {
          totals.noReplacement += 1;
          continue;
        }
        const after = dayCheck([...others.map((o) => o.recipe), replacement.recipe], metrics.targetDailyCalories, targets);
        bySlot[item.slot] ??= { fromOk: 0, stillOk: 0 };
        if (before.all) {
          totals.fromOkDay += 1;
          pOkBefore += 1;
          bySlot[item.slot].fromOk += 1;
          if (after.calories) totals.okDayStillCalories += 1;
          if (after.all) {
            totals.okDayStillOk += 1;
            pStillOk += 1;
            bySlot[item.slot].stillOk += 1;
          } else {
            for (const k of after.failed) failedAfter[k] = (failedAfter[k] ?? 0) + 1;
          }
        } else {
          totals.fromFailedDay += 1;
          if (after.all) totals.failedDayNowOk += 1;
        }
      }
    }
    profiles.push({ key: profile.key, goal: profile.input.goal, swapsFromOkDays: pOkBefore, stillOk: pStillOk });
    console.log(`${profile.key} ${profile.input.goal}: ${pStillOk}/${pOkBefore} swaps keep the day on target`);
  }
  swapMs.sort((a, b) => a - b);
  const output = {
    generatedUtc: new Date().toISOString(),
    seed: SEED,
    profiles: profiles.length,
    days: DAYS,
    mealsPerDay: MEALS,
    replaceCandidates: REPLACE_CANDIDATES,
    macroSwap: MACRO_SWAP,
    totals,
    failedCriteriaAfterSwapFromOkDay: failedAfter,
    bySlot,
    swapMsMedian: swapMs[Math.floor(swapMs.length / 2)],
    swapMsMax: swapMs[swapMs.length - 1],
    perProfile: profiles,
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', process.env.OUTPUT_NAME ?? 'replace_item_experiment.json');
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log(JSON.stringify(totals), 'Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
