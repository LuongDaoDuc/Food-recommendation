/**
 * Chapter 127 on profiles no setting was chosen with: plans for gout, fatty
 * liver, oxalate stones, and two conditions that disagree. Every profile (16
 * per BMI category, as rework-plan-experiment.ts) gets one 7-day x 3-meal plan
 * per variant with the service's own buildDays (side foods included). Each
 * variant with foods to limit is compared with the plan of the same person
 * without it. Days are judged as the plan page shows them. Needs only the ML
 * service.
 *
 *   SEED=20270138 OUTPUT_NAME=condition_foods_heldout_ch127.json npx ts-node --transpile-only scripts/condition-foods-experiment.ts
 *   FROM=32 PROFILES=32 runs a part of the profiles.
 */
import { ConfigService } from '@nestjs/config';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MlClientService } from '../src/ml/ml-client.service';
import { conditionGoals } from '../src/meal-plans/condition-points';
import { itemAsEaten, knownMicronutrients, planMicronutrientGoals, recipeNameKey } from '../src/meal-plans/meal-planner';
import { BuiltDay, buildDays, PlanBasis } from '../src/meal-plans/plan-builder';
import { judgeDay, plannedItemData } from '../src/meal-plans/plan-items';
import { hasRedOrOrganMeat, limitedFoods, sideFoodsForConditions, sideFoodTableFor } from '../src/meal-plans/condition-foods';
import { rememberCandidates } from '../src/meal-plans/plan-rework';
import { conditionExclusions, HealthCondition } from '../src/nutrition/health-conditions';
import { allowedSideFoods, sideFoodTable, sideFoodUpperLimits, storedSideRecipe } from '../src/meal-plans/side-foods';
import { dayPotassium } from '../src/meal-plans/potassium-limit';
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
const FROM = Number(process.env.FROM ?? 0);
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

function basisOf(input: HealthInput, conditions: readonly HealthCondition[], follow: boolean): PlanBasis {
  const metrics = calculateHealthMetrics({ ...input, conditions: [...conditions] });
  const excludedIngredients = conditionExclusions(conditions);
  const goals = planMicronutrientGoals(metrics.micronutrientTargets);
  return {
    dailyCalories: metrics.targetDailyCalories,
    targets: metrics.macroTargets,
    mealsPerDay: 3,
    filters: { dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients, maxCookMinutes: null },
    history: EMPTY_HISTORY,
    preferred: new Set(),
    // Not followed = the conditions change targets and filters only, as before ch.127.
    conditions: follow ? conditions : [],
    bloodType: null,
    sugarMaxG: metrics.macroTargets.sugarMaxG,
    goals,
    pointGoals: goals,
    upperLimits: sideFoodUpperLimits(metrics.micronutrientTargets),
    // NO_SIDES=1 (ch.128, comparison only): the dishes get every calorie.
    sideFoods: process.env.NO_SIDES === '1' ? [] : sideFoodsForConditions(
      allowedSideFoods({ excludedIngredients }, sideFoodTableFor(follow ? conditions : [], sideFoodTable())), follow ? conditions : [],
    ),
    richCandidates: 100,
    mergeKnown: true,
    adjustSideAlternatives: true,
  };
}

const repeats = (days: readonly BuiltDay[]) => {
  const items = days.flatMap((d) => d.day.items);
  const names = items.map((i) => recipeNameKey(i.recipe.name));
  return items.length - new Set(items.map((i) => i.recipe.id)).size + names.filter((n, k) => n && names.indexOf(n) !== k).length;
};
const onTarget = (days: readonly BuiltDay[], basis: PlanBasis) => days.filter((d) =>
  judgeDay(d.day.items.map(plannedItemData), d.sides ?? [], basis.dailyCalories, basis.targets).onTarget).length;


