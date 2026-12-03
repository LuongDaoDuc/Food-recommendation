/**
 * How many dishes of a meal plan match the favourite cuisines (read only: no
 * database, nothing in the catalogue is scanned; only the ML API is called).
 *
 * The ML summary has only the first 15 tags of a recipe, so tags would
 * undercount. The number of matched cuisines is derived from the score instead
 * (recommendations.recommend_for_new_user):
 *   score = 2 * calorieFit + 4 * macroFit + 0.1 * ln(1 + ratings) + 2 * matched
 * Since ch.83 the score counts a match once, so for the new code set AFTER=1:
 * requests and planner get the ch.83 inputs, matches come from
 * RecipeSummary.cuisines (all tags), and each cuisine is counted on its own.
 * Control: without cuisines every remainder must be 0 (`controlMaxRemainder`),
 * and every remainder must be a multiple of 2 (`unexplained` must be 0).
 *
 *   (repo root)  venv\Scripts\python.exe ML\src\service\server.py
 *   (Backend)    OUTPUT_NAME=<new file>.json npx ts-node --transpile-only scripts/cuisine-plan-check.ts
 */
import { ConfigService } from '@nestjs/config';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildMealPlan, calorieFit, matchedCuisines, NutritionTargets, SERVING_OPTIONS, SLOT_CATEGORIES,
  slotLayout, slotTargetCalories, targetMacroShares,
} from '../src/meal-plans/meal-planner';
import { MlClientService } from '../src/ml/ml-client.service';
import { MacroShares, RecipeSummary } from '../src/ml/ml.types';
import { calculateHealthMetrics, HealthInput } from '../src/nutrition/nutrition.calculator';
import { CUISINES } from '../src/profiles/dto/user-profile.dto';
import { toPreferenceFilters } from '../src/profiles/preference-filters';

const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME) throw new Error('Set OUTPUT_NAME (do not overwrite older results).');
const OUTPUT = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(OUTPUT)) throw new Error(`${OUTPUT_NAME} already exists.`);

const AFTER = process.env.AFTER === '1';
const DAYS = 7;
const MEALS = 3;
const LIMIT = 200;
const CUISINE_SCORE = 2;
const MACRO_WEIGHT = 4;
const PROFILES: Record<string, HealthInput> = {
  maintain: { gender: 'male', age: 23, heightCm: 170, weightKg: 65, activityLevel: 'moderate', goal: 'maintain' },
  lose: { gender: 'female', age: 30, heightCm: 160, weightKg: 70, activityLevel: 'light', goal: 'lose_weight' },
};
const CHOICES: string[][] = [
  [],
  ...CUISINES.map((c) => [c]),
  ['vietnamese', 'korean'],
  ['vietnamese', 'italian'],
  ['vietnamese', 'korean', 'italian', 'mexican'],
];

function macroFit(recipe: RecipeSummary, target: MacroShares): number {
  const pdv = recipe.nutritionPdv ?? {};
  const protein = ((pdv.protein_pdv ?? 0) / 100) * 50 * 4;
  const fat = ((pdv.total_fat_pdv ?? 0) / 100) * 65 * 9;
  const carb = ((pdv.carbohydrates_pdv ?? 0) / 100) * 300 * 4;
  const total = protein + fat + carb;
  if (!(total > 0)) return 0;
  const distance =
    Math.abs(protein / total - target.protein) +
    Math.abs(fat / total - target.fat) +
    Math.abs(carb / total - target.carbohydrate);
  return Math.max(0, 1 - distance / 2);
}

