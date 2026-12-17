/**
 * Live check of chapter 118 (days of a plan built from dishes with an estimated
 * vitamin and mineral content replace usual days, PLAN_MERGE_KNOWN) on the real
 * PostgreSQL database and ML service, against a freshly built Backend:
 *   - three plans in a row for one account (so the second and third avoid the
 *     dishes of the earlier ones, ch.107), a plan with Vietnamese dishes
 *     preferred, and a guest plan;
 *   - per plan: days within ±5 %, days meeting every target, dishes with an
 *     estimate per day (/photos), repeated dish names, dishes of the cuisine.
 * Run it against a server with PLAN_MERGE_KNOWN=1 (default) and one with
 * PLAN_MERGE_KNOWN=0 to compare. Only rows of the guest session and the demo
 * account created by this run are read, changed and deleted (by exact id).
 *
 *   SMOKE_BASE_URL=http://127.0.0.1:3100/api/v1 OUTPUT_NAME=ch118_live_check_on.json npx ts-node scripts/ch118-live-check.ts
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

/** The checks of one plan; `cuisine` counts the dishes tagged with it. */
async function describe(created: Reply, auth: Auth, cuisine?: string) {
  const plan = created.json;
  const photos = (await must(200, 'GET', `/meal-plans/${plan.id}/photos`, auth)).json;
  const names = plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => String(i.recipeName).toLowerCase()));
  const perDay: Record<string, number> = {};
  for (const day of photos.micronutrients) perDay[String(day.dishesWithEstimate)] = (perDay[String(day.dishesWithEstimate)] ?? 0) + 1;
  const dishes = plan.dayPlans.reduce((t: number, d: any) => t + d.items.length, 0);
  return {
    createMs: created.ms,
    days: plan.dayPlans.length,
    dishes,
    daysWithinTolerance: plan.dayPlans.filter((d: any) => d.withinTolerance).length,
    daysAllTargetsMet: plan.dayPlans.filter((d: any) => d.nutrition?.withinTargets === true).length,
    dishesWithEstimate: photos.micronutrients.reduce((t: number, d: any) => t + d.dishesWithEstimate, 0),
    daysByDishesWithEstimate: perDay,
    repeatedNames: names.length - new Set(names).size,
    ...(cuisine ? { cuisineDishes: photos.cuisineMatches?.cuisines?.find((c: any) => c.cuisine === cuisine)?.dishes ?? null } : {}),
    recipeIds: plan.dayPlans.map((d: any) => d.items.map((i: any) => i.recipeId)),
  };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = { base: BASE };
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

    // Three plans in a row: the 2nd and 3rd avoid the dishes of the earlier plans (ch.107).
    for (const k of [1, 2, 3]) {
      await section(`accountPlan${k}`, async () => describe(await must(201, 'POST', '/meal-plans', auth, { days: 7 }), auth));
    }
    await section('vietnamesePlan', async () => {
      await must(200, 'PUT', '/me/profile', auth, { cuisines: ['vietnamese'] });
      return describe(await must(201, 'POST', '/meal-plans', auth, { days: 7 }), auth, 'vietnamese');
    });
    await section('guestPlan', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      return describe(await must(201, 'POST', '/meal-plans', { guest }, { days: 3, health: HEALTH }), { guest });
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