/** The baseline is counted against the aims of all conditions. */
const ALL_AIMS: HealthCondition[] = ['hypertension', 'iron_deficiency', 'osteoporosis'];
/** Name, conditions of the person, followed by the plan or not, and what is counted as food to limit. */
const VARIANTS: Array<{ name: string; conditions: HealthCondition[]; follow: boolean; count: HealthCondition[]; limit?: number; judge?: number }> = [
  { name: 'none', conditions: [], follow: true, count: ['gout'] },
  { name: 'none_liver', conditions: [], follow: true, count: ['fatty_liver'] },
  { name: 'gout', conditions: ['gout'], follow: true, count: ['gout'] },
  { name: 'fatty_liver', conditions: ['fatty_liver'], follow: true, count: ['fatty_liver'] },
  { name: 'oxalate', conditions: ['kidney_stones', 'calcium_oxalate_stones'], follow: true, count: [] },
  { name: 'iron', conditions: ['iron_deficiency'], follow: true, count: ['gout'] },
  { name: 'iron_gout', conditions: ['iron_deficiency', 'gout'], follow: true, count: ['gout'] },
  { name: 'iron_ckd', conditions: ['iron_deficiency', 'chronic_kidney_disease'], follow: true, count: ['iron_deficiency', 'chronic_kidney_disease'] },
];
/** Ch.128: kidney disease by stage, stones of any type, uric acid stones, reflux. VARIANT_SET=ch128. */
const KIDNEY: HealthCondition[] = ['chronic_kidney_disease', 'ckd_stage_3_5'];
const VARIANTS_128: typeof VARIANTS = [
  { name: 'none_hypertension', conditions: [], follow: true, count: ['hypertension'] },
  { name: 'none_lipids', conditions: [], follow: true, count: ['high_blood_lipids'] },
  { name: 'none_diabetes', conditions: [], follow: true, count: ['type2_diabetes'] },
  { name: 'none_iron', conditions: [], follow: true, count: ['iron_deficiency'] },
  { name: 'none_gout', conditions: [], follow: true, count: ['gout'] },
  { name: 'none_liver', conditions: [], follow: true, count: ['fatty_liver'] },
  // follow: false = only the targets change, as before ch.128 (iron and osteoporosis: no preference at all).
  { name: 'hypertension_targets_only', conditions: ['hypertension'], follow: false, count: ['hypertension'] },
  { name: 'diabetes_targets_only', conditions: ['type2_diabetes'], follow: false, count: ['type2_diabetes'] },
  { name: 'gout', conditions: ['gout'], follow: true, count: ['gout'] },
  { name: 'fatty_liver', conditions: ['fatty_liver'], follow: true, count: ['fatty_liver'] },
  { name: 'hypertension', conditions: ['hypertension'], follow: true, count: ['hypertension'] },
  { name: 'lipids', conditions: ['high_blood_lipids'], follow: true, count: ['high_blood_lipids'] },
  { name: 'heart', conditions: ['cardiovascular'], follow: true, count: ['cardiovascular'] },
  { name: 'diabetes', conditions: ['type2_diabetes'], follow: true, count: ['type2_diabetes'] },
  { name: 'iron', conditions: ['iron_deficiency'], follow: true, count: ['iron_deficiency'] },
  { name: 'iron_hypertension', conditions: ['iron_deficiency', 'hypertension'], follow: true, count: ['iron_deficiency', 'hypertension'] },
  { name: 'osteoporosis', conditions: ['osteoporosis'], follow: true, count: ['osteoporosis'] },
  { name: 'none_ckd', conditions: [], follow: true, count: ['chronic_kidney_disease'] },
  { name: 'none_reflux', conditions: [], follow: true, count: ['reflux_gastritis'] },
  { name: 'none_stones', conditions: [], follow: true, count: ['kidney_stones'] },
  { name: 'none_uric', conditions: [], follow: true, count: ['kidney_stones', 'uric_acid_stones'] },
  { name: 'ckd_unknown', conditions: ['chronic_kidney_disease'], follow: true, count: ['chronic_kidney_disease'] },
  { name: 'ckd_3_5', conditions: KIDNEY, follow: true, count: ['chronic_kidney_disease'] },
  { name: 'ckd_3_5_diabetes', conditions: ['type2_diabetes', ...KIDNEY], follow: true, count: ['chronic_kidney_disease'] },
  { name: 'ckd_3_5_iron', conditions: ['iron_deficiency', ...KIDNEY], follow: true, count: ['iron_deficiency', 'chronic_kidney_disease'] },
  { name: 'ckd_3_5_potassium', conditions: [...KIDNEY, 'ckd_limit_potassium'], follow: true, count: ['chronic_kidney_disease'] },
  { name: 'ckd_3_5_phosphorus', conditions: [...KIDNEY, 'ckd_limit_phosphorus'], follow: true, count: ['chronic_kidney_disease'] },
  { name: 'ckd_3_5_both', conditions: [...KIDNEY, 'ckd_limit_potassium', 'ckd_limit_phosphorus'], follow: true, count: ['chronic_kidney_disease'] },
  { name: 'stones', conditions: ['kidney_stones'], follow: true, count: ['kidney_stones'] },
  { name: 'oxalate', conditions: ['kidney_stones', 'calcium_oxalate_stones'], follow: true, count: ['kidney_stones'] },
  { name: 'uric', conditions: ['kidney_stones', 'uric_acid_stones'], follow: true, count: ['kidney_stones', 'uric_acid_stones'] },
  { name: 'reflux', conditions: ['reflux_gastritis'], follow: true, count: ['reflux_gastritis'] },
];
/** Ch.129: a doctor's potassium limit (mg). `judge` = the limit the days are counted against when the plan knows none. */
const ADVISED: HealthCondition[] = [...KIDNEY, 'ckd_limit_potassium'];
const VARIANTS_129: typeof VARIANTS = [
  { name: 'advice_only', conditions: ADVISED, follow: true, count: ['chronic_kidney_disease'], judge: 2000 },
  ...[2000, 2500, 3000].map((limit) => ({
    name: `limit_${limit}`, conditions: ADVISED, follow: true, count: ['chronic_kidney_disease'] as HealthCondition[], limit,
  })),
  { name: 'limit_2000_phosphorus', conditions: [...ADVISED, 'ckd_limit_phosphorus'], follow: true, count: ['chronic_kidney_disease'], limit: 2000 },
];
const VARIANT_SETS: Record<string, typeof VARIANTS> = { ch128: VARIANTS_128, ch129: VARIANTS_129 };
const OXALATE = /spinach|rhubarb|sorrel|swiss chard|\bnuts?\b|peanut|almond|walnut|cashew|pecan|hazelnut|pistachio|macadamia|wheat bran/;
const NOT_OXALATE = /nutmeg|coconut|butternut|doughnut|water chestnut|\w*nut-free/g;

