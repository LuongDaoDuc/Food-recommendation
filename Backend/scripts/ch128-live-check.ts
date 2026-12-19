/**
 * Live check of chapter 128 (every health condition changes the plan, stages of
 * kidney disease, types of stones, no plan with dialysis) against a scratch PostgreSQL database and the real
 * ML service. Runs like ch124-live-check.ts: never loads .env, never
 * overwrites OUTPUT_NAME, deletes only its own demo account.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { limitedFoods } from '../src/meal-plans/condition-foods';
import { sideFoodByKey } from '../src/meal-plans/side-foods';
import { HEALTH_CONDITIONS, HealthCondition } from '../src/nutrition/health-conditions';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3124/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL.');
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
let bearer = '';

async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? null, ms: Math.round(performance.now() - t0), json };
}
async function must(status: number, method: string, path: string, body?: unknown) {
  let reply = await call(method, path, body);
  for (let i = 0; reply.status === 429 && i < 15; i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 5000); });
    reply = await call(method, path, body);
  }
  if (reply.status !== status) {
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.code ?? ''}`);
  }
  return reply;
}

const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};
const itemsOf = (plan: any): any[] => plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => ({ dayIndex: d.dayIndex, ...i })));
const onTarget = (day: any) => day.withinTolerance === true && day.nutrition?.withinTargets === true;
const onTargetDays = (plan: any) => plan.dayPlans.filter(onTarget).length;
const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const HEALTH = { gender: 'female', age: 30, heightCm: 162, weightKg: 58, activityLevel: 'light', goal: 'maintain' };

/** Only what a source says to limit; these conditions name no food that plans check. */
const NO_LIMITED_FOODS: HealthCondition[] = ['osteoporosis', 'lactose_intolerance'];

