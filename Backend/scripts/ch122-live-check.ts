/**
 * Live check of chapter 122 (health conditions and blood type food list) on the
 * real PostgreSQL database and ML service, against a freshly built Backend:
 *   - the health profile keeps the conditions when a PUT leaves them out, and
 *     clears them with []; an unknown condition is refused (400) by the API and
 *     by the CHECK constraint of both new columns;
 *   - an account plan for hypertension + type 2 diabetes + lactose intolerance
 *     has the targets of the sources, every day meets them, no dish or side
 *     food names dairy, also after swaps and in the recommendations;
 *   - the same account without conditions is back to the ordinary targets;
 *   - a plan for iron deficiency + osteoporosis, and one with a blood type;
 *   - a guest plan with conditions, and note-only conditions change no target.
 * Only rows of the guest session and the demo account created by this run are
 * read, changed and deleted (by exact id).
 *
 *   SMOKE_BASE_URL=http://127.0.0.1:3122/api/v1 OUTPUT_NAME=ch122_live_check.json npx ts-node scripts/ch122-live-check.ts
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

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3122/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);
/** Meals swapped in the conditions plan. */
const SWAPS = Number(process.env.SWAPS ?? 6);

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



const onTarget = (day: any) => day.withinTolerance === true && day.nutrition?.withinTargets === true;
/** Plain dairy words; names the ingredient filter accepts on purpose are removed first. */
const NOT_DAIRY = /\b(coconut|soy|soya|almond|rice|oat|cashew) (milk|cream|yogurt|yoghurt)|(peanut|almond|cashew|apple|cocoa|nut) butter|butter (beans?|lettuce)|buttercup squash|butternut( squash)?|cream of (tartar|coconut)|(non-?dairy|dairy-free|vegan|soy|soya) [a-z ]*/gi;
const DAIRY = /\b(milk|buttermilk|cheese|cheddar|parmesan|mozzarella|feta|ricotta|butter|cream|yogurt|yoghurt|ghee|whey|casein|custard|half-and-half|margarine)\b/i;
const dairyWord = (name: string) => DAIRY.exec(name.replace(NOT_DAIRY, ' '))?.[0] ?? null;

function planFacts(plan: any) {
  return {
    healthConditions: plan.healthConditions,
    targets: plan.nutritionTargets,
    kcal: plan.targetDailyCalories,
    days: plan.days,
    daysOnTarget: plan.dayPlans.filter(onTarget).length,
    offTargets: plan.dayPlans.flatMap((d: any) => d.nutrition?.offTargets ?? ['no data']),
    maxDeviationPct: Math.max(...plan.dayPlans.map((d: any) => Math.abs(d.deviationPct))),
  };
}

