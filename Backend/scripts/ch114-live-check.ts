/**
 * Live check of chapter 114 on the real PostgreSQL database and ML service,
 * against a freshly built Backend on PORT=3100:
 *   1. /photos needs: every DRI upper limit with its scope (scopedUpperLimit,
 *      upperLimitScope) equals the health profile's micronutrientTargets;
 *      upperLimit (the one compared with amounts) only for scope 'total'.
 *   2. Side food swap (POST /meal-plans/:id/side-foods/replace), once for every
 *      side food of a 7-day account plan: the day's dishes, the other days and
 *      the day's other side food stay; the day stays within ±5 % (or no further
 *      off), misses no new target, and goes over no upper limit it was under
 *      (from /photos); the shortfall of the known part before/after is recorded.
 *   3. Repeated swaps of one side food: no food comes back while others pass.
 *   4. Stale key -> 409, filters (fish, milk excluded) respected, Guest swap.
 *   5. Export data: recipe details (GET /recipes/:id) of every dish of a plan,
 *      with steps and ingredient lines.
 * Only rows of the guest session and the demo account created by this run are
 * read, changed and deleted (by exact id).
 *
 *   OUTPUT_NAME=ch114_live_check.json npx ts-node scripts/ch114-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = [
  { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' },
  { gender: 'male', age: 40, heightCm: 178, weightKg: 92, activityLevel: 'moderate', goal: 'lose_weight' },
];
const TABLE: Array<{ key: string; kind: string; name: string; description: string }> = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'Report', 'report_assets', 'side_foods_ch113.json'), 'utf8').replace(/^﻿/, ''),
).table;
const FISH_MILK = /fish|salmon|tuna|trout|tilapia|mackerel|sardine|herring|rockfish|sturgeon|conch|milk|cheese|yogurt|whey|cream|kefir/i;
const FORBIDDEN_NO_FISH_MILK = new Set(TABLE.filter((f) => f.kind === 'fish' || f.kind === 'dairy'
  || FISH_MILK.test(f.description) || FISH_MILK.test(f.name)).map((f) => f.key));
const TOLERANCE = 0.05;
const REPEATS = 12;

type Auth = { bearer?: string; guest?: string };
type Reply = { status: number; code: string | null; ms: number; json: any };

// The swap routes share the per-account limit ML_RATE_LIMITS.swapDish (the first run hit 429):
// a 429 waits for the window and asks again; the waits are reported, never counted as refusals.
const rateLimitWaits: string[] = [];
async function call(method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  for (let attempt = 0; ; attempt += 1) {
    const reply = await callOnce(method, path, auth, body);
    if (reply.status !== 429 || attempt === 3) return reply;
    rateLimitWaits.push(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}`);
    await new Promise((resolve) => setTimeout(resolve, 61_000));
  }
}

async function callOnce(method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
  if (auth.guest) headers['X-Guest-Token'] = auth.guest;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  const json = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, ms, json };
}

async function must(status: number, method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  const reply = await call(method, path, auth, body);
  if (reply.status !== status) {
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.code ?? ''}`);
  }
  return reply;
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const offKeys = (day: any) => new Set<string>((day.nutrition?.offTargets ?? []).map((o: any) => `${o.nutrient}:${o.direction}`));

/** The day's known-part shortfall (mean of max(0, 1 - amount/need)) and nutrients over a total-intake UL. */
function dayMicros(photos: any, dayIndex: number) {
  const needs: any[] = photos.micronutrientNeeds ?? [];
  const amounts = photos.micronutrients.find((m: any) => m.dayIndex === dayIndex)?.estimatedFromDishesWithEstimate ?? {};
  const shortfall = needs.length
    ? needs.reduce((sum, n) => sum + Math.max(0, 1 - (amounts[n.nutrient] ?? 0) / n.need), 0) / needs.length
    : null;
  const over = needs.filter((n) => n.upperLimit !== null && (amounts[n.nutrient] ?? 0) > n.upperLimit).map((n) => n.nutrient);
  const reached = needs.filter((n) => (amounts[n.nutrient] ?? 0) >= n.need).length;
  return { shortfall, over, reached };
}

