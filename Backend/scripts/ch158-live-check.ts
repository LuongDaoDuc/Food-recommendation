/**
 * Live check of chapter 158 (logic review) against the REAL database, through the running Backend (PORT=3100,
 * EMAIL_DELIVERY=dev-log). The user ran migration 20261228090000_guest_plans_made first. No ML call is needed: every
 * request below is answered before a plan is built, or reads a plan written straight into the database.
 *
 * Part 1 only reads: the new column, the guest sessions it was filled for, open and refunding payments.
 * Part 2 makes ONE demo.user.* account and TWO guest sessions (all deleted at the end) and checks:
 *   guest limit, Free limit, reuse of a 14-day plan on Free, the removed cancel route, the share link without goal
 *   and targets, refusing to delete an account with an open payment, and moving later Premium periods on a refund
 *   (the database part of the refund, run directly: no VNPay refund is asked for).
 * It never posts a sponsored view or click and never prints DATABASE_URL.
 *
 *   SMOKE_BASE_URL=http://127.0.0.1:3100/api/v1 OUTPUT_NAME=ch158_live_check.json \
 *     npx ts-node --transpile-only scripts/ch158-live-check.ts
 */
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { config } from 'dotenv';
import { Prisma } from '@prisma/client';
import { provisionAccount } from '../src/auth/account-provisioning';
import { GUEST_MAX_PLANS } from '../src/auth/guest-session.service';
import { endRefundedPeriod } from '../src/payments/admin-payments.service';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { FREE_MONTHLY_PLANS, monthOf } from '../src/subscriptions/subscriptions';
import { todayInTimeZone, DEFAULT_TIME_ZONE } from '../src/common/time-zone';

// The same <repo>/.env as the Backend (never printed).
config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = { gender: 'female', age: 40, heightCm: 160, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' };
const DAY = 86_400_000;

type Who = { bearer?: string; guest?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  if (who.guest) headers['X-Guest-Token'] = who.guest;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, json, text };
}
async function must(status: number, method: string, path: string, who: Who, body?: unknown) {
  const reply = await call(method, path, who, body);
  if (reply.status !== status) throw new Error(`${method} ${path}: ${reply.status} ${reply.code ?? ''} ${reply.text.slice(0, 200)}`);
  return reply;
}
const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};

