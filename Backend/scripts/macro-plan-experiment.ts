/**
 * Macro-aware planning experiment: real ML service, no database.
 *
 * For eight profiles covering the BMI categories and goals, the same
 * candidate lists (fetched once per slot, as MealPlansService does) are
 * planned twice for 7 days:
 *   - calorie-only: buildMealPlan without nutrition targets (previous behaviour)
 *   - macro-aware:  buildMealPlan with the profile's macro ranges and limits
 * Writes Report/report_assets/macro_plan_experiment.json.
 *
 *   (repo root)  venv\Scripts\python.exe ML\src\service\server.py
 *   (Backend)    npx ts-node --transpile-only scripts/macro-plan-experiment.ts
 */
import { ConfigService } from '@nestjs/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildMealPlan,
  NutritionTargets,
  targetMacroShares,
  PlannedDay,
  proteinBounds,
  SLOT_CATEGORIES,
  slotLayout,
  slotTargetCalories,
  sumNutrients,
} from '../src/meal-plans/meal-planner';
import { MlClientService } from '../src/ml/ml-client.service';
import { calculateHealthMetrics, HealthInput } from '../src/nutrition/nutrition.calculator';

const DAYS = 7;
const MEALS = 3;
// Candidates per slot: the service uses min(200, max(40, days * 6)) = 42.
// CANDIDATES_PER_SLOT=120 runs the larger-pool variant.
const CANDIDATES_PER_SLOT = Number(process.env.CANDIDATES_PER_SLOT ?? Math.min(200, Math.max(40, DAYS * 6)));
const OUTPUT_NAME = process.env.OUTPUT_NAME ?? 'macro_plan_experiment.json';

const PROFILES: Array<{ key: string; label: string; input: HealthInput }> = [
  { key: 'U-gain', label: 'Gầy – tăng cân', input: { gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'gain_weight' } },
  { key: 'U-gain-mild', label: 'Gầy – tăng nhẹ', input: { gender: 'male', age: 22, heightCm: 172, weightKg: 52, activityLevel: 'moderate', goal: 'gain_weight_mild' } },
  { key: 'N-maintain', label: 'Bình thường – giữ cân', input: { gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' } },
  { key: 'N-lose-mild', label: 'Bình thường – giảm nhẹ', input: { gender: 'male', age: 30, heightCm: 175, weightKg: 72, activityLevel: 'light', goal: 'lose_weight_mild' } },
  { key: 'N-gain-mild', label: 'Bình thường – tăng nhẹ', input: { gender: 'female', age: 35, heightCm: 158, weightKg: 50, activityLevel: 'sedentary', goal: 'gain_weight_mild' } },
  { key: 'O-lose', label: 'Thừa cân – giảm cân', input: { gender: 'male', age: 35, heightCm: 175, weightKg: 85, activityLevel: 'light', goal: 'lose_weight' } },
  { key: 'Ob-lose', label: 'Béo phì – giảm cân', input: { gender: 'female', age: 40, heightCm: 160, weightKg: 85, activityLevel: 'sedentary', goal: 'lose_weight' } },
  { key: 'Ob-lose-mild', label: 'Béo phì – giảm nhẹ', input: { gender: 'male', age: 42, heightCm: 170, weightKg: 95, activityLevel: 'light', goal: 'lose_weight_mild' } },
];

async function waitForService(baseUrl: string): Promise<unknown> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        const body = (await response.json()) as { status?: string };
        if (body.status === 'ready') return body;
      }
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('ML service did not become ready.');
}

