/**
 * Live check of chapter 127 (gout, fatty liver, type of kidney stone, two
 * conditions that disagree) against a scratch PostgreSQL database and the real
 * ML service. Runs like ch124-live-check.ts: never loads .env, never
 * overwrites OUTPUT_NAME, deletes only its own demo account.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { hasRedOrOrganMeat, limitedFoods } from '../src/meal-plans/condition-foods';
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
  const reply = await call(method, path, body);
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
const OXALATE = /spinach|rhubarb|sorrel|swiss chard|\bnuts?\b|peanut|almond|walnut|cashew|pecan|hazelnut|pistachio|macadamia|wheat bran/i;

async function main() {
  const prisma = createPrismaClient();
  const account = await provisionAccount(prisma, (p) => argon2.hash(p), {
    email: EMAIL, password: PASSWORD, role: 'user',
  } as Parameters<typeof provisionAccount>[2]);
  const userId = (account as { id?: string; userId?: string }).id ?? (account as { userId?: string }).userId;
  const ingredients = async (id: number): Promise<string[]> => (await must(200, 'GET', `/recipes/${id}`)).json.ingredients;
  const planFor = async (conditions: string[]) => {
    await must(200, 'PUT', '/me/health-profile', { ...HEALTH, conditions });
    const plan = (await must(201, 'POST', '/meal-plans', { days: 3 })).json;
    const dishes = await Promise.all(itemsOf(plan).map(async (i) => ({ ...i, ingredients: await ingredients(i.recipeId) })));
    const sides: string[] = plan.dayPlans.flatMap((d: any) => (d.sideFoods ?? []).map((s: any) => s.name));
    const shown = (await must(200, 'GET', `/meal-plans/${plan.id}/photos`)).json.limitedFoods;
    return { plan, dishes, sides, shown };
  };
  try {
    bearer = (await must(200, 'POST', '/auth/login', { email: EMAIL, password: PASSWORD })).json.accessToken;
    const none = await planFor([]);
    check('no condition: no list of foods to limit', none.shown === null);
    for (const condition of ['gout', 'fatty_liver'] as const) {
      const { plan, dishes, sides, shown } = await planFor([condition]);
      const limited = dishes.filter((d) => limitedFoods(d.ingredients, [condition]).length > 0);
      check(`${condition}: days on target`, onTargetDays(plan) === 3, `${onTargetDays(plan)}/3`);
      check(`${condition}: no side food to limit`, sides.every((s) => limitedFoods([s], [condition]).length === 0), sides);
      check(`${condition}: every dish with a food to limit is named`,
        new Set(shown.map((x: any) => x.recipeId)).size === new Set(limited.map((d) => d.recipeId)).size,
        { dishes: dishes.length, withLimitedFood: limited.length, shown });
      const swapped = (await must(200, 'POST', `/meal-plans/${plan.id}/items/${plan.dayPlans[0].items[1].id}/replace`, {})).json;
      const now = swapped.dayPlans[0].items[1];
      check(`${condition}: a swapped dish keeps the day on target`, onTarget(swapped.dayPlans[0]),
        { limited: limitedFoods(await ingredients(now.recipeId), [condition]) });
    }
    const stones = await planFor(['kidney_stones', 'calcium_oxalate_stones']);
    check('type of stone is stored (new migration)', stones.plan.healthConditions.includes('calcium_oxalate_stones'));
    check('oxalate stones: no dish with a food NIDDK names',
      stones.dishes.every((d) => d.ingredients.every((i: string) => !OXALATE.test(i.replace(/nutmeg|coconut|butternut|doughnut|water chestnut/gi, '')))),
      stones.dishes.flatMap((d) => d.ingredients.filter((i: string) => OXALATE.test(i))));
    check('oxalate stones: no such side food', stones.sides.every((s) => !OXALATE.test(s) && !/chard/i.test(s)), stones.sides);
    check('oxalate stones: days on target', onTargetDays(stones.plan) === 3, `${onTargetDays(stones.plan)}/3`);
    const side = stones.plan.dayPlans[0].sideFoods[0];
    const sideSwap = (await must(200, 'POST', `/meal-plans/${stones.plan.id}/side-foods/replace`, { dayIndex: 0, key: side.key })).json;
    check('oxalate stones: a swapped side food too', sideSwap.dayPlans[0].sideFoods.every((s: any) => !OXALATE.test(s.name)), sideSwap.dayPlans[0].sideFoods.map((s: any) => s.name));
    for (const pair of [['iron_deficiency'], ['iron_deficiency', 'chronic_kidney_disease'], ['iron_deficiency', 'gout']]) {
      const { plan, dishes, shown } = await planFor(pair);
      const meat = new Set(dishes.filter((d) => hasRedOrOrganMeat(d.ingredients)).map((d) => d.recipeId));
      if (pair.length > 1) check(`${pair.join(' + ')}: every dish with red or organ meat is named`, [...meat].every((id) => shown.some((x: any) => x.recipeId === id)), meat.size);
      check(`${pair.join(' + ')}: days on target`, onTargetDays(plan) === 3,
        { onTarget: onTargetDays(plan), dishes: dishes.length, withRedOrOrganMeat: dishes.filter((d) => hasRedOrOrganMeat(d.ingredients)).length });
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
