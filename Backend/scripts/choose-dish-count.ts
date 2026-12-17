/**
 * ch.121 (measurement only, no app change): if a user could pick the
 * replacement of one dish from a list ("Choose dish" next to "Swap dish"),
 * how many dishes would the list hold? A dish counts when, with the portion
 * chooseReplacement gives it (0.5-2), the day still meets every target
 * (calories ±5 % and every nutrient target, penalty 0), exactly as the swap
 * judges a day.
 *
 * Runs the service's own MealPlansService.create and findReplacement on the
 * real PostgreSQL database and ML service: chooseReplacement (meal-planner
 * export) and fetchCandidates are wrapped to see the pools and arguments the
 * swap uses; nothing of a plan is changed. Each plan is deleted after it is
 * measured, so the next one does not avoid its dishes (ch.107). Only the demo
 * account created by this run is changed and deleted (by exact id).
 *
 * Profiles: random, seed HOLDOUT_SEED (20270130), PER_CATEGORY per BMI
 * category; variants: no cuisine, Vietnamese, four cuisines, egg/nut/milk
 * avoided. 7 days x 3 meals, account plans.
 *
 *   (repo root)  ML service ready on :8001
 *   (Backend)    OUTPUT_NAME=choose_dish_count_ch121.json npx ts-node --transpile-only scripts/choose-dish-count.ts
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import * as planner from '../src/meal-plans/meal-planner';
import { MealPlansService } from '../src/meal-plans/meal-plans.service';
import { MlClientService } from '../src/ml/ml-client.service';
import { RecipeSummary } from '../src/ml/ml.types';
import { ProfilesService } from '../src/profiles/profiles.service';
import { RatingsService } from '../src/recipes/ratings.service';
import { GuestSessionService } from '../src/auth/guest-session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { provisionAccount } from '../src/auth/account-provisioning';
import {
  ACTIVITY_LEVELS,
  ALLOWED_GOALS,
  BmiCategory,
  bmiCategory,
  GENDERS,
  HealthInput,
} from '../src/nutrition/nutrition.calculator';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);
const SEED = Number(process.env.HOLDOUT_SEED ?? 20270130);
const PER_CATEGORY = Number(process.env.PER_CATEGORY ?? 4);
const DAYS = 7;
const LIST_SIZES = [3, 5, 10];
const VARIANTS: Array<{ key: string; cuisines: string[]; excludedIngredients: string[] }> = [
  { key: 'none', cuisines: [], excludedIngredients: [] },
  { key: 'vietnamese', cuisines: ['vietnamese'], excludedIngredients: [] },
  { key: 'four', cuisines: ['vietnamese', 'korean', 'italian', 'mexican'], excludedIngredients: [] },
  { key: 'avoid_egg_nut_milk', cuisines: [], excludedIngredients: ['egg', 'nut', 'milk'] },
].filter((v) => !process.env.VARIANTS || process.env.VARIANTS.split(',').includes(v.key));
const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

const BMI_RANGES: Record<BmiCategory, [number, number]> = {
  Underweight: [16.0, 18.4],
  Normal: [18.5, 24.9],
  Overweight: [25.0, 29.9],
  Obese: [30.0, 40.0],
};

// Same generator as holdout-plan-experiment.ts / replace-item-experiment.ts.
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

type ChooseArgs = Parameters<typeof planner.chooseReplacement>;
interface Attempt { relaxed: boolean; excluded: number; calls: ChooseArgs[] }

/** A stored item as the planner sees it (copy of itemAsRecipe in meal-plans.service.ts). */
function itemAsRecipe(item: Record<string, any>): RecipeSummary {
  return {
    id: item.recipeId,
    name: item.recipeName,
    minutes: null,
    category: item.category,
    calories: item.calories,
    nutritionPdv: {
      protein_pdv: item.proteinPdv,
      total_fat_pdv: item.fatPdv,
      carbohydrates_pdv: item.carbohydratesPdv,
      saturated_fat_pdv: item.saturatedFatPdv,
      sodium_pdv: item.sodiumPdv,
    },
    nutrition: { fiberG: item.fiberG, sugarG: item.sugarG },
    dietary: {},
    ingredients: [],
    tags: [],
    ratingsCount: 0,
  } as unknown as RecipeSummary;
}

/** Penalty of the day as it is now (the item with its stored portion), judged like a swap. */
function penaltyBefore(args: ChooseArgs, item: Record<string, any>): number {
  const [, , , dayCalories, , context] = args;
  const eaten = planner.scaleRecipe(itemAsRecipe(item), item.servings);
  return planner.targetPenalty([...(context?.otherRecipes ?? []), eaten], dayCalories, context?.targets);
}

