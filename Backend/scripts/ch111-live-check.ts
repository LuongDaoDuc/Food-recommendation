/**
 * Live check of chapter 111 (side foods) on the real PostgreSQL database and
 * ML service, against a freshly built Backend on PORT=3100: the new column
 * meal_plans.side_foods, side foods of an account plan and of a guest plan
 * (totals, the two-day limit, alternatives, filters), a swap that chooses the
 * swapped day's side foods again, a servings change that keeps them, and the
 * vitamins and minerals of /photos. Only rows of the guest session and the
 * demo account created by this run are read, changed and deleted (by exact id).
 *
 *   OUTPUT_NAME=ch111_live_check.json npx ts-node scripts/ch111-live-check.ts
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
const FORBIDDEN_NO_NUTS_MILK = ['salmon', 'sardines', 'almonds', 'walnuts', 'peanuts', 'cashews', 'hazelnuts',
  'milk_2', 'milk_skim', 'soymilk', 'yogurt_lowfat', 'greek_yogurt', 'mozzarella', 'cottage_cheese'];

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

/** Totals, limits and alternatives of a plan as the API returns it. */
function describePlan(plan: any, ms: number) {
  const usage: Record<string, number> = {};
  let worstTotal = 0;
  let sides = 0;
  let withAlternative = 0;
  for (const day of plan.dayPlans) {
    const dishes = day.items.reduce((s: number, i: any) => s + (i.calories ?? 0), 0);
    const side = day.sideFoods.reduce((s: number, f: any) => s + f.calories, 0);
    worstTotal = Math.max(worstTotal, Math.abs(day.totalCalories - (dishes + side)));
    for (const food of day.sideFoods) {
      usage[food.key] = (usage[food.key] ?? 0) + 1;
      sides += 1;
      if (food.alternatives.length > 0) withAlternative += 1;
    }
  }
  return {
    createMs: ms,
    sideFoodShare: plan.sideFoodShare,
    days: plan.dayPlans.length,
    daysWithSideFood: plan.dayPlans.filter((d: any) => d.sideFoods.length > 0).length,
    daysWithinTolerance: plan.dayPlans.filter((d: any) => d.withinTolerance).length,
    daysAllTargetsMet: plan.dayPlans.filter((d: any) => d.nutrition?.withinTargets === true).length,
    sideCalories: plan.dayPlans.map((d: any) => d.sideFoods.reduce((s: number, f: any) => s + f.calories, 0)),
    maxTotalMismatchKcal: Math.round(worstTotal * 10) / 10,
    maxDaysOneFood: Math.max(0, ...Object.values(usage)),
    sides,
    withAlternative,
    foods: usage,
  };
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
    await section('schema', async () => {
      const columns = await prisma.$queryRaw<Array<Record<string, string>>>`
        SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'meal_plans' AND column_name = 'side_foods'`;
      const [table] = await prisma.$queryRaw<Array<{ schema: string }>>`
        SELECT table_schema AS schema FROM information_schema.tables WHERE table_name = '_prisma_migrations' LIMIT 1`;
      const migrations = table
        ? await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT migration_name, finished_at IS NOT NULL AS finished FROM "${table.schema.replace(/"/g, '')}"."_prisma_migrations"
           WHERE migration_name LIKE '20261216%' ORDER BY migration_name`)
        : 'migrations table not found';
      return { columns, migrations };
    });

    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const login = await must(200, 'POST', '/auth/login', {}, { email: EMAIL, password: PASSWORD });
    const auth: Auth = { bearer: login.json.accessToken };
    await must(200, 'PUT', '/me/health-profile', auth, HEALTH);
    const created = await must(201, 'POST', '/meal-plans', auth, { days: 7 });
    const plan = created.json;
    const url = `/meal-plans/${plan.id}`;

    await section('accountPlan', async () => {
      const row = await prisma.mealPlan.findUnique({ where: { id: plan.id }, select: { sideFoods: true } });
      const stored = row?.sideFoods as any;
      return {
        ...describePlan(plan, created.ms),
        stored: stored ? { version: stored.version, share: stored.share, days: stored.days.length,
          goals: Object.keys(stored.goals ?? {}).length, upperLimits: Object.keys(stored.upperLimits ?? {}).length } : null,
      };
    });

    await section('photosMicronutrients', async () => {
      const photos = (await must(200, 'GET', `${url}/photos`, auth)).json;
      return photos.micronutrients.map((d: any) => ({
        dayIndex: d.dayIndex, dishesWithEstimate: d.dishesWithEstimate, sideFoods: d.sideFoods,
        vitaminD: d.estimatedFromDishesWithEstimate.vitaminD, calcium: d.estimatedFromDishesWithEstimate.calcium,
      }));
    });

    await section('swapKeepsOtherDays', async () => {
      const item = plan.dayPlans[2].items[1];
      const reply = await must(200, 'POST', `${url}/items/${item.id}/replace`, auth, { recipeId: item.recipeId });
      const after = reply.json;
      const same = (d: number) => JSON.stringify(after.dayPlans[d].sideFoods) === JSON.stringify(plan.dayPlans[d].sideFoods);
      return {
        ms: reply.ms,
        otherDaysUnchanged: after.dayPlans.every((_: any, d: number) => d === 2 || same(d)),
        swappedDaySideFoods: after.dayPlans[2].sideFoods.map((f: any) => `${f.key}x${f.portions}`),
        swappedDayWithinTolerance: after.dayPlans[2].withinTolerance,
        maxDaysOneFood: describePlan(after, 0).maxDaysOneFood,
      };
    });

    await section('servingsKeepSideFoods', async () => {
      const current = (await must(200, 'GET', url, auth)).json;
      const item = current.dayPlans[0].items[0];
      const reply = await must(200, 'PATCH', `${url}/items/${item.id}`, auth,
        { servings: item.servings === 2 ? 1 : 2, recipeId: item.recipeId, adjustOthers: true });
      const day = reply.json.dayPlans[0];
      return {
        sideFoodsUnchanged: JSON.stringify(day.sideFoods) === JSON.stringify(current.dayPlans[0].sideFoods),
        withinTolerance: day.withinTolerance,
        deviationPct: day.deviationPct,
      };
    });

    await section('filters', async () => {
      await must(200, 'PUT', '/me/profile', auth, { dietaryFlags: ['vegetarian'], excludedIngredients: ['nuts', 'milk'] });
      const filtered = await must(201, 'POST', '/meal-plans', auth, { days: 7 });
      const keys = filtered.json.dayPlans.flatMap((d: any) => d.sideFoods.map((f: any) => f.key));
      const alternatives = filtered.json.dayPlans.flatMap((d: any) =>
        d.sideFoods.flatMap((f: any) => f.alternatives.map((a: any) => a.key)));
      return {
        ...describePlan(filtered.json, filtered.ms),
        forbiddenSideFoods: keys.filter((k: string) => FORBIDDEN_NO_NUTS_MILK.includes(k)),
        forbiddenAlternatives: alternatives.filter((k: string) => FORBIDDEN_NO_NUTS_MILK.includes(k)),
      };
    });

    await section('guestPlan', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      const guestPlan = await must(201, 'POST', '/meal-plans', { guest }, { days: 3, health: HEALTH });
      return describePlan(guestPlan.json, guestPlan.ms);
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