/** Swaps one side food and checks everything that must stay. */
async function swapOnce(planId: string, auth: Auth, before: any, dayIndex: number, key: string) {
  const photosBefore = (await must(200, 'GET', `/meal-plans/${planId}/photos`, auth)).json;
  const reply = await call('POST', `/meal-plans/${planId}/side-foods/replace`, auth, { dayIndex, key });
  if (reply.status !== 200) return { dayIndex, key, status: reply.status, code: reply.code, ms: reply.ms };
  const after = reply.json;
  const photosAfter = (await must(200, 'GET', `/meal-plans/${planId}/photos`, auth)).json;
  const dayBefore = before.dayPlans.find((d: any) => d.dayIndex === dayIndex);
  const dayAfter = after.dayPlans.find((d: any) => d.dayIndex === dayIndex);
  const index = dayBefore.sideFoods.findIndex((f: any) => f.key === key);
  const newFood = dayAfter.sideFoods[index];
  const otherKept = dayBefore.sideFoods.every((f: any, k: number) => k === index
    || (dayAfter.sideFoods[k]?.key === f.key && dayAfter.sideFoods[k]?.portions === f.portions));
  const otherDaysKept = before.dayPlans.every((d: any) => d.dayIndex === dayIndex
    || JSON.stringify(d.sideFoods) === JSON.stringify(after.dayPlans.find((a: any) => a.dayIndex === d.dayIndex).sideFoods));
  const dishesKept = JSON.stringify(dayBefore.items.map((i: any) => [i.id, i.recipeId, i.servings]))
    === JSON.stringify(dayAfter.items.map((i: any) => [i.id, i.recipeId, i.servings]));
  const devBefore = Math.abs(dayBefore.totalCalories - dayBefore.targetCalories) / dayBefore.targetCalories;
  const devAfter = Math.abs(dayAfter.totalCalories - dayAfter.targetCalories) / dayAfter.targetCalories;
  const wasOff = offKeys(dayBefore);
  const newOffTargets = [...offKeys(dayAfter)].filter((k) => !wasOff.has(k));
  const microBefore = dayMicros(photosBefore, dayIndex);
  const microAfter = dayMicros(photosAfter, dayIndex);
  return {
    dayIndex, status: 200, ms: reply.ms,
    from: `${key}x${dayBefore.sideFoods[index].portions}`, to: `${newFood.key}x${newFood.portions}`,
    changed: newFood.key !== key, otherKept, otherDaysKept, dishesKept,
    devBeforePct: Math.round(devBefore * 1000) / 10, devAfterPct: Math.round(devAfter * 1000) / 10,
    // calories are rounded by the API
    caloriesOk: devAfter <= Math.max(TOLERANCE, devBefore) + 0.002,
    newOffTargets,
    newOverUpperLimit: microAfter.over.filter((n) => !microBefore.over.includes(n)),
    shortfallBefore: microBefore.shortfall, shortfallAfter: microAfter.shortfall,
    reachedBefore: microBefore.reached, reachedAfter: microAfter.reached,
    plan: after,
  };
}

function summarizeSwaps(rows: any[]) {
  const ok = rows.filter((r) => r.status === 200);
  const short = ok.filter((r) => r.shortfallBefore !== null);
  return {
    attempted: rows.length,
    swapped: ok.length,
    refused: rows.filter((r) => r.status !== 200).map((r) => ({ dayIndex: r.dayIndex, key: r.key, status: r.status, code: r.code })),
    allChanged: ok.every((r) => r.changed),
    allOtherSideFoodKept: ok.every((r) => r.otherKept),
    allOtherDaysKept: ok.every((r) => r.otherDaysKept),
    allDishesKept: ok.every((r) => r.dishesKept),
    allCaloriesOk: ok.every((r) => r.caloriesOk),
    newOffTargets: ok.reduce((n, r) => n + r.newOffTargets.length, 0),
    newOverUpperLimit: ok.reduce((n, r) => n + r.newOverUpperLimit.length, 0),
    shortfallBeforeMean: short.length ? short.reduce((s, r) => s + r.shortfallBefore, 0) / short.length : null,
    shortfallAfterMean: short.length ? short.reduce((s, r) => s + r.shortfallAfter, 0) / short.length : null,
    shortfallWorse: short.filter((r) => r.shortfallAfter > r.shortfallBefore + 1e-9).length,
    shortfallSameOrBetter: short.filter((r) => r.shortfallAfter <= r.shortfallBefore + 1e-9).length,
    medianMs: median(ok.map((r) => r.ms)),
    maxMs: Math.max(0, ...ok.map((r) => r.ms)),
    rows: rows.map(({ plan: _plan, ...rest }) => rest),
  };
}

