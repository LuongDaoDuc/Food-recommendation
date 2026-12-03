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
  buildMealPlan,
  DEFAULT_SERVING_TUNING,
  itemAsEaten,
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
  GENDERS,
  HealthInput,
  macroTargets,
  OBESE_LOSS_PROTEIN,
  usesAdjustedWeightProtein,
} from '../src/nutrition/nutrition.calculator';

// HOLDOUT_SEED / MACRO_AWARE / OUTPUT_NAME select the run:
//   seed 20261125, no protein ranking -> holdout_plan_experiment.json (first held-out set)
//   seed 20261126, both settings      -> second held-out set (evaluates the protein ranking,
//                                        which was designed after seeing the first set)
// COMPARE_GRAMS=1 (requires OUTPUT_NAME): same candidates, planned once with %DV
// only (as before) and once with the published grams from recipe_enrichment.csv;
// each plan is scored with both nutrient views (chapter 47+).
const SEED = Number(process.env.HOLDOUT_SEED ?? 20261125);
const MACRO_AWARE = process.env.MACRO_AWARE === '1';
const COMPARE_GRAMS = process.env.COMPARE_GRAMS === '1';
if (COMPARE_GRAMS && !process.env.OUTPUT_NAME) {
  throw new Error('COMPARE_GRAMS=1 needs OUTPUT_NAME (do not overwrite older results).');
}
const OUTPUT_NAME = process.env.OUTPUT_NAME ?? 'holdout_plan_experiment.json';
// EXCLUDED_INGREDIENTS=egg,nut (chapter 50+, requires OUTPUT_NAME): every
// profile excludes these ingredients, to measure the ingredient filter.
const EXCLUDED = (process.env.EXCLUDED_INGREDIENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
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
  const ok = { calories: 0, protein: 0, fat: 0, carbohydrate: 0, saturatedFat: 0, sodium: 0, all: 0 };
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
    const okKeys = ['calories', 'protein', 'fat', 'carbohydrate', 'saturatedFat', 'sodium', 'all'] as const;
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
    const metrics = calculateHealthMetrics(profile.input, LEGACY_ACTIVITY ? LEGACY_ACTIVITY_MULTIPLIERS : ACTIVITY_MULTIPLIERS);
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
      saturatedFatMaxG: m.saturatedFatMaxG,
      sodiumMaxMg: m.sodiumMaxMg,
    };
    const t0 = Date.now();
    const candidates = await Promise.all(
      layout.map((spec) =>
        ml.profileRecommendations({
          categories: SLOT_CATEGORIES[spec.slot],
          targetCaloriesPerMeal: slotTargetCalories(metrics.targetDailyCalories, spec),
          targetMacroShares: MACRO_AWARE ? targetMacroShares(targets, metrics.targetDailyCalories) : undefined,
          strict: true,
          excludedIngredients: EXCLUDED.length ? EXCLUDED : undefined,
          dietary: DIETARY.length ? DIETARY : undefined,
          maxCookMinutes: MAX_MINUTES ?? undefined,
          limit: CANDIDATES_PER_SLOT,
          ...(CUISINES.length
            ? {
                cuisines: CUISINES,
                ...(CUISINE_PLANNER ? { perCuisineLimit: Math.max(25, Math.floor(200 / CUISINES.length)) } : {}),
              }
            : {}),
        }),
      ),
    );
    const t1 = Date.now();
    const base = {
      targetDailyCalories: metrics.targetDailyCalories, days: DAYS, mealsPerDay: MEALS, candidates,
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
    const macroPlan = buildMealPlan({ ...base, nutritionTargets: targets });
    const t2 = Date.now();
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
              }];
            }),
          )
        : undefined,
    };
    results.push(result);
    const extra = PORTIONS
      ? ' | portions ' + Object.entries(result.portions as Record<string, any>).map(([k, v]) => `${k}=${v.macroAware.daysOk.all}/7 dev ${v.macroAware.meanAbsDeviationPct}%`).join(' ')
      : '';
    console.log(`${profile.key} ${profile.input.goal} ${metrics.targetDailyCalories} kcal: ${result.macroAware.daysOk.all}/7 dev ${result.macroAware.meanAbsDeviationPct}% (calorie-only ${result.calorieOnlyDaysAllOk}/7)${extra}`);
  }
  const summary = COMPARE_GRAMS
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
        };
      })();
  if (summary) console.log(JSON.stringify(summary));
  const output = { generatedUtc: new Date().toISOString(), seed: SEED, activityMultipliers: LEGACY_ACTIVITY ? 'legacy' : 'ch86', proteinRule: LEGACY_PROTEIN ? 'legacy' : CH87_PROTEIN ? 'ch87' : 'ch88', macroAwareRetrieval: MACRO_AWARE, compareGrams: COMPARE_GRAMS, excludedIngredients: EXCLUDED, dietary: DIETARY, cuisines: CUISINES, cuisinePlanner: CUISINES.length ? CUISINE_PLANNER : undefined, maxCookMinutes: MAX_MINUTES, portions: PORTIONS, servingOptions: PORTIONS ? SERVING_OPTIONS : undefined, servingGrid: PORTIONS ? SERVING_GRID : undefined, summary, days: DAYS, mealsPerDay: MEALS, candidatesPerSlot: CANDIDATES_PER_SLOT, profiles: results };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
