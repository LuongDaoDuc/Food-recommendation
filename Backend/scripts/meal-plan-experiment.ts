/**
 * Integration experiment: real ML service + real MlClientService + planner.
 * No database is used. Writes Report/report_assets/meal_plan_experiment.json.
 *
 *   (repo root)  venv\Scripts\python.exe ML\src\service\server.py
 *   (Backend)    npx ts-node scripts/meal-plan-experiment.ts
 */
import { ConfigService } from '@nestjs/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMealPlan, SLOT_CATEGORIES, slotLayout, slotTargetCalories } from '../src/meal-plans/meal-planner';
import { MlClientService } from '../src/ml/ml-client.service';
import { calculateHealthMetrics } from '../src/nutrition/nutrition.calculator';

async function waitForService(baseUrl: string): Promise<unknown> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('ML service did not become ready.');
}

async function runScenario(
  ml: MlClientService,
  name: string,
  targetDailyCalories: number,
  mealsPerDay: number,
  filters: Record<string, unknown>,
) {
  const days = 7;
  const layout = slotLayout(mealsPerDay);
  const started = Date.now();
  const candidates = await Promise.all(
    layout.map((spec) =>
      ml.profileRecommendations({
        ...filters,
        categories: SLOT_CATEGORIES[spec.slot],
        targetCaloriesPerMeal: slotTargetCalories(targetDailyCalories, spec),
        strict: true,
        limit: Math.min(200, Math.max(40, days * 6)),
      }),
    ),
  );
  const fetchMs = Date.now() - started;
  const plan = buildMealPlan({ targetDailyCalories, days, mealsPerDay, candidates });
  const ids = plan.flatMap((d) => d.items.map((i) => i.recipe.id));
  const deviations = plan.map((d) => Math.abs(d.deviationPct));
  return {
    name,
    targetDailyCalories,
    mealsPerDay,
    filters,
    candidatesPerSlot: candidates.map((c) => c.length),
    candidateFetchMs: fetchMs,
    uniqueRecipes: new Set(ids).size,
    totalMeals: ids.length,
    daysWithinTolerance: plan.filter((d) => d.withinTolerance).length,
    meanAbsDeviationPct: Math.round((deviations.reduce((a, b) => a + b, 0) / days) * 10) / 10,
    maxAbsDeviationPct: Math.max(...deviations),
    days: plan.map((d) => ({
      day: d.dayIndex + 1,
      totalCalories: d.totalCalories,
      deviationPct: d.deviationPct,
      estimatedProteinG: d.estimatedProteinG,
      meals: d.items.map((i) => ({
        slot: i.slot,
        target: i.targetCalories,
        recipeId: i.recipe.id,
        name: i.recipe.name,
        category: i.recipe.category,
        calories: i.recipe.calories,
      })),
    })),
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

  const female = calculateHealthMetrics({
    gender: 'female', age: 28, heightCm: 162, weightKg: 58,
    activityLevel: 'moderate', goal: 'maintain',
  });
  const male = calculateHealthMetrics({
    gender: 'male', age: 35, heightCm: 175, weightKg: 85,
    activityLevel: 'light', goal: 'lose_weight',
  });

  const scenarios = [
    await runScenario(ml, 'A: nữ 28t, duy trì, 3 bữa, không ràng buộc', female.targetDailyCalories, 3, {}),
    await runScenario(ml, 'B: nữ 28t, duy trì, 3 bữa, chay + loại đậu phộng + ≤45 phút', female.targetDailyCalories, 3, {
      dietary: ['vegetarian'], excludedIngredients: ['peanut'], maxCookMinutes: 45,
    }),
    await runScenario(ml, 'C: nam 35t, giảm cân, 5 bữa, loại tôm', male.targetDailyCalories, 5, {
      excludedIngredients: ['shrimp'],
    }),
  ];

  const startedGuest = Date.now();
  const guest = await ml.profileRecommendations({ limit: 10, strict: true });
  const guestMs = Date.now() - startedGuest;
  const startedSimilar = Date.now();
  const similar = await ml.similarRecipes([scenarios[0].days[0].meals[1].recipeId], 5);
  const similarMs = Date.now() - startedSimilar;
  const startedHybrid = Date.now();
  const hybrid = await ml.hybridRecommendations({
    userId: 'experiment-user', seedRecipeIds: [scenarios[0].days[0].meals[1].recipeId], limit: 10,
  });
  const hybridMs = Date.now() - startedHybrid;

  const output = {
    generatedUtc: new Date().toISOString(),
    mlStatus: status,
    healthProfiles: { female, male },
    scenarios,
    latencyMs: { guestProfile: guestMs, similar: similarMs, hybrid: hybridMs },
    samples: {
      similarTo: scenarios[0].days[0].meals[1].name,
      similar: similar.map((r) => r.name),
      hybrid: hybrid.slice(0, 5).map((r) => r.name),
    },
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'meal_plan_experiment.json');
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  for (const s of scenarios) {
    console.log(
      `${s.name}: target=${s.targetDailyCalories} unique=${s.uniqueRecipes}/${s.totalMeals} ` +
        `withinTol=${s.daysWithinTolerance}/7 meanDev=${s.meanAbsDeviationPct}% maxDev=${s.maxAbsDeviationPct}% fetch=${s.candidateFetchMs}ms`,
    );
  }
  console.log('latency', output.latencyMs);
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
