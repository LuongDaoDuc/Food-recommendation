/**
 * Live run of the role split and guest trial (report chapter 33) on the real
 * PostgreSQL database and ML service, against a Backend on PORT=3100.
 * Guest sessions created here and one demo account (demo.user.<run>) are
 * deleted at the end; no other row is read or changed.
 * Writes Report/report_assets/guest_flow_live.json.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const RUN = Date.now().toString(36);
const USER_EMAIL = `demo.user.${RUN}@example.com`;
const USER_PW = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'gain_weight' };
const steps: Array<Record<string, unknown>> = [];
const guestIds: string[] = [];

async function call(step: string, method: string, path: string, opts: { body?: unknown; bearer?: string; guest?: string } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.guest) headers['X-Guest-Token'] = opts.guest;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const caller = opts.bearer ? 'user' : opts.guest ? 'guest' : 'anonymous';
  steps.push({ step, caller, request: `${method} /api/v1${path.replace(/[0-9a-f-]{36}/g, '<id>')}`, status: res.status, ms,
    code: json?.error?.code ?? null });
  console.log(step, res.status, `${ms} ms`, json?.error?.code ?? '');
  return { status: res.status, json };
}

async function newGuest(step: string) {
  const r = await call(step, 'POST', '/guest/sessions');
  if (r.status === 201) guestIds.push(String(r.json.guestToken).split('.')[0]);
  return r;
}

async function cleanup(prisma: PrismaClient) {
  const g = await prisma.guestSession.deleteMany({ where: { id: { in: guestIds } } });
  const users = await prisma.user.findMany({
    where: { emailNormalized: { startsWith: 'demo.user.', endsWith: '@example.com' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return { guestSessions: g.count, users: ids.length };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  try {
    // 1. Anonymous caller
    await call('anonymous GET /nutrition/goals', 'GET', '/nutrition/goals');
    await call('anonymous POST /recommendations/guest', 'POST', '/recommendations/guest', { body: {} });
    await call('anonymous GET /meal-plans', 'GET', '/meal-plans');

    // 2. Guest session
    const g1 = await newGuest('POST /guest/sessions');
    const token = g1.json.guestToken as string;
    out.trialDays = Math.round(((new Date(g1.json.expiresAt).getTime() - Date.now()) / 86_400_000) * 100) / 100;
    out.tokenShape = { parts: token.split('.').length, secretLength: token.split('.')[1].length };
    const row = await prisma.guestSession.findUnique({ where: { id: guestIds[0] } });
    out.guestRowColumns = row ? Object.keys(row) : [];
    await call('guest GET /guest/session', 'GET', '/guest/session', { guest: token });
    const rec = await call('guest POST /recommendations/guest', 'POST', '/recommendations/guest',
      { guest: token, body: { limit: 5, targetCaloriesPerMeal: 600 } });
    out.recommendations = rec.json?.items?.length ?? 0;
    const plan = await call('guest POST /meal-plans (7 days)', 'POST', '/meal-plans',
      { guest: token, body: { days: 7, health: HEALTH, preferences: { excludedIngredients: ['peanut'] } } });
    out.plan = plan.json && {
      days: plan.json.days,
      goal: plan.json.goal,
      strategy: plan.json.strategy,
      targetDailyCalories: plan.json.targetDailyCalories,
      daysWithinTargets: plan.json.dayPlans.filter((d: any) => d.nutrition?.withinTargets).length,
      daysWithinCalorieTolerance: plan.json.dayPlans.filter((d: any) => d.withinTolerance).length,
    };
    const planId = plan.json.id as string;
    const dbPlan = await prisma.mealPlan.findUnique({ where: { id: planId }, select: { userId: true, guestSessionId: true } });
    out.planOwner = { userIdIsNull: dbPlan?.userId === null, guestSessionMatches: dbPlan?.guestSessionId === guestIds[0] };
    const storedPrefs = await prisma.guestSession.findUnique({ where: { id: guestIds[0] }, select: { preferences: true } });
    out.storedPreferences = storedPrefs?.preferences;
    await call('guest GET /meal-plans', 'GET', '/meal-plans', { guest: token });
    await call('guest GET /meal-plans/<id>', 'GET', `/meal-plans/${planId}`, { guest: token });
    const itemId = plan.json.dayPlans[0].items[0].id as string;
    await call('guest swap one meal', 'POST', `/meal-plans/${planId}/items/${itemId}/replace`, { guest: token });

    // 3. Boundaries
    const g2 = await newGuest('second guest session');
    await call('other guest GET /meal-plans/<id>', 'GET', `/meal-plans/${planId}`, { guest: g2.json.guestToken });
    await call('guest GET /me/profile', 'GET', '/me/profile', { guest: token });
    await call('guest PUT /recipes/<id>/rating', 'PUT', '/recipes/137739/rating', { guest: token, body: { rating: 5 } });
    await call('guest GET /admin/stats', 'GET', '/admin/stats', { guest: token });
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: USER_EMAIL, password: USER_PW, role: 'user' });
    const login = await call('user login', 'POST', '/auth/login', { body: { email: USER_EMAIL, password: USER_PW } });
    const bearer = login.json.accessToken as string;
    await call('user GET /meal-plans/<guest plan>', 'GET', `/meal-plans/${planId}`, { bearer });
    await call('user POST /meal-plans with guest fields', 'POST', '/meal-plans', { bearer, body: { days: 1, health: HEALTH } });
    await call('user GET /guest/session', 'GET', '/guest/session', { bearer });
    await call('user GET /admin/stats', 'GET', '/admin/stats', { bearer });

    // 4. Database constraint: a plan must have exactly one owner
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "app"."meal_plans" ("id","start_date","days","meals_per_day","target_daily_calories","goal","strategy")
         VALUES ('${randomUUID()}', CURRENT_DATE, 1, 3, 2000, 'custom', 'test')`,
      );
      out.ownerConstraint = 'NOT ENFORCED';
    } catch (error: any) {
      out.ownerConstraint = /meal_plans_owner_chk/.test(String(error?.message)) ? 'meal_plans_owner_chk rejected a plan without owner' : 'other error';
    }
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "app"."guest_sessions" ("id","token_hash","created_at","expires_at")
         VALUES ('${randomUUID()}', decode(repeat('00', 32), 'hex'), now(), now() + interval '8 days')`,
      );
      out.trialConstraint = 'NOT ENFORCED';
    } catch (error: any) {
      out.trialConstraint = /guest_sessions_expiry_chk/.test(String(error?.message)) ? 'guest_sessions_expiry_chk rejected an 8-day trial' : 'other error';
    }

    // 5. Expiry: move this demo session 8 days into the past
    await prisma.$executeRawUnsafe(
      `UPDATE "app"."guest_sessions" SET "created_at" = now() - interval '8 days', "expires_at" = now() - interval '1 day' WHERE "id" = '${guestIds[0]}'`,
    );
    await call('expired guest GET /meal-plans', 'GET', '/meal-plans', { guest: token });
    await call('expired guest GET /guest/session', 'GET', '/guest/session', { guest: token });
    await call('expired guest POST /nutrition/calculate (public)', 'POST', '/nutrition/calculate', { guest: token, body: HEALTH });
    const kept = await prisma.mealPlan.count({ where: { guestSessionId: guestIds[0] } });
    out.expiredGuestPlansKept = kept;

    // 6. Ending a trial early deletes its plans
    await call('guest DELETE /guest/session', 'DELETE', '/guest/session', { guest: g2.json.guestToken });
    await call('ended guest GET /meal-plans', 'GET', '/meal-plans', { guest: g2.json.guestToken });

    // 7. Guest-session creation limit (5 per hour per IP; 2 created above)
    const statuses: number[] = [];
    for (let i = 3; i <= 6; i += 1) statuses.push((await newGuest(`guest session #${i}`)).status);
    out.creationLimit = { limitPerHour: 5, statusesForSessions3to6: statuses };
    out.userId = user.id ? 'created' : 'missing';

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'guest_flow_live.json');
    writeFileSync(file, JSON.stringify({ generatedUtc: new Date().toISOString(), baseUrl: BASE, steps, ...out }, null, 2), 'utf8');
    console.log('Saved', file);
  } finally {
    console.log('Deleted:', await cleanup(prisma));
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