async function main() {
  const prisma = createPrismaClient();
  const account = await provisionAccount(prisma, (p) => argon2.hash(p), {
    email: EMAIL, password: PASSWORD, role: 'user',
  } as Parameters<typeof provisionAccount>[2]);
  const userId = (account as { id?: string; userId?: string }).id ?? (account as { userId?: string }).userId;
  const ingredients = async (id: number): Promise<string[]> => (await must(200, 'GET', `/recipes/${id}`)).json.ingredients;
  const profile = async (conditions: string[]) => (await must(200, 'PUT', '/me/health-profile', { ...HEALTH, conditions })).json;
  try {
    bearer = (await must(200, 'POST', '/auth/login', { email: EMAIL, password: PASSWORD })).json.accessToken;
    const plain = await profile([]);
    const usual = (await must(201, 'POST', '/meal-plans', { days: 3 })).json;
    const signature = (plan: any) => JSON.stringify(plan.dayPlans.map((d: any) => [
      d.items.map((i: any) => [i.recipeId, i.servings]), (d.sideFoods ?? []).map((x: any) => [x.key, x.portions]),
    ]));
    const usualIds = signature(usual);
    const photosOf = async (plan: any) => (await must(200, 'GET', `/meal-plans/${plan.id}/photos`)).json;
    const totals = (photos: any) => photos.micronutrients.map((d: any) => d.estimatedFromDishesWithEstimate);
    const usualTotals = totals(await photosOf(usual));
    const parent = (c: HealthCondition): HealthCondition[] => (c.startsWith('ckd_') ? ['chronic_kidney_disease', c]
      : c.endsWith('_stones') && c !== 'kidney_stones' ? ['kidney_stones', c] : [c]);
    for (const condition of HEALTH_CONDITIONS) {
      const chosen = parent(condition);
      const metrics = await profile(chosen);
      if (condition === 'ckd_dialysis') {
        const refused = await call('POST', '/meal-plans', { days: 3 });
        check('dialysis: no plan is made', refused.status === 422 && refused.code === 'dialysis_needs_dietitian', refused.code);
        continue;
      }
      // Without the plan before it, so that only the condition can make it differ.
      for (const { id } of (await must(200, 'GET', '/meal-plans?limit=100')).json.items) await must(204, 'DELETE', `/meal-plans/${id}`);
      const reply = await must(201, 'POST', '/meal-plans', { days: 3 });
      const plan = reply.json;
      const dishes = await Promise.all(itemsOf(plan).map(async (i) => ({ ...i, ingredients: await ingredients(i.recipeId) })));
      const sides: string[] = plan.dayPlans.flatMap((d: any) => (d.sideFoods ?? []).map((x: any) => x.name));
      const limited = dishes.filter((d) => limitedFoods(d.ingredients, chosen).length > 0);
      const targets = JSON.stringify(metrics.macroTargets) !== JSON.stringify(plain.macroTargets);
      const changed = signature(plan) !== usualIds;
      check(`${condition}: changes the plan`, targets || changed, { otherTargets: targets, otherDishes: changed, ms: reply.ms });
      check(`${condition}: days on target`, onTargetDays(plan) === 3, `${onTargetDays(plan)}/3`);
      if (!NO_LIMITED_FOODS.includes(condition)) {
        const shown = (await must(200, 'GET', `/meal-plans/${plan.id}/photos`)).json.limitedFoods;
        check(`${condition}: foods to limit avoided, or named under the dish`,
          new Set(shown.map((x: any) => x.recipeId)).size === new Set(limited.map((d) => d.recipeId)).size
            && sides.every((name) => limitedFoods([name], chosen).length === 0),
          { dishes: dishes.length, withLimitedFood: limited.length });
      }
      if (condition === 'ckd_stage_3_5') {
        const perKg = plan.dayPlans.map((d: any) => Math.round((d.nutrition.proteinG / HEALTH.weightKg) * 100) / 100);
        check('stage 3-5: protein at most 0.8 g/kg on every day', perKg.every((x: number) => x <= 0.81), perKg);
        const swapped = (await must(200, 'POST', `/meal-plans/${plan.id}/items/${plan.dayPlans[0].items[1].id}/replace`, {})).json;
        check('stage 3-5: a swapped dish keeps the day on target', onTarget(swapped.dayPlans[0]));
      }
      if (condition === 'ckd_limit_potassium') {
        const chosenSides = plan.dayPlans.flatMap((d: any) => d.sideFoods ?? [])
          .map((x: any) => x.portions * sideFoodByKey(x.key)!.micronutrients.potassium!);
        check('less potassium: side foods at most 200 mg as served', chosenSides.length > 0 && chosenSides.every((mg: number) => mg <= 200.5), chosenSides.map(Math.round));
      }
      if (condition === 'ckd_limit_phosphorus') {
        const found = [...dishes.flatMap((d) => d.ingredients), ...sides].filter((name) => /\b(?:milk|cheese|yogurt|butter|cream|almonds?|walnuts?|pecans?|cashews?|peanuts?)\b/i.test(name)
          && !/coconut|peanut oil|soy ?milk|almond extract|cream of tartar/i.test(name));
        check('less phosphorus: no dairy or nuts', found.length === 0, found);
      }
      if (condition === 'iron_deficiency' || condition === 'osteoporosis') {
        const photos = await photosOf(plan);
        const needs = photos.micronutrientNeeds;
        for (const key of condition === 'iron_deficiency' ? ['iron'] : ['calcium', 'vitaminD']) {
          console.log('     ', key, 'per day', totals(photos).map((d: any) => d[key]), 'without the condition', usualTotals.map((d: any) => d[key]));
        }
        check(`${condition}: the needs shown stay the DRI`,
          needs.find((n: any) => n.nutrient === 'iron').need === 18 && needs.find((n: any) => n.nutrient === 'calcium').need === 1000);
      }
    }
    const unknown = await call('PUT', '/me/health-profile', { ...HEALTH, conditions: ['struvite_stones'] });
    check('an unknown condition is refused', unknown.status === 400, unknown.status);
  } finally {
    if (userId) await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  }
  writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), passed: checks.filter((c) => c.ok).length, total: checks.length, checks }, null, 2));
}
main().catch((error) => { console.error(String(error)); process.exitCode = 1; });