interface Sum {
  plans: number; days: number; onTarget: number; repeats: number; dishes: number; limitedDishes: number; redMeatDishes: number;
  sugarG: number; proteinG: number; ironShare: number; calciumShare: number; vitaminDShare: number; estimated: number;
  potassiumShare: number; vitaminCShare: number; proteinPerKg: number; missedTargets: Record<string, number>;
  /** Days whose known amounts reach the DRI need, and (aim) the amount the condition aims for. */
  needDays: Record<string, number>; aimDays: Record<string, number>;
  sideFoods: number; limitedSides: number; oxalateFoods: number; maxMs: number; limited: Record<string, number>;
  /** Ch.129: days by dayPotassium, and the known mg added up. */
  potassium?: Record<'within' | 'unknown' | 'above' | 'withinOnTarget' | 'mg' | 'kcalOff', number>;
}
const sums: Record<string, Sum> = {};

async function main() {
  const ml = new MlClientService({ get: (key: string, fallback?: unknown) => (key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : fallback) } as unknown as ConfigService);
  const profiles = makeProfiles().slice(FROM, FROM + LIMIT);
  const failed: string[] = [];
  const missed: Array<{ profile: number; variant: string; kcal: number; days: number }> = [];
  const oxalateNames = new Set<string>();
  let done = 0;
  for (const input of profiles) {
    const source = rememberCandidates(ml);
    /** The plan of the same conditions is made once per profile. */
    const plans = new Map<string, BuiltDay[]>();
    const only = process.env.ONLY?.split(',');
    for (const { name, conditions, follow, count, limit, judge } of (VARIANT_SETS[process.env.VARIANT_SET ?? ''] ?? VARIANTS).filter((v) => !only || only.includes(v.name))) {
      const basis = { ...basisOf(input, conditions, follow), potassiumLimitMg: limit ?? null };
      const t0 = performance.now();
      const planKey = `${conditions.join()}:${follow}:${limit}`;
      let plan: BuiltDay[];
      try {
        plan = plans.get(planKey) ?? await buildDays(source, basis, { days: DAYS, previous: null });
        plans.set(planKey, plan);
      } catch (error) {
        failed.push(`${done}:${name}:${(error as Error).message}`);
        continue;
      }
      const sum = (sums[name] ??= {
        plans: 0, days: 0, onTarget: 0, repeats: 0, dishes: 0, limitedDishes: 0, redMeatDishes: 0, sugarG: 0, proteinG: 0, ironShare: 0,
        calciumShare: 0, vitaminDShare: 0, potassiumShare: 0, vitaminCShare: 0, proteinPerKg: 0, missedTargets: {}, needDays: {}, aimDays: {}, estimated: 0, sideFoods: 0, limitedSides: 0, oxalateFoods: 0, maxMs: 0, limited: {},
      });
      sum.maxMs = Math.max(sum.maxMs, Math.round(performance.now() - t0));
      sum.plans += 1;
      sum.days += plan.length;
      const ok = onTarget(plan, basis);
      sum.onTarget += ok;
      if (ok < plan.length) missed.push({ profile: done, variant: name, kcal: basis.dailyCalories, days: plan.length - ok });
      sum.repeats += repeats(plan);
      for (const { day, sides } of plan) {
        const judged = judgeDay(day.items.map(plannedItemData), sides ?? [], basis.dailyCalories, basis.targets);
        sum.proteinPerKg += (judged.nutrition?.proteinG ?? 0) / input.weightKg;
        for (const off of judged.nutrition?.offTargets ?? []) {
          const key = `${off.nutrient} ${off.direction}`;
          sum.missedTargets[key] = (sum.missedTargets[key] ?? 0) + 1;
        }
        const limitMg = limit ?? judge;
        if (limitMg) {
          const k = dayPotassium([...day.items.map(itemAsEaten), ...(sides ?? []).map(storedSideRecipe)], limitMg);
          const counts = (sum.potassium ??= { within: 0, unknown: 0, above: 0, withinOnTarget: 0, mg: 0, kcalOff: 0 });
          counts[k.status] += 1;
          counts.mg += k.mg;
          if (k.status === 'within' && judged.onTarget) counts.withinOnTarget += 1;
          if (!judged.withinTolerance) counts.kcalOff += 1;
        }
        const known = knownMicronutrients(day.items.map(itemAsEaten)).amounts;
        const aims = conditionGoals(basis.goals, conditions.length > 0 ? conditions : ALL_AIMS)!;
        for (const key of ['iron', 'calcium', 'vitaminD', 'potassium', 'vitaminC'] as const) {
          const amount = known[key] + (sides ?? []).reduce((total, side) => total + (side.micronutrients[key] ?? 0), 0);
          if (amount >= basis.goals![key]!) sum.needDays[key] = (sum.needDays[key] ?? 0) + 1;
          if (amount >= aims[key]!) sum.aimDays[key] = (sum.aimDays[key] ?? 0) + 1;
        }
        for (const { recipe, servings } of day.items) {
          const limited = limitedFoods(recipe.ingredients, count);
          sum.dishes += 1;
          sum.limitedDishes += limited.length > 0 ? 1 : 0;
          for (const food of limited) sum.limited[food] = (sum.limited[food] ?? 0) + 1;
          sum.redMeatDishes += hasRedOrOrganMeat(recipe.ingredients) ? 1 : 0;
          sum.sugarG += (recipe.nutrition?.sugarG ?? 0) * servings;
          sum.proteinG += (recipe.nutrition?.proteinG ?? 0) * servings;
          const micros = recipe.estimatedMicronutrients?.perServing;
          if (micros) sum.estimated += 1;
          for (const [key, share] of [['iron', 'ironShare'], ['calcium', 'calciumShare'], ['vitaminD', 'vitaminDShare'], ['potassium', 'potassiumShare'], ['vitaminC', 'vitaminCShare']] as const) {
            sum[share] += ((micros?.[key] ?? 0) * servings) / basis.goals![key]!;
          }
          for (const i of recipe.ingredients) {
            if (OXALATE.test(i.toLowerCase().replace(NOT_OXALATE, ''))) { sum.oxalateFoods += 1; if (name === 'oxalate') oxalateNames.add(i); }
          }
        }
        for (const side of sides ?? []) {
          sum.sideFoods += 1;
          sum.limitedSides += limitedFoods([side.name], count).length > 0 ? 1 : 0;
          for (const [key, share] of [['iron', 'ironShare'], ['calcium', 'calciumShare'], ['vitaminD', 'vitaminDShare'], ['potassium', 'potassiumShare'], ['vitaminC', 'vitaminCShare']] as const) {
            sum[share] += (side.micronutrients[key] ?? 0) / basis.goals![key]!;
          }
        }
      }
    }
    done += 1;
    if (done % 4 === 0 || done === profiles.length) {
      console.log(`${done}/${profiles.length}`, Object.entries(sums).map(([k, v]) => `${k} ${v.onTarget}/${v.days} lim ${v.limitedDishes} red ${v.redMeatDishes} K ${JSON.stringify(v.potassium ?? {})}`).join(' | '));
    }
  }
  const out = { seed: SEED, from: FROM, profiles: profiles.length, days: DAYS, mealsPerDay: 3, sums, failed, missed, oxalateNamesInOxalatePlans: [...oxalateNames],
    note: 'Shares are summed over days: ironShare / days = mean share of the daily need from dishes with an estimate and side foods. none/none_liver = the same plan, counted for gout / fatty liver.' };
  writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out));
}
main().catch((error) => { console.error(error); process.exit(1); });