/** Dishes of one pool that keep the day on every target, with the portion chooseReplacement gives them. */
function fitting(args: ChooseArgs, original: typeof planner.chooseReplacement, cuisines: string[], before = 0) {
  const [pool, slotTarget, otherCalories, dayCalories, excluded, context, names, servingChoice] = args;
  let notWorse = 0;
  const nameKeys = new Set<string>();
  const fit: Array<{ id: number; servings: number; cuisine: boolean }> = [];
  let considered = 0;
  for (const recipe of pool) {
    const choice = original([recipe], slotTarget, otherCalories, dayCalories, excluded, context, names, servingChoice);
    if (!choice) continue;
    considered += 1;
    const eaten = planner.scaleRecipe(choice.recipe, choice.servings);
    const penalty = planner.targetPenalty([...(context?.otherRecipes ?? []), eaten], dayCalories, context?.targets);
    if (penalty <= before + 1e-9) notWorse += 1;
    if (penalty > 1e-9) continue;
    const key = planner.recipeNameKey(recipe.name);
    if (nameKeys.has(key)) continue; // one dish per normalised name (ch.51)
    nameKeys.add(key);
    fit.push({
      id: recipe.id,
      servings: choice.servings,
      cuisine: cuisines.length > 0 && planner.matchedCuisines(recipe, cuisines).length > 0,
    });
  }
  return { pool: pool.length, considered, fit, notWorse };
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function summarise(counts: number[]) {
  const sorted = [...counts].sort((a, b) => a - b);
  const n = sorted.length;
  const share = (pred: (c: number) => boolean) => ({ count: sorted.filter(pred).length, percent: n ? Math.round((1000 * sorted.filter(pred).length) / n) / 10 : null });
  return {
    slots: n,
    median: quantile(sorted, 0.5),
    p10: quantile(sorted, 0.1),
    p25: quantile(sorted, 0.25),
    min: sorted[0] ?? null,
    atLeast: Object.fromEntries(LIST_SIZES.map((k) => [k, share((c) => c >= k)])),
    zero: share((c) => c === 0),
    below3: share((c) => c < 3),
  };
}

async function waitForMl(baseUrl: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok && ((await res.json()) as { status?: string }).status === 'ready') return;
    } catch {
      // not ready
    }
    if (attempt > 120) throw new Error('ML service did not become ready.');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function main() {
  const baseUrl = process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001';
  await waitForMl(baseUrl);
  const configService = {
    get: (key: string, fallback?: unknown) =>
      key === 'ML_SERVICE_TIMEOUT_MS' ? 60000 : (process.env[key] ?? fallback),
  } as unknown as ConfigService;
  const prisma = createPrismaClient() as unknown as PrismaService;
  const ml = new MlClientService(configService);
  const profiles = new ProfilesService(prisma);
  const service = new MealPlansService(prisma, ml, profiles, new RatingsService(prisma, ml), new GuestSessionService(prisma), configService);

  // Wrap the two steps of findReplacement that show what a swap chooses from.
  const original = planner.chooseReplacement;
  let attempts: Attempt[] = [];
  (planner as { chooseReplacement: typeof original }).chooseReplacement = (...args: ChooseArgs) => {
    attempts[attempts.length - 1]?.calls.push(args);
    return original(...args);
  };
  const svc = service as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const fetchCandidates = svc.fetchCandidates.bind(service);
  svc.fetchCandidates = (spec: unknown, kcal: unknown, filters: unknown, options: unknown) => {
    const o = options as { relaxed: boolean; exclude: number[] };
    attempts.push({ relaxed: o.relaxed, excluded: o.exclude.length, calls: [] });
    return fetchCandidates(spec, kcal, filters, options);
  };

  let userId: string | null = null;
  const rows: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const t0 = Date.now();
  try {
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const principal = { kind: 'user' as const, userId: user.id, role: 'user' };
    for (const profile of makeProfiles()) {
      try {
        await profiles.upsertHealthProfile(user.id, profile.input as never);
      } catch (error) {
        errors.push(`${profile.key}: health profile rejected (${(error as Error).message})`);
        continue;
      }
      for (const variant of VARIANTS) {
        await profiles.updateProfile(user.id, { cuisines: variant.cuisines, excludedIngredients: variant.excludedIngredients } as never);
        let planId: string | null = null;
        try {
          const created = (await service.create(principal, { days: DAYS, mealsPerDay: 3 } as never)) as { id: string };
          planId = created.id;
          const plan = (await svc.findOwned(principal, planId)) as { items: Array<Record<string, unknown>> };
          for (const item of plan.items) {
            attempts = [];
            let swapFound = true;
            let swapCode: string | null = null;
            try {
              await svc.findReplacement(principal, plan, item);
            } catch (error) {
              swapFound = false;
              swapCode = ((error as { response?: { code?: string } }).response?.code) ?? (error as Error).message;
            }
            // The list is drawn from the first pool (slot categories, dishes swapped away excluded),
            // and, as a second count, from the first two pools together (relaxed categories added).
            const first = attempts[0]?.calls[0];
            const second = attempts[1]?.calls[0];
            const before = first ? penaltyBefore(first, item) : null;
            const empty = { pool: 0, considered: 0, fit: [], notWorse: 0 };
            const strict = first ? fitting(first, original, variant.cuisines, before ?? 0) : empty;
            const relaxed = second ? fitting(second, original, variant.cuisines, before ?? 0) : empty;
            const union = new Map<number, boolean>();
            for (const f of [...strict.fit, ...relaxed.fit]) union.set(f.id, f.cuisine);
            rows.push({
              profile: profile.key,
              goal: profile.input.goal,
              variant: variant.key,
              dayIndex: item.dayIndex,
              position: item.position,
              swapFound,
              swapCode,
              attempts: attempts.map((a) => ({ relaxed: a.relaxed, excluded: a.excluded })),
              dayOnTargetBefore: before !== null && before <= 1e-9,
              penaltyBefore: before === null ? null : Math.round(before * 1e6) / 1e6,
              notWorseStrict: strict.notWorse,
              poolStrict: strict.pool,
              fitStrict: strict.fit.length,
              fitStrictCuisine: strict.fit.filter((f) => f.cuisine).length,
              fitStrictServingsNot1: strict.fit.filter((f) => f.servings !== 1).length,
              poolRelaxed: relaxed.pool,
              fitWithRelaxed: union.size,
              fitWithRelaxedCuisine: [...union.values()].filter(Boolean).length,
            });
          }
          const last = rows.slice(-plan.items.length);
          const med = summarise(last.map((r) => r.fitStrict as number)).median;
          console.log(`${profile.key} ${variant.key}: ${plan.items.length} slots, median ${med} dishes fit (${Math.round((Date.now() - t0) / 1000)} s)`);
        } catch (error) {
          errors.push(`${profile.key}/${variant.key}: ${(error as Error).message}`);
          console.log(`${profile.key} ${variant.key}: error ${(error as Error).message}`);
        } finally {
          if (planId) await prisma.mealPlan.deleteMany({ where: { id: planId, userId: user.id } });
        }
      }
    }
  } finally {
    const deleted = { users: 0 };
    if (userId) {
      const id = userId;
      const [, users] = await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: id }, { actorUserId: id }] } }),
        prisma.user.deleteMany({ where: { id, emailNormalized: EMAIL } }),
      ]);
      deleted.users = users.count;
    }
    const byVariant = Object.fromEntries(VARIANTS.map((v) => {
      const r = rows.filter((row) => row.variant === v.key);
      return [v.key, {
        strictPool: summarise(r.map((x) => x.fitStrict as number)),
        // Slots whose day meets every target before the change: the list keeps it so.
        dayOnTargetBefore: summarise(r.filter((x) => x.dayOnTargetBefore).map((x) => x.fitStrict as number)),
        // Slots of a day already off target: dishes that leave it no further off.
        dayOffTargetBeforeNotWorse: summarise(r.filter((x) => !x.dayOnTargetBefore).map((x) => x.notWorseStrict as number)),
        withRelaxedPool: summarise(r.map((x) => x.fitWithRelaxed as number)),
        cuisineDishesStrictPool: v.cuisines.length ? summarise(r.map((x) => x.fitStrictCuisine as number)) : undefined,
        swapNotFound: r.filter((x) => !x.swapFound).length,
        fitWithOtherPortion: r.reduce((s, x) => s + (x.fitStrictServingsNot1 as number), 0),
        fitTotal: r.reduce((s, x) => s + (x.fitStrict as number), 0),
      }];
    }));
    const bySlot = Object.fromEntries([0, 1, 2].map((p) => [p, summarise(rows.filter((x) => x.position === p).map((x) => x.fitStrict as number))]));
    const output = {
      generatedUtc: new Date().toISOString(),
      seed: SEED,
      perCategory: PER_CATEGORY,
      days: DAYS,
      mealsPerDay: 3,
      fitRule: 'day penalty 0 (calories within ±5 % and every nutrient target) with the portion chooseReplacement gives; one dish per normalised name',
      variants: VARIANTS,
      overall: summarise(rows.map((x) => x.fitStrict as number)),
      byVariant,
      byPosition: bySlot,
      seconds: Math.round((Date.now() - t0) / 1000),
      errors,
      deleted,
      rows,
    };
    writeFileSync(FILE, JSON.stringify(output, null, 2), 'utf8');
    console.log(JSON.stringify({ overall: output.overall, byVariant: Object.fromEntries(Object.entries(byVariant).map(([k, v]) => [k, { all: v.strictPool.median, onTarget: v.dayOnTargetBefore, offTargetNotWorse: v.dayOffTargetBeforeNotWorse }])), errors: errors.length, deleted }, null, 1));
    await (prisma as unknown as { $disconnect: () => Promise<void> }).$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
