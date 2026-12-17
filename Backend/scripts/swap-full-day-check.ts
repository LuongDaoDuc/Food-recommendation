/**
 * ch.121b (before/after): does "Swap dish" keep a day that meets every target
 * on target once its side foods are chosen again? For every meal of every
 * plan the swap is chosen twice on the same plan, with PLAN_SWAP_FULL_DAY=0
 * (as before ch.121b) and =1 (whole day checked), and the day is judged as
 * the plan page judges it (dayKeptAfter). Nothing of a plan is changed; each
 * plan is deleted after it is measured. Only the demo account created by this
 * run is changed and deleted (by exact id). Real PostgreSQL + ML service.
 *
 *   (Backend) OUTPUT_NAME=swap_full_day_ch121b.json npx ts-node --transpile-only scripts/swap-full-day-check.ts
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { dayKeptAfter, MealPlansService, planTargets } from '../src/meal-plans/meal-plans.service';
import { parseSideFoods } from '../src/meal-plans/side-foods';
import { MlClientService } from '../src/ml/ml-client.service';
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
const SEED = Number(process.env.HOLDOUT_SEED ?? 20270131);
const PER_CATEGORY = Number(process.env.PER_CATEGORY ?? 4);
const DAYS = 7;
const VARIANTS: Array<{ key: string; cuisines: string[]; excludedIngredients: string[] }> = [
  { key: 'none', cuisines: [], excludedIngredients: [] },
  { key: 'four', cuisines: ['vietnamese', 'korean', 'italian', 'mexican'], excludedIngredients: [] },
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
  const svc = service as unknown as Record<string, (...a: unknown[]) => Promise<any>>;

  let userId: string | null = null;
  const rows: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const t0 = Date.now();
  try {
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const principal = { kind: 'user' as const, userId: user.id, role: 'user' };
    for (const profile of makeProfiles().filter((p) => !process.env.PROFILES || process.env.PROFILES.split(',').includes(p.key))) {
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
          const created = (await service.create(principal, { days: DAYS, mealsPerDay: 3 } as never)) as any;
          planId = created.id;
          const plan = await svc.findOwned(principal, planId);
          const targets = planTargets(plan)!;
          const hasSides = parseSideFoods(plan.sideFoods) !== null;
          for (const item of plan.items) {
            const day = created.dayPlans.find((d: any) => d.dayIndex === item.dayIndex);
            const onTargetBefore = day.withinTolerance === true && day.nutrition?.withinTargets === true;
            const judge = async (flag: string) => {
              process.env.PLAN_SWAP_FULL_DAY = flag;
              try {
                const r = await svc.findReplacement(principal, plan, item);
                const sides = await svc.sideFoodsAfterSwap(plan, item, r, r.filters);
                const kept = sides ? dayKeptAfter(plan, item, r, sides, targets) : null;
                return { recipeId: r.recipe.id, kept };
              } catch (error) {
                return { recipeId: null, kept: null, code: (error as any).response?.code ?? (error as Error).message };
              }
            };
            const before = await judge('0');
            const after = await judge('1');
            // Diagnosis of a day that slipped: the dish-level verdict and the checked list.
            let diagnosis: Record<string, unknown> | undefined;
            if (before.kept === false || after.kept === false) {
              const setup = await svc.replacementSetup(principal, plan, item);
              const { scaleRecipe, targetPenalty } = await import('../src/meal-plans/meal-planner');
              const nowRecipe = scaleRecipe({ ...(await ml.recipesByIds([item.recipeId]))[0], calories: item.calories } as never, item.servings);
              const list = await svc.replacementChoiceList(principal, plan, item, 10);
              diagnosis = {
                dishPenaltyNow: targetPenalty([...setup.others, nowRecipe], setup.dayCalories, setup.targets ?? undefined),
                listDayOnTarget: list.dayOnTarget,
                listed: list.choices.length,
              };
            }
            rows.push({
              diagnosis,
              profile: profile.key, variant: variant.key, dayIndex: item.dayIndex, position: item.position, hasSides,
              onTargetBefore, before, after, changedDish: before.recipeId !== after.recipeId,
            });
          }
          console.log(`${profile.key} ${variant.key}: done (${Math.round((Date.now() - t0) / 1000)} s)`);
        } catch (error) {
          errors.push(`${profile.key}/${variant.key}: ${(error as Error).message}`);
          console.log(`${profile.key} ${variant.key}: error ${(error as Error).message}`);
        } finally {
          if (planId) await prisma.mealPlan.deleteMany({ where: { id: planId, userId: user.id } });
        }
      }
    }
  } finally {
    delete process.env.PLAN_SWAP_FULL_DAY;
    const deleted = { users: 0 };
    if (userId) {
      const id = userId;
      const [, users] = await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: id }, { actorUserId: id }] } }),
        prisma.user.deleteMany({ where: { id, emailNormalized: EMAIL } }),
      ]);
      deleted.users = users.count;
    }
    const summary = (subset: Array<Record<string, any>>) => {
      const on = subset.filter((r) => r.onTargetBefore && r.hasSides);
      return {
        swaps: subset.length,
        fromOnTargetDays: on.length,
        keptBefore: on.filter((r) => r.before.kept === true).length,
        lostBefore: on.filter((r) => r.before.kept === false).length,
        keptAfter: on.filter((r) => r.after.kept === true).length,
        lostAfter: on.filter((r) => r.after.kept === false).length,
        dishChanged: subset.filter((r) => r.changedDish).length,
        noReplacementAfter: subset.filter((r) => r.after.recipeId === null).length,
        refusedAfter: subset.filter((r) => r.after.code === 'no_dish_keeps_targets').length,
        refusedBefore: subset.filter((r) => r.before.code === 'no_dish_keeps_targets').length,
      };
    };
    const output = {
      generatedUtc: new Date().toISOString(),
      seed: SEED,
      perCategory: PER_CATEGORY,
      days: DAYS,
      mealsPerDay: 3,
      rule: 'day on target before (withinTolerance and withinTargets on the plan page); kept = dayKeptAfter after the swap with its side foods chosen again',
      overall: summary(rows),
      byVariant: Object.fromEntries(VARIANTS.map((v) => [v.key, summary(rows.filter((r) => r.variant === v.key))])),
      seconds: Math.round((Date.now() - t0) / 1000),
      errors,
      deleted,
      rows,
    };
    writeFileSync(FILE, JSON.stringify(output, null, 2), 'utf8');
    console.log(JSON.stringify({ overall: output.overall, byVariant: output.byVariant, errors: errors.length, deleted }));
    await (prisma as unknown as { $disconnect: () => Promise<void> }).$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
