/**
 * Live check of chapter 108 on the real PostgreSQL database and ML service,
 * against a freshly built Backend on PORT=3100: suggested servings
 * (meal_plan_items.suggested_servings), swaps that do not bring a dish back
 * (meal_plan_items.replaced_recipe_ids) and per-dish nutrition for the export.
 * Only rows of the guest session and the demo account created by this run are
 * read, changed and deleted (by exact id).
 *
 *   OUTPUT_NAME=ch108_live_check.json npx ts-node scripts/ch108-live-check.ts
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

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };
/** Swaps of one meal in a row (the swap rate limit is 20 a minute). */
const SWAPS = 6;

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
  return { status: res.status, code: json?.error?.code ?? null, ms, json };
}

async function must(status: number, method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  const reply = await call(method, path, auth, body);
  if (reply.status !== status) {
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.code ?? ''}`);
  }
  return reply;
}

const itemsOf = (plan: any): any[] => plan.dayPlans.flatMap((d: any) => d.items);
const changedIn = (day: any) => day.items.filter((i: any) => i.suggestedServings !== i.servings);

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

  /** Swaps one meal SWAPS times; every dish it had must stay away, the stored history must say so. */
  async function swapChain(auth: Auth, plan: any) {
    const url = `/meal-plans/${plan.id}`;
    const item = itemsOf(plan)[1];
    const seen: number[] = [item.recipeId];
    const replies: { status: number; code: string | null; ms: number }[] = [];
    for (let i = 0; i < SWAPS; i += 1) {
      const reply = await call('POST', `${url}/items/${item.id}/replace`, auth, { recipeId: seen[seen.length - 1] });
      replies.push({ status: reply.status, code: reply.code, ms: reply.ms });
      if (reply.status !== 200) break;
      const now = itemsOf(reply.json).find((x) => x.id === item.id);
      seen.push(now.recipeId);
    }
    const row = await prisma.mealPlanItem.findUnique({ where: { id: item.id }, select: { replacedRecipeIds: true } });
    return {
      swaps: replies,
      dishes: seen,
      distinctDishes: new Set(seen).size,
      cameBack: seen.length - new Set(seen).size,
      storedHistory: row?.replacedRecipeIds ?? null,
      historyMatches: JSON.stringify(row?.replacedRecipeIds) === JSON.stringify(seen.slice(0, -1)),
    };
  }

  try {
    await section('schema', async () => {
      const columns = await prisma.$queryRaw<Array<Record<string, string>>>`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'meal_plan_items'
          AND column_name IN ('suggested_servings', 'replaced_recipe_ids')
        ORDER BY column_name`;
      const checks = await prisma.$queryRaw<Array<Record<string, string>>>`
        SELECT conname FROM pg_constraint WHERE conname = 'meal_plan_items_suggested_servings_check'`;
      // The migrations table lives in the schema Prisma was configured with; find it.
      const [table] = await prisma.$queryRaw<Array<{ schema: string }>>`
        SELECT table_schema AS schema FROM information_schema.tables WHERE table_name = '_prisma_migrations' LIMIT 1`;
      const migrations = table
        ? await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT migration_name, finished_at IS NOT NULL AS finished FROM "${table.schema.replace(/"/g, '')}"."_prisma_migrations"
           WHERE migration_name LIKE '20261215%' ORDER BY migration_name`)
        : 'migrations table not found';
      return { columns, checks: checks.map((c) => c.conname), migrations };
    });

    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const login = await must(200, 'POST', '/auth/login', {}, { email: EMAIL, password: PASSWORD });
    const auth: Auth = { bearer: login.json.accessToken };
    await must(200, 'PUT', '/me/health-profile', auth, HEALTH);
    const created = await must(201, 'POST', '/meal-plans', auth, { days: 3 });
    const plan = created.json;
    const url = `/meal-plans/${plan.id}`;

    await section('suggestedServings', async () => {
      const rows = await prisma.mealPlanItem.findMany({
        where: { mealPlanId: plan.id }, select: { id: true, servings: true, suggestedServings: true },
      });
      const atCreate = {
        items: rows.length,
        storedEqualServings: rows.filter((r) => r.suggestedServings === r.servings).length,
        apiEqualServings: itemsOf(plan).filter((i) => i.suggestedServings === i.servings).length,
      };
      const first = plan.dayPlans[0].items[0];
      const target = first.servings === 2 ? 1 : 2;
      const changed = await must(200, 'PATCH', `${url}/items/${first.id}`, auth,
        { servings: target, recipeId: first.recipeId, adjustOthers: true });
      const day0 = changed.json.dayPlans[0];
      const afterChange = {
        changedDishesDay1: changedIn(day0).map((i: any) => ({ slot: i.slot, suggested: i.suggestedServings, now: i.servings })),
        otherDaysChanged: changed.json.dayPlans.slice(1).reduce((n: number, d: any) => n + changedIn(d).length, 0),
        storedSuggestionKept: (await prisma.mealPlanItem.findUnique({ where: { id: first.id } }))?.suggestedServings
          === first.servings,
      };
      // Every dish back to its suggestion, one by one, without adjusting the others.
      for (const item of changedIn(day0)) {
        await must(200, 'PATCH', `${url}/items/${item.id}`, auth, { servings: item.suggestedServings, recipeId: item.recipeId });
      }
      const back = (await must(200, 'GET', url, auth)).json;
      // A row stored before ch.108 (null) reads as its current servings.
      await prisma.mealPlanItem.update({ where: { id: first.id }, data: { suggestedServings: null, servings: 1.75 } });
      const legacy = itemsOf((await must(200, 'GET', url, auth)).json).find((i) => i.id === first.id);
      return {
        atCreate,
        afterChange,
        afterRestore: { changedDishes: back.dayPlans.reduce((n: number, d: any) => n + changedIn(d).length, 0) },
        legacyNull: { servings: legacy.servings, suggestedServings: legacy.suggestedServings },
      };
    });

    await section('swapNoReturn_user', () => swapChain(auth, plan));

    await section('itemNutrition', async () => {
      const current = (await must(200, 'GET', url, auth)).json;
      const keys = ['proteinG', 'fatG', 'saturatedFatG', 'carbohydrateG', 'sodiumMg'];
      let worst: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
      let checkedDays = 0;
      for (const day of current.dayPlans) {
        if (!day.nutrition || day.items.some((i: any) => !i.nutrition)) continue;
        checkedDays += 1;
        for (const key of keys) {
          const sum = day.items.reduce((s: number, i: any) => s + i.nutrition[key], 0);
          worst[key] = Math.max(worst[key], Math.round(Math.abs(sum - day.nutrition[key]) * 100) / 100);
        }
      }
      worst = Object.fromEntries(Object.entries(worst));
      return {
        items: itemsOf(current).length,
        itemsWithNutrition: itemsOf(current).filter((i) => i.nutrition).length,
        daysChecked: checkedDays,
        days: current.dayPlans.length,
        maxDayDifference: worst,
      };
    });

    await section('swapNoReturn_guest', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      const guestPlan = (await must(201, 'POST', '/meal-plans', { guest }, { days: 1, health: HEALTH })).json;
      return swapChain({ guest }, guestPlan);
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
  console.error((error as Error).message);
  process.exitCode = 1;
});
