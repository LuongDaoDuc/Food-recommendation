/**
 * Live check of chapter 121 ("Choose own dish") on the real PostgreSQL
 * database and ML service, against a freshly built Backend: an account plan
 * (7 days) and a guest plan (3 days); for some meals, GET .../choices, then
 * POST .../replace with the last dish of the list (chosenRecipeId), and:
 *   - every listed dish is new to the plan, the list has at most 10 dishes;
 *   - the swapped meal has the picked dish and the servings the list gave;
 *   - a day that met every target before still meets them (withinTolerance and
 *     nutrition.withinTargets), a day that did not is no further off
 *     (offTargets count not higher);
 *   - a dish already in the plan is refused (409 dish_choice_unavailable).
 * Only rows of the guest session and the demo account created by this run are
 * read, changed and deleted (by exact id).
 *
 *   SMOKE_BASE_URL=http://127.0.0.1:3121/api/v1 OUTPUT_NAME=ch121_live_check.json npx ts-node scripts/ch121-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3121/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);
/** Meals tried per plan (the swap rate limit is 20 a minute: one GET and one POST each). */
const MEALS_TRIED = Number(process.env.MEALS_TRIED ?? 6);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };

type Auth = { bearer?: string; guest?: string };
type Reply = { status: number; code: string | null; ms: number; json: any };

async function call(method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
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


const dayOf = (plan: any, itemId: string) => plan.dayPlans.find((d: any) => d.items.some((i: any) => i.id === itemId));
const offCount = (day: any) => day.nutrition?.offTargets?.length ?? null;
const onTarget = (day: any) => day.withinTolerance === true && day.nutrition?.withinTargets === true;

/** Picks from the list for some meals of one plan, one meal per day first. */
async function choose(planJson: any, auth: Auth) {
  let plan = planJson;
  const url = `/meal-plans/${plan.id}`;
  const items = plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => ({ dayIndex: d.dayIndex, ...i })));
  const order = [...items].sort((a: any, b: any) => a.position - b.position || a.dayIndex - b.dayIndex).slice(0, MEALS_TRIED);
  const meals = [];
  let refusedChecked = false;
  for (const target of order) {
    const item = dayOf(plan, target.id).items.find((i: any) => i.id === target.id);
    const before = dayOf(plan, item.id);
    const inPlan = new Set(plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId)));
    const list = await must(200, 'GET', `${url}/items/${item.id}/choices?recipeId=${item.recipeId}`, auth);
    const choices = list.json.choices;
    const row: Record<string, unknown> = {
      dayIndex: before.dayIndex, slot: item.slot, listMs: list.ms, listed: choices.length,
      dayOnTargetBefore: list.json.dayOnTarget, shownOnTargetBefore: onTarget(before),
      listedAlreadyInPlan: choices.filter((c: any) => inPlan.has(c.recipeId)).length,
      servingsNot1: choices.filter((c: any) => c.servings !== 1).length,
    };
    if (!refusedChecked) {
      const refused = await call('POST', `${url}/items/${item.id}/replace`, auth,
        { recipeId: item.recipeId, chosenRecipeId: [...inPlan].find((id) => id !== item.recipeId) });
      row.refusedInPlan = { status: refused.status, code: refused.code };
      refusedChecked = true;
    }
    if (choices.length > 0) {
      const pick = choices[choices.length - 1];
      const swapped = await must(200, 'POST', `${url}/items/${item.id}/replace`, auth,
        { recipeId: item.recipeId, chosenRecipeId: pick.recipeId });
      plan = swapped.json;
      const after = dayOf(plan, item.id);
      const now = after.items.find((i: any) => i.id === item.id);
      Object.assign(row, {
        swapMs: swapped.ms,
        pickedRank: choices.length,
        hasPickedDish: now.recipeId === pick.recipeId,
        servingsAsListed: now.servings === pick.servings,
        kcalBefore: before.totalCalories, kcalAfter: after.totalCalories,
        deviationPctAfter: after.deviationPct,
        onTargetAfter: onTarget(after),
        offTargetsBefore: offCount(before), offTargetsAfter: offCount(after),
        keptOnTarget: list.json.dayOnTarget ? onTarget(after) : null,
        noFurtherOff: list.json.dayOnTarget ? null : (offCount(after) ?? 99) <= (offCount(before) ?? 99),
      });
    }
    meals.push(row);
  }
  return {
    meals,
    listedMedian: [...meals.map((m) => m.listed as number)].sort((a, b) => a - b)[Math.floor(meals.length / 2)],
    swapped: meals.filter((m) => m.hasPickedDish === true).length,
    keptOnTarget: meals.filter((m) => m.keptOnTarget === true).length,
    fromOnTarget: meals.filter((m) => m.dayOnTargetBefore === true && m.hasPickedDish !== undefined).length,
    lostTarget: meals.filter((m) => m.keptOnTarget === false || m.noFurtherOff === false).length,
    listedAlreadyInPlan: meals.reduce((t, m) => t + (m.listedAlreadyInPlan as number), 0),
  };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = { base: BASE, mealsTried: MEALS_TRIED };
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
    await must(200, 'PUT', '/me/health-profile', auth, HEALTH);
    await section('accountPlan', async () => choose((await must(201, 'POST', '/meal-plans', auth, { days: 7 })).json, auth));
    await section('guestPlan', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      return choose((await must(201, 'POST', '/meal-plans', { guest }, { days: 3, health: HEALTH })).json, { guest });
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
    writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), errors, ...out, deleted }, null, 2), 'utf8');
    console.log('Saved', OUTPUT_NAME);
  }
  if (errors.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
