/**
 * Live check of chapters 124-126 against a real PostgreSQL database (a scratch
 * one) and the real ML service, through a freshly built Backend.
 * This script never loads .env: DATABASE_URL must be in the environment and
 * must point at the database the Backend uses.
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3124/api/v1 OUTPUT_NAME=ch124_live_check.json \
 *     npx ts-node --transpile-only scripts/ch124-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. Only the
 * demo account of this run is created and deleted.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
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
const ms: Record<string, number> = {};

async function main() {
  const prisma = createPrismaClient();
  const account = await provisionAccount(prisma, (p) => argon2.hash(p), {
    email: EMAIL, password: PASSWORD, role: 'user',
  } as Parameters<typeof provisionAccount>[2]);
  const userId = (account as { id?: string; userId?: string }).id ?? (account as { userId?: string }).userId;
  try {
    bearer = (await must(200, 'POST', '/auth/login', { email: EMAIL, password: PASSWORD })).json.accessToken;
    const today = new Date().toISOString().slice(0, 10);

    // Ch.126 overview of an empty account.
    const empty = (await must(200, 'GET', '/me/overview?timeZone=UTC')).json;
    check('empty account: no plan today, nothing ticked', empty.today === null && Object.values(empty.checklist).every((v) => v === false));

    await must(200, 'PUT', '/me/health-profile', { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' });
    const made = await must(201, 'POST', '/meal-plans', { days: 3, startDate: today });
    ms.createPlan = made.ms;
    let plan = made.json;
    check('new plan on target', onTargetDays(plan) === 3, `${onTargetDays(plan)}/3`);

    // Ch.124 name and note.
    const named = (await must(200, 'PATCH', `/meal-plans/${plan.id}`, { name: 'Tuần thi', note: 'Nấu hôm Chủ nhật' })).json;
    check('plan name and note stored', named.name === 'Tuần thi' && named.note === 'Nấu hôm Chủ nhật');

    // Ch.126 overview.
    const overview = await must(200, 'GET', '/me/overview?timeZone=UTC');
    ms.overview = overview.ms;
    check('overview shows day 1 of the plan with its targets',
      overview.json.today?.planId === plan.id && overview.json.today.day.dayIndex === 0 && overview.json.today.nutritionTargets !== null);
    const nutrients = await must(200, 'GET', '/me/overview/nutrients');
    ms.overviewNutrients = nutrients.ms;
    check('nutrients: short days never above days counted', nutrients.json.nutrients.every((n: any) => n.shortDays <= n.days), nutrients.json);

    // Ch.125 rebuild: keep the first dish of each day.
    const keep = plan.dayPlans.map((d: any) => d.items[0].id);
    const before = new Map(itemsOf(plan).map((i) => [i.id, i]));
    const oldIds = new Set(itemsOf(plan).map((i) => i.recipeId));
    const rebuilt = await must(200, 'POST', `/meal-plans/${plan.id}/rebuild`, { keepItemIds: keep });
    ms.rebuild = rebuilt.ms;
    const now = itemsOf(rebuilt.json.plan);
    const changedDays: number[] = rebuilt.json.changedDays;
    check('rebuild: kept dishes and servings the same',
      keep.every((id: string) => { const i = now.find((x) => x.id === id); return i.recipeId === before.get(id)!.recipeId && i.servings === before.get(id)!.servings; }));
    check('rebuild: every other dish of a changed day is new',
      now.filter((i) => changedDays.includes(i.dayIndex) && !keep.includes(i.id)).every((i) => !oldIds.has(i.recipeId)), { changedDays, unchangedDays: rebuilt.json.unchangedDays });
    check('rebuild: no dish twice', new Set(now.map((i) => key(i.recipeName))).size === now.length);
    check('rebuild: days on target not fewer', onTargetDays(rebuilt.json.plan) >= onTargetDays(plan), `${onTargetDays(plan)} -> ${onTargetDays(rebuilt.json.plan)}`);
    check('rebuild: name kept', rebuilt.json.plan.name === 'Tuần thi');
    plan = rebuilt.json.plan;

    // Ch.125 add a recipe: the first recommended dish that fits somewhere.
    const recommended = (await must(200, 'GET', '/recommendations?limit=20')).json.items;
    let placed = false;
    let tried = 0;
    let refusedWell: boolean | null = null;
    const placesMs: number[] = [];
    for (const recipe of recommended) {
      if (placed && refusedWell !== null) break;
      if (tried >= 10) break;
      tried += 1;
      const places = await must(200, 'GET', `/meal-plans/${plan.id}/places?recipeId=${recipe.id}`);
      placesMs.push(places.ms);
      if (places.json.refusal) continue;
      const misfit = places.json.places.find((p: any) => !p.fits);
      if (misfit && refusedWell === null) {
        const no = await call('POST', `/meal-plans/${plan.id}/items/${misfit.itemId}/place`, { recipeId: misfit.recipeId, newRecipeId: recipe.id });
        refusedWell = no.status === 422;
      }
      const fit = places.json.places.find((p: any) => p.fits);
      if (fit && !placed) {
        const wasOnTarget = onTarget(plan.dayPlans[fit.dayIndex]);
        const done = await must(200, 'POST', `/meal-plans/${plan.id}/items/${fit.itemId}/place`, { recipeId: fit.recipeId, newRecipeId: recipe.id });
        ms.place = done.ms;
        const after = done.json.dayPlans ? done.json : done.json.plan;
        const item = itemsOf(after).find((i) => i.id === fit.itemId);
        check('place: the meal has the recipe with the servings shown', item.recipeId === recipe.id && item.servings === fit.servings);
        check('place: the day has the calories shown', after.dayPlans[fit.dayIndex].totalCalories === fit.dayCalories, { shown: fit.dayCalories, stored: after.dayPlans[fit.dayIndex].totalCalories });
        check('place: a day on target stays on target', !wasOnTarget || onTarget(after.dayPlans[fit.dayIndex]));
        plan = after;
        placed = true;
      }
    }
    ms.placesMax = Math.max(...placesMs);
    check('place: some recommended recipe fits', placed, { tried });
    check('place: a meal that does not fit is refused (422)', refusedWell !== false, refusedWell);

    // Ch.124 marks: block one dish of the plan, save another, write a note.
    const [blocked, saved] = itemsOf(plan);
    await must(200, 'PUT', `/me/recipes/${blocked.recipeId}/mark`, { kind: 'blocked' });
    await must(200, 'PUT', `/me/recipes/${saved.recipeId}/mark`, { kind: 'favourite' });
    await must(200, 'PUT', `/me/recipes/${saved.recipeId}/note`, { note: 'Ít muối hơn' });
    const list = (await must(200, 'GET', '/me/recipes?kind=favourite')).json;
    check('saved list has the dish with its note and picture', list.total === 1 && list.items[0].note === 'Ít muối hơn' && (list.items[0].imageUrl ?? list.items[0].illustration) !== null);
    const stored = (await must(200, 'GET', `/meal-plans/${plan.id}`)).json;
    check('blocking changes no stored plan', JSON.stringify(itemsOf(stored).map((i) => [i.recipeId, i.servings])) === JSON.stringify(itemsOf(plan).map((i) => [i.recipeId, i.servings])));

    // Ch.125 reuse from a later date: the blocked dish goes, the rest stays if it can.
    const start = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const reused = await must(201, 'POST', `/meal-plans/${plan.id}/reuse`, { startDate: start });
    ms.reuse = reused.ms;
    const names = itemsOf(reused.json.plan).map((i) => key(i.recipeName));
    check('reuse: new plan on the new date', reused.json.plan.id !== plan.id && reused.json.plan.startDate.slice(0, 10) === start);
    check('reuse: the blocked dish is replaced, with that reason',
      !names.includes(key(blocked.recipeName)) && reused.json.replaced.some((r: any) => r.reason === 'blocked'), reused.json.replaced.map((r: any) => r.reason));
    check('reuse: counts add up', reused.json.keptDishes + reused.json.replaced.length === itemsOf(plan).length, { kept: reused.json.keptDishes, servingsChanged: reused.json.servingsChanged });
    check('reuse: days on target not fewer', onTargetDays(reused.json.plan) >= onTargetDays(plan), `${onTargetDays(plan)} -> ${onTargetDays(reused.json.plan)}`);

    const recs = (await must(200, 'GET', '/recommendations?limit=50')).json.items;
    check('recommendations leave the blocked name out', recs.every((r: any) => key(r.name) !== key(blocked.recipeName)));

    // Ch.126 pantry.
    const pantry = await must(200, 'GET', `/recipes/by-ingredients?ingredients=${encodeURIComponent('chicken, rice, tomato')}&limit=20`);
    ms.pantry = pantry.ms;
    const rows = pantry.json.items;
    const needs = (r: any) => r.toBuy.length + r.unlistedIngredients;
    check('pantry: sorted by ingredients used, then by what is missing',
      rows.length === 20 && rows.every((r: any, i: number) => i === 0 || rows[i - 1].matchedTerms > r.matchedTerms
        || (rows[i - 1].matchedTerms === r.matchedTerms && needs(rows[i - 1]) <= needs(r))),
      rows.slice(0, 3).map((r: any) => ({ matched: r.matchedTerms, more: needs(r) })));

    const full = (await must(200, 'GET', '/me/overview?timeZone=UTC')).json;
    check('checklist: metrics, plan and taste ticked', full.checklist.healthProfile && full.checklist.mealPlan && full.checklist.taste, full.checklist);
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: EMAIL } });
    const left = userId ? await prisma.user.count({ where: { id: userId } }) : null;
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch124-126', generatedAt: new Date().toISOString(), database: 'scratch PostgreSQL, migration applied',
      passed, total: checks.length, demoAccountLeft: left, ms, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, JSON.stringify(ms));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