async function dairyIn(plan: any, auth: Auth) {
  const ids = [...new Set<number>(plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId)))];
  const found: string[] = [];
  for (const id of ids) {
    const recipe = (await must(200, 'GET', `/recipes/${id}`, auth)).json;
    for (const name of recipe.ingredients) if (dairyWord(name)) found.push(`${id}: ${name}`);
  }
  for (const day of plan.dayPlans) {
    for (const side of day.sideFoods) if (dairyWord(side.name)) found.push(`side: ${side.name}`);
  }
  return { dishesRead: ids.length, found };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = { base: BASE, swaps: SWAPS };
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
    const newPlan = async (days = 7) => must(201, 'POST', '/meal-plans', auth, { days });

    await section('profile', async () => {
      const first = ['hypertension', 'type2_diabetes', 'lactose_intolerance'];
      await must(200, 'PUT', '/me/health-profile', auth, { ...HEALTH, conditions: first });
      const kept = await must(200, 'PUT', '/me/health-profile', auth, { ...HEALTH, weightKg: 59 });
      const read = await must(200, 'GET', '/me/health-profile', auth);
      const cleared = await must(200, 'PUT', '/me/health-profile', auth, { ...HEALTH, conditions: [] });
      const refused = await call('PUT', '/me/health-profile', auth, { ...HEALTH, conditions: ['flu'] });
      const constraint = async (run: () => Promise<unknown>) => run().then(() => 'accepted', () => 'refused');
      return {
        keptWhenLeftOut: kept.json.conditions, read: read.json.conditions, cleared: cleared.json.conditions,
        unknown: { status: refused.status, code: refused.code },
        dbUnknownCondition: await constraint(() => prisma.healthProfile.update({ where: { userId: user.id }, data: { conditions: ['flu'] } })),
      };
    });

    await section('noConditions', async () => {
      const reply = await newPlan();
      return { ms: reply.ms, ...planFacts(reply.json), dairy: await dairyIn(reply.json, auth) };
    });

    await section('conditions', async () => {
      await must(200, 'PUT', '/me/health-profile', auth,
        { ...HEALTH, conditions: ['hypertension', 'type2_diabetes', 'lactose_intolerance'] });
      const reply = await newPlan();
      let plan = reply.json;
      const facts = { ms: reply.ms, ...planFacts(plan), dairy: await dairyIn(plan, auth) };
      const swaps: unknown[] = [];
      const items = plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => ({ dayIndex: d.dayIndex, ...i })));
      for (const item of items.sort((x: any, y: any) => x.position - y.position || x.dayIndex - y.dayIndex).slice(0, SWAPS)) {
        const swapped = await call('POST', `/meal-plans/${plan.id}/items/${item.id}/replace`, auth, { recipeId: item.recipeId });
        if (swapped.status === 200) plan = swapped.json;
        swaps.push({ status: swapped.status, code: swapped.code, ms: swapped.ms,
          dayOnTarget: onTarget(plan.dayPlans.find((d: any) => d.dayIndex === item.dayIndex)) });
      }
      const list = (await must(200, 'GET', '/recommendations?limit=20', auth)).json.items;
      const recommended: string[] = [];
      for (const recipe of list) {
        const detail = (await must(200, 'GET', `/recipes/${recipe.id}`, auth)).json;
        for (const name of detail.ingredients) if (dairyWord(name)) recommended.push(`${recipe.id}: ${name}`);
      }
      return { ...facts, swapped: swaps, afterSwaps: { ...planFacts(plan), dairy: await dairyIn(plan, auth) },
        recommendations: { read: list.length, dairy: recommended } };
    });

    await section('ironBone', async () => {
      await must(200, 'PUT', '/me/health-profile', auth, { ...HEALTH, conditions: ['iron_deficiency', 'osteoporosis'] });
      const reply = await newPlan();
      const photos = (await must(200, 'GET', `/meal-plans/${reply.json.id}/photos`, auth)).json;
      return { ms: reply.ms, ...planFacts(reply.json), micronutrients: photos.micronutrients, needs: photos.micronutrientNeeds };
    });

    await section('noteOnly', async () => {
      await must(200, 'PUT', '/me/health-profile', auth, { ...HEALTH, conditions: ['gout', 'chronic_kidney_disease'] });
      const reply = await newPlan(1);
      return { ms: reply.ms, ...planFacts(reply.json) };
    });

    await section('bloodType', async () => {
      await must(200, 'PUT', '/me/health-profile', auth, { ...HEALTH, conditions: [] });
      const bad = await call('PUT', '/me/profile', auth, { bloodType: 'C' });
      await must(200, 'PUT', '/me/profile', auth, { bloodType: 'A' });
      const reply = await newPlan();
      const photos = (await must(200, 'GET', `/meal-plans/${reply.json.id}/photos`, auth)).json;
      const db = await prisma.userProfile.update({ where: { userId: user.id }, data: { bloodType: 'C' } })
        .then(() => 'accepted', () => 'refused');
      await must(200, 'PUT', '/me/profile', auth, { bloodType: null });
      return { ms: reply.ms, ...planFacts(reply.json), unknown: { status: bad.status, code: bad.code }, dbUnknown: db,
        foods: photos.bloodTypeFoods };
    });

    await section('guestPlan', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      const reply = await must(201, 'POST', '/meal-plans', { guest },
        { days: 3, health: { ...HEALTH, conditions: ['cardiovascular', 'lactose_intolerance'] } });
      return { ms: reply.ms, ...planFacts(reply.json), dairy: await dairyIn(reply.json, { guest }) };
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