async function main() {
  const baseUrl = process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001';
  const health = await fetch(`${baseUrl}/health`);
  if (!health.ok) throw new Error(`ML service is not ready (${health.status}).`);
  const ml = new MlClientService({
    get: (key: string, fallback?: unknown) =>
      key === 'ML_SERVICE_URL' ? baseUrl : key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback,
  } as unknown as ConfigService);

  const layout = slotLayout(MEALS);
  const runs: Record<string, unknown>[] = [];
  let controlMaxRemainder = 0;
  let unexplained = 0;
  for (const [profile, input] of Object.entries(PROFILES)) {
    const metrics = calculateHealthMetrics(input);
    const m = metrics.macroTargets;
    const daily = metrics.targetDailyCalories;
    const targets: NutritionTargets = {
      proteinG: m.proteinG, proteinUpperLimitG: m.proteinUpperLimitG, fatG: m.fatG,
      carbohydrateG: m.carbohydrateG, saturatedFatMaxG: m.saturatedFatMaxG, sodiumMaxMg: m.sodiumMaxMg,
    };
    const shares = targetMacroShares(targets, daily);
    for (const cuisines of CHOICES) {
      const filters = toPreferenceFilters({ cuisines } as never);
      const candidates: RecipeSummary[][] = [];
      // One at a time: the machine has little free memory.
      for (const spec of layout) {
        candidates.push(await ml.profileRecommendations({
          ...filters,
          targetMacroShares: shares,
          categories: SLOT_CATEGORIES[spec.slot],
          targetCaloriesPerMeal: slotTargetCalories(daily, spec),
          strict: true,
          limit: LIMIT,
          ...(AFTER && cuisines.length
            ? { perCuisineLimit: Math.max(25, Math.floor(200 / cuisines.length)) } : {}),
        }));
      }
      const matched = candidates.map((list, position) => {
        const target = slotTargetCalories(daily, layout[position]);
        const byId = new Map<number, number>();
        for (const recipe of list) {
          if (AFTER) {
            byId.set(recipe.id, matchedCuisines(recipe, filters.cuisines ?? []).length);
            continue;
          }
          const rest = (recipe.score as number)
            - 2 * calorieFit(recipe.calories as number, target)
            - MACRO_WEIGHT * macroFit(recipe, shares)
            - 0.1 * Math.log1p((recipe as { ratingsCount?: number }).ratingsCount ?? 0);
          const count = Math.round(rest / CUISINE_SCORE);
          if (Math.abs(rest - count * CUISINE_SCORE) > 0.01) unexplained += 1;
          if (cuisines.length === 0) controlMaxRemainder = Math.max(controlMaxRemainder, Math.abs(rest));
          byId.set(recipe.id, count);
        }
        return byId;
      });
      const started = Date.now();
      const plan = buildMealPlan({
        targetDailyCalories: daily, days: DAYS, mealsPerDay: MEALS, candidates,
        nutritionTargets: targets, servingOptions: SERVING_OPTIONS,
        ...(AFTER ? { cuisines: filters.cuisines } : {}),
      });
      const planMs = Date.now() - started;
      const items = plan.flatMap((day) => day.items);
      const slots = Object.fromEntries(layout.map((spec) => {
        const mine = items.filter((item) => item.position === spec.position);
        const counts = matched[spec.position];
        return [spec.slot, {
          candidates: candidates[spec.position].length,
          candidatesMatched: [...counts.values()].filter((n) => n > 0).length,
          candidatesKaggle: candidates[spec.position].filter((r) => r.catalogue === 'foodcom_kaggle').length,
          planned: mine.length,
          plannedMatched: mine.filter((item) => (counts.get(item.recipe.id) ?? 0) > 0).length,
        }];
      }));
      const run = {
        profile,
        targetDailyCalories: daily,
        cuisines,
        slots,
        plannedItems: items.length,
        planMs,
        perCuisine: AFTER ? Object.fromEntries((filters.cuisines ?? []).map((c) => [
          c, items.filter((i) => i.recipe.cuisines?.includes(c)).length])) : undefined,
        plannedMatched: Object.values(slots).reduce((sum, slot) => sum + slot.plannedMatched, 0),
        plannedMatchedTwoOrMore: items.filter((i) => (matched[i.position].get(i.recipe.id) ?? 0) > 1).length,
        daysAllTargets: plan.filter((d) => d.withinTolerance && d.nutrition?.withinTargets).length,
        dishes: items.map((i) => ({
          slot: i.slot, id: i.recipe.id, name: i.recipe.name,
          matched: matched[i.position].get(i.recipe.id) ?? 0, catalogue: i.recipe.catalogue,
        })),
      };
      runs.push(run);
      console.log(
        `${profile} [${cuisines.join('+') || 'none'}] planned ${run.plannedMatched}/${run.plannedItems}; ` +
        Object.entries(slots).map(([s, v]) => `${s} ${v.plannedMatched}/${v.planned} (cand ${v.candidatesMatched}/${v.candidates})`).join('; ') +
        `; days ok ${run.daysAllTargets}/${DAYS}; ${planMs} ms` +
        (AFTER ? ` ${JSON.stringify(run.perCuisine)}` : ''),
      );
    }
  }
  console.log(`control max remainder ${controlMaxRemainder.toFixed(4)}; unexplained ${unexplained}`);
  writeFileSync(OUTPUT, JSON.stringify({
    generatedAt: new Date().toISOString(), days: DAYS, mealsPerDay: MEALS, candidatesPerSlot: LIMIT,
    profiles: PROFILES, controlMaxRemainder, unexplained, runs,
  }, null, 2), 'utf8');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