function within(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

function summarize(plan: PlannedDay[], targets: NutritionTargets) {
  const rows = plan.map((day) => {
    const n = sumNutrients(day.items.map((i) => i.recipe));
    if (!n) return null;
    const energy = n.proteinG * 4 + n.fatG * 9 + n.carbohydrateG * 4;
    return {
      day: day.dayIndex + 1,
      totalCalories: day.totalCalories,
      deviationPct: day.deviationPct,
      proteinG: Math.round(n.proteinG),
      fatG: Math.round(n.fatG),
      carbohydrateG: Math.round(n.carbohydrateG),
      saturatedFatG: Math.round(n.saturatedFatG),
      sodiumMg: Math.round(n.sodiumMg),
      proteinPct: Math.round((n.proteinG * 4 / energy) * 1000) / 10,
      fatPct: Math.round((n.fatG * 9 / energy) * 1000) / 10,
      carbohydratePct: Math.round((n.carbohydrateG * 4 / energy) * 1000) / 10,
      ok: {
        calories: day.withinTolerance,
        protein: within(n.proteinG, proteinBounds(targets).min, proteinBounds(targets).max),
        fat: within(n.fatG, targets.fatG.min, targets.fatG.max),
        carbohydrate: within(n.carbohydrateG, targets.carbohydrateG.min, targets.carbohydrateG.max),
        saturatedFat: n.saturatedFatG <= targets.saturatedFatMaxG,
        sodium: n.sodiumMg <= targets.sodiumMaxMg,
      },
      // Informational: within the recommended g/kg range (not a pass criterion).
      proteinWithinRecommended: within(n.proteinG, targets.proteinG.min, targets.proteinG.max),
      meals: day.items.map((i) => ({ slot: i.slot, recipeId: i.recipe.id, name: i.recipe.name, calories: i.recipe.calories })),
    };
  });
  const known = rows.filter((r): r is NonNullable<typeof r> => r !== null);
  const count = (key: keyof NonNullable<(typeof rows)[number]>['ok']) => known.filter((r) => r.ok[key]).length;
  const ids = plan.flatMap((d) => d.items.map((i) => i.recipe.id));
  return {
    daysWithNutritionData: known.length,
    daysOk: {
      calories: count('calories'),
      protein: count('protein'),
      fat: count('fat'),
      carbohydrate: count('carbohydrate'),
      saturatedFat: count('saturatedFat'),
      sodium: count('sodium'),
      all: known.filter((r) => Object.values(r.ok).every(Boolean)).length,
    },
    daysProteinWithinRecommended: known.filter((r) => r.proteinWithinRecommended).length,
    meanAbsDeviationPct: Math.round((plan.reduce((s, d) => s + Math.abs(d.deviationPct), 0) / plan.length) * 10) / 10,
    meanProteinG: Math.round(known.reduce((s, r) => s + r.proteinG, 0) / (known.length || 1)),
    meanProteinPct: Math.round((known.reduce((s, r) => s + r.proteinPct, 0) / (known.length || 1)) * 10) / 10,
    meanFatPct: Math.round((known.reduce((s, r) => s + r.fatPct, 0) / (known.length || 1)) * 10) / 10,
    meanCarbohydratePct: Math.round((known.reduce((s, r) => s + r.carbohydratePct, 0) / (known.length || 1)) * 10) / 10,
    uniqueRecipes: new Set(ids).size,
    totalMeals: ids.length,
    days: rows,
  };
}

async function main() {
  const baseUrl = process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001';
  const status = await waitForService(baseUrl);
  const config = {
    get: (key: string, fallback?: unknown) =>
      key === 'ML_SERVICE_URL' ? baseUrl : key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback,
  } as unknown as ConfigService;
  const ml = new MlClientService(config);
  const layout = slotLayout(MEALS);

  const results = [];
  for (const profile of PROFILES) {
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
    const started = Date.now();
    const candidates = await Promise.all(
      layout.map((spec) =>
        ml.profileRecommendations({
          categories: SLOT_CATEGORIES[spec.slot],
          targetCaloriesPerMeal: slotTargetCalories(metrics.targetDailyCalories, spec),
          // MACRO_AWARE=1: ask the ML service to rank by macro split.
          targetMacroShares:
            process.env.MACRO_AWARE === '1'
              ? targetMacroShares(targets, metrics.targetDailyCalories)
              : undefined,
          strict: true,
          limit: CANDIDATES_PER_SLOT,
        }),
      ),
    );
    const fetchMs = Date.now() - started;
    const base = { targetDailyCalories: metrics.targetDailyCalories, days: DAYS, mealsPerDay: MEALS, candidates };
    const t0 = Date.now();
    const calorieOnly = buildMealPlan(base);
    const t1 = Date.now();
    const macroAware = buildMealPlan({ ...base, nutritionTargets: targets });
    const t2 = Date.now();
    const result = {
      key: profile.key,
      label: profile.label,
      input: profile.input,
      bmi: metrics.bmi,
      bmiCategory: metrics.bmiCategory,
      tdeeKcal: metrics.tdeeKcal,
      targetDailyCalories: metrics.targetDailyCalories,
      calorieFloorApplied: metrics.calorieFloorApplied,
      macroTargets: m,
      weightProjection: metrics.weightProjection,
      candidatesPerSlot: candidates.map((c) => c.length),
      candidateFetchMs: fetchMs,
      planMs: { calorieOnly: t1 - t0, macroAware: t2 - t1 },
      calorieOnly: summarize(calorieOnly, targets),
      macroAware: summarize(macroAware, targets),
    };
    results.push(result);
    console.log(
      `${profile.key}: target=${metrics.targetDailyCalories} protein ${m.proteinG.min}-${m.proteinG.max} g | ` +
        `all-ok days calorie-only=${result.calorieOnly.daysOk.all}/7 macro-aware=${result.macroAware.daysOk.all}/7 | ` +
        `protein-ok ${result.calorieOnly.daysOk.protein}->${result.macroAware.daysOk.protein}`,
    );
  }
  const output = {
    generatedUtc: new Date().toISOString(),
    mlStatus: status,
    days: DAYS,
    mealsPerDay: MEALS,
    candidatesPerSlot: CANDIDATES_PER_SLOT,
    profiles: results,
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
