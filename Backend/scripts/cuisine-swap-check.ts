/**
 * Swapping a dish of a plan made with favourite cuisines (chapter 84, real ML
 * service, no database). Replays MealPlansService.findReplacement: the
 * same candidate request, the same chooseReplacement and chooseWithinCuisines.
 *
 * Every dish of the first SWAP_DAYS days of every plan is swapped once, always
 * starting from the original plan. Two ways on the same plan:
 *   old = before chapter 83: cuisines only add to the ML score (no separate
 *         lists), the dish is chosen without looking at its cuisine;
 *   new = the service today.
 * Same ML service for both, so "old" has today's tag rule.
 *
 *   (repo root)  venv\Scripts\python.exe ML\src\service\server.py
 *   (Backend)    HOLDOUT_SEED=... CUISINES=a,b OUTPUT_NAME=<new>.json npx ts-node --transpile-only scripts/cuisine-swap-check.ts
 */
import { ConfigService } from '@nestjs/config';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildMealPlan, chooseReplacement, chooseWithinCuisines, matchedCuisines, NutritionTargets,
  RELAXED_CATEGORIES, scaleRecipe, SERVING_OPTIONS, SLOT_CATEGORIES, slotLayout, slotTargetCalories,
  targetMacroShares, targetPenalty,
} from '../src/meal-plans/meal-planner';
import { MlClientService } from '../src/ml/ml-client.service';
import { RecipeSummary } from '../src/ml/ml.types';
import {
  ACTIVITY_LEVELS, ALLOWED_GOALS, BmiCategory, bmiCategory, calculateHealthMetrics, GENDERS, HealthInput,
} from '../src/nutrition/nutrition.calculator';

const OUTPUT_NAME = process.env.OUTPUT_NAME;
const SEED = Number(process.env.HOLDOUT_SEED);
const CUISINES = (process.env.CUISINES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (!OUTPUT_NAME || !SEED || !CUISINES.length) throw new Error('Set OUTPUT_NAME, HOLDOUT_SEED and CUISINES.');
const OUTPUT = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(OUTPUT)) throw new Error(`${OUTPUT_NAME} already exists.`);

const PER_CATEGORY = 16;
const DAYS = 7;
const SWAP_DAYS = 1;
const MEALS = 3;
const LIMIT = 200;
const PER_CUISINE = Math.max(25, Math.floor(200 / CUISINES.length));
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