/** Swaps every side food of a plan once, each on the plan as it is after the previous swap. */
async function swapEverySideFood(planId: string, auth: Auth, plan: any) {
  const rows: any[] = [];
  let current = plan;
  const places = plan.dayPlans.flatMap((d: any) => d.sideFoods.map((_: any, k: number) => [d.dayIndex, k] as const));
  for (const [dayIndex, k] of places) {
    const key = current.dayPlans.find((d: any) => d.dayIndex === dayIndex).sideFoods[k].key;
    const row = await swapOnce(planId, auth, current, dayIndex, key);
    rows.push(row);
    if (row.status === 200) current = row.plan;
  }
  return { rows, plan: current };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  let guestId: string | null = null;
  let userId: string | null = null;

  async function section(name: string, run: () => Promise<unknown>) {
    try {
      out[name] = await run();
      console.log(`[done] ${name}`);
    } catch (error) {
      errors.push(`${name}: ${(error as Error).message}`);
      console.log(`[FAILED] ${name}: ${(error as Error).message}`);
    }
  }

  try {
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const login = await must(200, 'POST', '/auth/login', {}, { email: EMAIL, password: PASSWORD });
    const auth: Auth = { bearer: login.json.accessToken };
    const plans: any[] = [];

    for (const [k, health] of HEALTH.entries()) {
      await section(`needs${k + 1}`, async () => {
        await must(200, 'PUT', '/me/health-profile', auth, health);
        const profile = (await must(200, 'GET', '/me/health-profile', auth)).json;
        const created = await must(201, 'POST', '/meal-plans', auth, { days: 7 });
        plans.push(created.json);
        const photos = (await must(200, 'GET', `/meal-plans/${created.json.id}/photos`, auth)).json;
        const targets = new Map((profile.micronutrientTargets?.targets ?? []).map((t: any) => [t.nutrient, t]));
        const rows = (photos.micronutrientNeeds ?? []).map((n: any) => {
          const t = targets.get(n.nutrient) as any;
          return {
            nutrient: n.nutrient, need: n.need, upperLimit: n.upperLimit, scopedUpperLimit: n.scopedUpperLimit,
            upperLimitScope: n.upperLimitScope, profileUpperLimit: t?.upperLimit ?? null, profileScope: t?.upperLimitScope ?? null,
            ok: !!t && t.amount === n.need && n.scopedUpperLimit === t.upperLimit
              && n.upperLimitScope === (t.upperLimit === null ? null : t.upperLimitScope)
              && n.upperLimit === (t.upperLimitScope === 'total' ? t.upperLimit : null),
          };
        });
        return { count: rows.length, allOk: rows.length === 12 && rows.every((r: any) => r.ok), rows };
      });
    }

    await section('swapEverySideFood', async () => {
      const results = [];
      for (const plan of plans) {
        const { rows } = await swapEverySideFood(plan.id, auth, plan);
        results.push(summarizeSwaps(rows));
      }
      const all = results.flatMap((r) => r.rows);
      return { total: summarizeSwaps(all.map((r) => ({ ...r }))), perPlan: results };
    });

    await section('repeatedSwaps', async () => {
      const plan = (await must(200, 'GET', `/meal-plans/${plans[0].id}`, auth)).json;
      const day = plan.dayPlans[0];
      let key = day.sideFoods[0].key;
      const sequence: string[] = [key];
      const statuses: Array<number | string> = [];
      for (let i = 0; i < REPEATS; i += 1) {
        const reply = await call('POST', `/meal-plans/${plan.id}/side-foods/replace`, auth, { dayIndex: 0, key });
        statuses.push(reply.status === 200 ? 200 : `${reply.status} ${reply.code}`);
        if (reply.status !== 200) break;
        key = reply.json.dayPlans[0].sideFoods[0].key;
        sequence.push(key);
      }
      const firstRepeat = sequence.findIndex((k, i) => sequence.indexOf(k) !== i);
      return { swaps: statuses.length, statuses, sequence, distinct: new Set(sequence).size, firstRepeatAt: firstRepeat };
    });

    await section('staleKey', async () => {
      const plan = (await must(200, 'GET', `/meal-plans/${plans[1].id}`, auth)).json;
      const key = plan.dayPlans[1].sideFoods[0].key;
      await must(200, 'POST', `/meal-plans/${plan.id}/side-foods/replace`, auth, { dayIndex: 1, key });
      const stale = await call('POST', `/meal-plans/${plan.id}/side-foods/replace`, auth, { dayIndex: 1, key });
      const bad = await call('POST', `/meal-plans/${plan.id}/side-foods/replace`, auth, { dayIndex: 9, key: 'Not a key' });
      return { staleStatus: stale.status, staleCode: stale.code, badInputStatus: bad.status };
    });

    await section('filters', async () => {
      await must(200, 'PUT', '/me/profile', auth, { excludedIngredients: ['fish', 'milk'] });
      const created = (await must(201, 'POST', '/meal-plans', auth, { days: 7 })).json;
      const { rows, plan } = await swapEverySideFood(created.id, auth, created);
      const keys = plan.dayPlans.flatMap((d: any) => d.sideFoods.map((f: any) => f.key));
      const s = summarizeSwaps(rows);
      await must(200, 'PUT', '/me/profile', auth, { excludedIngredients: [] });
      return {
        forbiddenCount: FORBIDDEN_NO_FISH_MILK.size, swapped: s.swapped, attempted: s.attempted, refused: s.refused,
        forbiddenAfterSwaps: keys.filter((k: string) => FORBIDDEN_NO_FISH_MILK.has(k)),
        swappedTo: rows.filter((r) => r.status === 200).map((r) => r.to),
        forbiddenSwappedTo: rows.filter((r) => r.status === 200 && FORBIDDEN_NO_FISH_MILK.has(r.to.split('x')[0])).length,
      };
    });

    await section('guest', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      const plan = (await must(201, 'POST', '/meal-plans', { guest }, { days: 3, health: HEALTH[0] })).json;
      const { rows } = await swapEverySideFood(plan.id, { guest }, plan);
      const s = summarizeSwaps(rows);
      const foreign = await call('POST', `/meal-plans/${plans[0].id}/side-foods/replace`, { guest },
        { dayIndex: 0, key: plans[0].dayPlans[0].sideFoods[0].key });
      return {
        attempted: s.attempted, swapped: s.swapped, allCaloriesOk: s.allCaloriesOk, newOffTargets: s.newOffTargets,
        accountPlanFromGuestStatus: foreign.status,
      };
    });

    await section('exportDetails', async () => {
      const plan = (await must(200, 'GET', `/meal-plans/${plans[0].id}`, auth)).json;
      const ids = [...new Set<number>(plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId)))];
      const rows = [];
      for (const id of ids) {
        const r = await call('GET', `/recipes/${id}`, auth);
        rows.push({
          id, status: r.status, ms: r.ms, steps: r.json?.steps?.length ?? null,
          ingredientLines: r.json?.ingredientLines ? r.json.ingredientLines.length : null,
          servings: r.json?.servings ?? null,
        });
      }
      return {
        dishes: ids.length,
        loaded: rows.filter((r) => r.status === 200).length,
        withSteps: rows.filter((r) => (r.steps ?? 0) > 0).length,
        withIngredientLines: rows.filter((r) => r.ingredientLines !== null).length,
        withServings: rows.filter((r) => r.servings).length,
        medianMs: median(rows.map((r) => r.ms)), maxMs: Math.max(...rows.map((r) => r.ms)),
        rows,
      };
    });
  } finally {
    const deleted = { guestSessions: 0, users: 0 };
    if (guestId) deleted.guestSessions = (await prisma.guestSession.deleteMany({ where: { id: guestId } })).count;
    if (userId) {
      const id: string = userId;
      const [, users] = await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: id }, { actorUserId: id }] } }),
        prisma.user.deleteMany({ where: { id, emailNormalized: EMAIL } }),
      ]);
      deleted.users = users.count;
    }
    console.log('Deleted:', deleted);
    await prisma.$disconnect();
    writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), errors, rateLimitWaits: { count: rateLimitWaits.length, requests: rateLimitWaits }, ...out, deleted }, null, 2), 'utf8');
    console.log('Saved', OUTPUT_NAME);
  }
  if (errors.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