async function main() {
  const prisma = createPrismaClient();
  const now = new Date();
  const today = todayInTimeZone(DEFAULT_TIME_ZONE, now);
  const { month } = monthOf(today);
  const emails: string[] = [];
  const guestIds: string[] = [];
  let database: Record<string, unknown> = {};
  try {
    // Part 1: read only.
    const column = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'guest_sessions' AND column_name = 'plans_made'`;
    const behind = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "app"."guest_sessions" g
      WHERE g."plans_made" < (SELECT count(*) FROM "app"."meal_plans" p WHERE p."guest_session_id" = g."id")`;
    database = {
      plansMadeColumn: column[0].n,
      guestSessions: await prisma.guestSession.count(),
      guestSessionsWithPlans: await prisma.guestSession.count({ where: { plansMade: { gt: 0 } } }),
      guestSessionsBelowTheirPlans: behind[0].n,
      pendingPaymentsOpen: await prisma.payment.count({ where: { status: 'pending', expiresAt: { gt: now } } }),
      refundingPayments: await prisma.payment.count({ where: { status: 'refunding' } }),
    };
    check('migration added guest_sessions.plans_made and filled it from existing plans', column[0].n === 1 && behind[0].n === 0, database);

    // Part 2a: guests.
    const guest = (await must(201, 'POST', '/guest/sessions', {})).json.guestToken as string;
    const guestId = guest.split('.')[0];
    guestIds.push(guestId);
    const tooLong = await call('POST', '/meal-plans', { guest }, { days: 4, health: HEALTH, preferences: {} });
    const afterRefused = (await prisma.guestSession.findUniqueOrThrow({ where: { id: guestId } })).plansMade;
    check('a refused guest plan (4 days) gives its place back', tooLong.status === 400 && afterRefused === 0, { status: tooLong.status, plansMade: afterRefused });
    await prisma.guestSession.update({ where: { id: guestId }, data: { plansMade: GUEST_MAX_PLANS } });
    const full = await call('POST', '/meal-plans', { guest }, { days: 1, health: HEALTH, preferences: {} });
    check(`a guest session with ${GUEST_MAX_PLANS} plans made is refused with guest_plan_limit_reached`,
      full.status === 403 && full.code === 'guest_plan_limit_reached' && full.json?.error?.details?.limit === GUEST_MAX_PLANS, { status: full.status, code: full.code });

    // Part 2b: one Free account.
    const email = `demo.user.ch158${RUN}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: 'user' } as Parameters<typeof provisionAccount>[2]);
    const id = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id;
    const F = { bearer: (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string };
    await must(200, 'PUT', '/me/health-profile', F, HEALTH);

    const cancel = await call('POST', '/subscription/cancel', F);
    check('the cancel-renewal route is gone (404)', cancel.status === 404, cancel.status);

    // A 14-day plan from an earlier Premium period, written straight into the database.
    const longId = randomUUID();
    // Full targets copied from a stored plan (read only), so the plan is shown like a real one.
    const real = await prisma.mealPlan.findFirst({ where: { nutritionTargets: { not: Prisma.DbNull } }, select: { nutritionTargets: true }, orderBy: { createdAt: 'desc' } });
    if (!real) throw new Error('No stored plan with nutrition targets to copy.');
    await prisma.mealPlan.create({
      data: {
        id: longId, userId: id, startDate: new Date(`${today}T00:00:00.000Z`), days: 14, mealsPerDay: 3, targetDailyCalories: 2000,
        goal: 'lose_weight', strategy: 'live_check', nutritionTargets: real.nutritionTargets as Prisma.InputJsonValue,
        preferenceFilters: { dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], conditions: ['hypertension'] },
      },
    });
    await prisma.planUsage.create({ data: { userId: id, month: new Date(`${month}T00:00:00.000Z`), used: 1 } });
    const reuse = await call('POST', `/meal-plans/${longId}/reuse`, F, {});
    const usedAfterReuse = (await must(200, 'GET', '/subscription', F)).json.usedThisMonth;
    check('on Free, a 14-day plan cannot be made again (plan_too_long) and nothing is counted',
      reuse.status === 403 && reuse.code === 'plan_too_long' && reuse.json?.error?.details?.maxDays === 7 && usedAfterReuse === 1,
      { status: reuse.status, code: reuse.code, usedAfterReuse });

    await prisma.planUsage.update({ where: { userId_month: { userId: id, month: new Date(`${month}T00:00:00.000Z`) } }, data: { used: FREE_MONTHLY_PLANS } });
    const limit = await call('POST', '/meal-plans', F, { days: 1 });
    check(`a Free account with ${FREE_MONTHLY_PLANS} plans this month is refused with plan_limit_reached`,
      limit.status === 403 && limit.code === 'plan_limit_reached', { status: limit.status, code: limit.code });

    // Share link: no goal, no targets, no conditions; calories stay.
    const token = (await must(201, 'POST', `/meal-plans/${longId}/share`, F)).json.token as string;
    const shared = await call('GET', `/shared-plans/${token}`, {});
    const text = shared.text;
    check('the share link gives no goal, targets or conditions, but the calorie target',
      shared.status === 200 && shared.json.goal === '' && shared.json.nutritionTargets === null && !/lose_weight|hypertension|proteinMin|sodiumMax/.test(text)
        && shared.json.targetDailyCalories === 2000, { status: shared.status, goal: shared.json?.goal, nutritionTargets: shared.json?.nutritionTargets });

    // Refund moves the later period (database part only).
    const a = randomUUID();
    const b = randomUUID();
    const aStart = new Date(now.getTime() - 10 * DAY);
    const aEnd = new Date(now.getTime() + 20 * DAY);
    const bEnd = new Date(aEnd.getTime() + 31 * DAY);
    await prisma.subscription.createMany({
      data: [
        { id: a, userId: id, planCode: 'premium_month', priceVnd: 49000, startsAt: aStart, endsAt: aEnd, createdAt: aStart },
        { id: b, userId: id, planCode: 'premium_month', priceVnd: 49000, startsAt: aEnd, endsAt: bEnd, createdAt: now },
      ],
    });
    const premiumBefore = (await must(200, 'GET', '/subscription', F)).json.tier;
    const moved = await prisma.$transaction((tx) => endRefundedPeriod(tx, a, now));
    const later = await prisma.subscription.findUniqueOrThrow({ where: { id: b } });
    const premiumAfter = (await must(200, 'GET', '/subscription', F)).json.tier;
    check('refunding the first period moves the second to start now, same length, and Premium goes on',
      premiumBefore === 'premium' && moved.periods === 1 && Math.abs(later.startsAt.getTime() - now.getTime()) < 1000
        && later.endsAt.getTime() - later.startsAt.getTime() === bEnd.getTime() - aEnd.getTime() && premiumAfter === 'premium',
      { moved, premiumAfter });

    // Delete account: refused with an open payment, allowed once it expired.
    const paymentId = randomUUID();
    await prisma.payment.create({
      data: {
        id: paymentId, userId: id, txnRef: paymentId.replace(/-/g, ''), planCode: 'premium_month', months: 1, listPriceVnd: 49000,
        amountVnd: 49000, status: 'pending', gatewayCreateDate: '20261221000000', createdAt: now, expiresAt: new Date(now.getTime() + 15 * 60_000),
      },
    });
    const refused = await call('POST', '/auth/delete-account', F, { currentPassword: PASSWORD });
    check('an account with an open payment cannot be deleted (account_delete_payment_pending)',
      refused.status === 409 && refused.code === 'account_delete_payment_pending', { status: refused.status, code: refused.code });
    await prisma.payment.update({ where: { id: paymentId }, data: { expiresAt: new Date(now.getTime() - 60_000) } });
    const deleted = await call('POST', '/auth/delete-account', F, { currentPassword: PASSWORD });
    const paymentKept = await prisma.payment.findUnique({ where: { id: paymentId }, select: { userId: true } });
    check('once the payment expired the account is deleted; the payment row stays without the account',
      deleted.status === 204 && paymentKept !== null && paymentKept.userId === null, { status: deleted.status });
    await prisma.payment.delete({ where: { id: paymentId } });
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    await prisma.guestSession.deleteMany({ where: { id: { in: guestIds } } });
    const left = {
      demoAccountsOfThisRun: await prisma.user.count({ where: { emailNormalized: { in: emails } } }),
      guestSessionsOfThisRun: await prisma.guestSession.count({ where: { id: { in: guestIds } } }),
    };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch158', generatedAt: new Date().toISOString(),
      database: 'real PostgreSQL after migration 20261228090000_guest_plans_made (read-only counts; one demo.user.* account and one guest session made and deleted)',
      emailDelivery: 'dev-log', ml: 'not needed (every request is answered before a plan is built)',
      note: 'The 14-day plan, the plan usage, the two Premium periods and the open payment are written straight into the database. '
        + 'The refund part runs endRefundedPeriod only; no VNPay refund is asked for. No sponsored view or click is posted. '
        + 'Making the guest session adds 1 to the daily guest-session count (Admin activity).',
      counts: database, passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'counts', JSON.stringify(database), 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