async function main() {
  const baseUrl = process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001';
  const health = await fetch(`${baseUrl}/health`);
  if (!health.ok || ((await health.json()) as { status?: string }).status !== 'ready') throw new Error('ML service is not ready.');
  const ml = new MlClientService({
    get: (key: string, fallback?: unknown) =>
      key === 'ML_SERVICE_URL' ? baseUrl : key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback,
  } as unknown as ConfigService);
  const layout = slotLayout(MEALS);
  const swaps: Record<string, unknown>[] = [];

  for (const profile of makeProfiles()) {
    const metrics = calculateHealthMetrics(profile.input);
    const m = metrics.macroTargets;
    const daily = metrics.targetDailyCalories;
    const targets: NutritionTargets = {
      proteinG: m.proteinG, proteinUpperLimitG: m.proteinUpperLimitG, fatG: m.fatG,
      carbohydrateG: m.carbohydrateG, saturatedFatMaxG: m.saturatedFatMaxG, sodiumMaxMg: m.sodiumMaxMg,
    };
    const shares = targetMacroShares(targets, daily);
    const fetchPool = (position: number, options: { exclude: number[]; relaxed: boolean; separate: boolean }) =>
      ml.profileRecommendations({
        cuisines: CUISINES,
        targetMacroShares: shares,
        categories: options.relaxed ? RELAXED_CATEGORIES : SLOT_CATEGORIES[layout[position].slot],
        excludeRecipeIds: options.exclude,
        targetCaloriesPerMeal: slotTargetCalories(daily, layout[position]),
        strict: true,
        limit: LIMIT,
        ...(options.separate ? { perCuisineLimit: PER_CUISINE } : {}),
      });
    const candidates: RecipeSummary[][] = [];
    for (const spec of layout) candidates.push(await fetchPool(spec.position, { exclude: [], relaxed: false, separate: true }));
    const plan = buildMealPlan({
      targetDailyCalories: daily, days: DAYS, mealsPerDay: MEALS, candidates,
      nutritionTargets: targets, servingOptions: SERVING_OPTIONS, cuisines: CUISINES,
    });
    const items = plan.flatMap((day) => day.items);
    const excluded = new Set(items.map((item) => item.recipe.id));
    const names = items.map((item) => item.recipe.name);

    for (const day of plan.slice(0, SWAP_DAYS)) {
      const penaltyOf = (eaten: RecipeSummary[]) => targetPenalty(eaten, daily, targets);
      const before = penaltyOf(day.items.map((i) => scaleRecipe(i.recipe, i.servings)));
      for (const item of day.items) {
        const rest = day.items.filter((other) => other !== item);
        const others = rest.map((other) => scaleRecipe(other.recipe, other.servings));
        const choose = (pool: RecipeSummary[]) => chooseReplacement(
          pool, item.targetCalories, others.reduce((sum, r) => sum + (r.calories ?? 0), 0), daily, excluded,
          { otherRecipes: others, targets }, names,
          { options: SERVING_OPTIONS, otherServings: rest.map((other) => other.servings) },
        );
        const current = matchedCuisines(item.recipe, CUISINES);
        const groups = [...(CUISINES.length > 1 ? [current] : []), CUISINES];
        const result: Record<string, unknown> = {
          profile: profile.key, slot: item.slot, dayOkBefore: before === 0, currentCuisines: current,
        };
        for (const way of ['old', 'new'] as const) {
          const started = Date.now();
          let found: ReturnType<typeof choose> = null;
          let relaxedUsed = false;
          for (const relaxed of [false, true]) {
            const pool = await fetchPool(item.position, { exclude: [...excluded], relaxed, separate: way === 'new' });
            found = way === 'old'
              ? choose(pool)
              : chooseWithinCuisines(pool, groups, choose, (c) => penaltyOf([...others, scaleRecipe(c.recipe, c.servings)]));
            relaxedUsed = relaxed;
            if (found) break;
          }
          const matched = found ? matchedCuisines(found.recipe, CUISINES) : [];
          result[way] = found && {
            id: found.recipe.id,
            servings: found.servings,
            cuisines: matched,
            sameCuisine: current.some((c) => matched.includes(c)),
            dayOk: penaltyOf([...others, scaleRecipe(found.recipe, found.servings)]) === 0,
            relaxedUsed,
            ms: Date.now() - started,
          };
        }
        swaps.push(result);
      }
    }
    console.log(profile.key, `swaps so far ${swaps.length}`);
  }

  type Way = { cuisines: string[]; sameCuisine: boolean; dayOk: boolean; relaxedUsed: boolean; ms: number };
  const summary = Object.fromEntries((['old', 'new'] as const).map((way) => {
    const rows = swaps.map((s) => ({ s, r: s[way] as Way | null }));
    const done = rows.filter((x): x is { s: Record<string, unknown>; r: Way } => x.r !== null);
    const from = done.filter((x) => (x.s.currentCuisines as string[]).length > 0);
    const ok = done.filter((x) => x.s.dayOkBefore);
    const ms = done.map((x) => x.r.ms).sort((a, b) => a - b);
    return [way, {
      swaps: rows.length,
      noReplacement: rows.length - done.length,
      matchesAnyCuisine: done.filter((x) => x.r.cuisines.length > 0).length,
      fromACuisine: from.length,
      keepsThatCuisine: from.filter((x) => x.r.sameCuisine).length,
      fromOkDay: ok.length,
      okDayStillOk: ok.filter((x) => x.r.dayOk).length,
      failedDayNowOk: done.filter((x) => !x.s.dayOkBefore && x.r.dayOk).length,
      relaxedUsed: done.filter((x) => x.r.relaxedUsed).length,
      msMedian: ms[Math.floor(ms.length / 2)],
      msMax: ms[ms.length - 1],
    }];
  }));
  console.log(JSON.stringify(summary));
  writeFileSync(OUTPUT, JSON.stringify({
    generatedUtc: new Date().toISOString(), seed: SEED, cuisines: CUISINES, profiles: PER_CATEGORY * 4,
    days: DAYS, swapDays: SWAP_DAYS, mealsPerDay: MEALS, candidates: LIMIT, perCuisineLimit: PER_CUISINE, summary, swaps,
  }, null, 2), 'utf8');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
