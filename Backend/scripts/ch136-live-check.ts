/**
 * Live check of chapter 136 (Free / Premium, U11; plans, prices and discount codes, A8 part 1) against a SCRATCH
 * PostgreSQL database, through a freshly built Backend started with EMAIL_DELIVERY=dev-log. The ML service is not
 * running: a new plan that passes the monthly count then fails with 503, which checks that the plan is given back.
 * The monthly count itself (the conditional upsert) is also run straight on the database through SubscriptionsService,
 * including 10 requests at once. A Premium period is written straight into the database (nothing can be bought yet).
 * It never loads .env: DATABASE_URL must point at a database whose name contains "scratch".
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3136/api/v1 \
 *     OUTPUT_NAME=ch136_live_check.json npx ts-node --transpile-only scripts/ch136-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. Every account of this run (demo.user.*,
 * demo.admin.*) is deleted at the end; the plan prices and discount codes it changed are put back.
 */
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { ConfigService } from '@nestjs/config';
import { SubscriptionsService } from '../src/subscriptions/subscriptions.service';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3136/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

type Who = { bearer?: string; guest?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  if (who.guest) headers['X-Guest-Token'] = who.guest;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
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
  const emails: string[] = [];
  const provision = async (kind: 'user' | 'admin', n: number) => {
    const email = `demo.${kind}.${RUN}${n}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: kind } as Parameters<typeof provisionAccount>[2]);
    return { id: (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id, email };
  };
  const signIn = async (email: string) =>
    (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string;
  const config = { get: (_key: string, fallback?: string) => fallback } as unknown as ConfigService;
  const service = new SubscriptionsService(prisma as never, config, { open: false } as never);
  const pricesBefore = await prisma.servicePlan.findMany({ select: { code: true, priceVnd: true, active: true } });
  const started = new Date();
  try {
    check('the scratch database has the two illustrative plans', pricesBefore.length === 2, pricesBefore);
    const owner = await provision('user', 1);
    const racer = await provision('user', 2);
    const admin = await provision('admin', 3);
    const U = { bearer: await signIn(owner.email) };
    const A = { bearer: await signIn(admin.email) };

    // Public list and the account's own state.
    const plans = (await must(200, 'GET', '/service-plans', {})).json;
    check('anyone sees Free = 8 plans a month, both prices, payment not open', plans.freeMonthlyPlans === 8 && plans.plans.length === 2
      && plans.paymentsOpen === false, plans);
    const mine0 = (await must(200, 'GET', '/subscription', U)).json;
    check('a new account is Free with 8 plans left', mine0.tier === 'free' && mine0.usedThisMonth === 0 && mine0.remaining === 8, mine0);
    const guest = await must(201, 'POST', '/guest/sessions', {});
    const asGuest = await call('GET', '/subscription', { guest: guest.json.guestToken });
    check('a guest has no subscription page (403)', asGuest.status === 403, asGuest.status);

    // Reserve a plan, ML is down: the plan fails and is given back.
    await must(200, 'PUT', '/me/health-profile', U, { gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' });
    const failed = await call('POST', '/meal-plans', U, { days: 1 });
    const afterFail = (await must(200, 'GET', '/subscription', U)).json.usedThisMonth;
    check('a plan that fails (ML not running) is not counted', failed.status >= 500 && afterFail === 0, { status: failed.status, used: afterFail });

    // The conditional upsert on PostgreSQL.
    const releases = [];
    for (let n = 0; n < 8; n += 1) releases.push(await service.reservePlan(owner.id));
    const ninth = await service.reservePlan(owner.id).then(() => 'counted', (e: any) => e?.response?.code);
    const row = await prisma.planUsage.findFirst({ where: { userId: owner.id } });
    check('8 plans are counted, the ninth is refused with plan_limit_reached', ninth === 'plan_limit_reached' && row?.used === 8, { ninth, used: row?.used });
    const viaApi = await call('POST', '/meal-plans', U, { days: 1 });
    check('the API refuses a new plan at 8 with 403 before asking ML', viaApi.status === 403 && viaApi.code === 'plan_limit_reached'
      && viaApi.json.error.details.limit === 8, { status: viaApi.status, code: viaApi.code, details: viaApi.json?.error?.details });
    const mine8 = (await must(200, 'GET', '/subscription', U)).json;
    check('the account page shows 8 used, 0 left and the first day of next month', mine8.usedThisMonth === 8 && mine8.remaining === 0
      && /^\d{4}-\d{2}-01$/.test(mine8.resetsOn), mine8);
    await releases[0]();
    check('giving a plan back takes the count down by one', (await prisma.planUsage.findFirst({ where: { userId: owner.id } }))?.used === 7);
    const race = await Promise.all(Array.from({ length: 10 }, () => service.reservePlan(racer.id).then(() => 'ok', (e: any) => e?.response?.code)));
    const raced = await prisma.planUsage.findFirst({ where: { userId: racer.id } });
    check('10 plans at once from 0: exactly 8 counted, 2 refused', race.filter((r) => r === 'ok').length === 8
      && race.filter((r) => r === 'plan_limit_reached').length === 2 && raced?.used === 8, { race, used: raced?.used });
    const badMonth = await prisma.$executeRawUnsafe(
      "INSERT INTO app.plan_usage (user_id, month, used) VALUES ($1::uuid, '2026-12-15', 1)", owner.id,
    ).then(() => 'accepted', () => 'refused');
    check('the database refuses a month that is not the first day', badMonth === 'refused', badMonth);

    // Premium (written straight in: nothing can be bought yet).
    const now = new Date();
    await prisma.subscription.create({ data: {
      id: randomUUID(), userId: owner.id, planCode: 'premium_month', priceVnd: 49000,
      startsAt: new Date(now.getTime() - 86_400_000), endsAt: new Date(now.getTime() + 29 * 86_400_000),
    } });
    for (let n = 0; n < 3; n += 1) await service.reservePlan(owner.id);
    const premium = (await must(200, 'GET', '/subscription', U)).json;
    check('Premium has no limit: 3 more plans counted past 8', premium.tier === 'premium' && premium.remaining === null
      && premium.usedThisMonth === 10, { tier: premium.tier, used: premium.usedThisMonth });
    const cancelled = await must(200, 'POST', '/subscription/cancel', U);
    const again = await call('POST', '/subscription/cancel', U);
    check('stopping renewal keeps Premium until the end, once', cancelled.json.tier === 'premium' && cancelled.json.current.cancelledAt
      && again.status === 409 && again.code === 'subscription_already_cancelled', { again: again.code });
    const cancelEvent = await prisma.auditEvent.count({ where: { actorUserId: owner.id, eventType: 'subscription.cancelled' } });
    check('stopping renewal is in the audit log', cancelEvent === 1, cancelEvent);

    // A8: prices.
    const asUser = await call('GET', '/admin/service-plans', U);
    check('plans and prices are for administrators only', asUser.status === 403, asUser.status);
    const adminList = (await must(200, 'GET', '/admin/service-plans', A)).json;
    check('the administrator sees 1 account with Premium on the monthly plan', adminList.items.find((p: any) => p.code === 'premium_month')?.activeSubscribers === 1, adminList.items);
    const noStep = await call('PATCH', '/admin/service-plans/premium_month', A, { priceVnd: 59000, reason: 'live check' });
    check('changing a price needs a step-up', noStep.status === 403 && noStep.code === 'step_up_required', noStep.code);
    const S = { bearer: (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string };
    const changed = (await must(200, 'PATCH', '/admin/service-plans/premium_month', S, { priceVnd: 59000, reason: 'live check' })).json;
    const kept = await prisma.subscription.findFirst({ where: { userId: owner.id } });
    check('the new price is stored; Premium already bought keeps 49,000', changed.items.find((p: any) => p.code === 'premium_month').priceVnd === 59000
      && kept?.priceVnd === 49000, { kept: kept?.priceVnd });
    const same = await call('PATCH', '/admin/service-plans/premium_month', S, { priceVnd: 59000, reason: 'live check' });
    check('a change that changes nothing is refused', same.status === 400 && same.code === 'service_plan_no_change', same.code);
    const tooLow = await prisma.$executeRawUnsafe("UPDATE app.service_plans SET price_vnd = 10 WHERE code = 'premium_month'")
      .then(() => 'accepted', () => 'refused');
    check('the database refuses a price under 1,000', tooLow === 'refused', tooLow);
    const off = (await must(200, 'PATCH', '/admin/service-plans/premium_year', S, { active: false, reason: 'live check' })).json;
    const publicNow = (await must(200, 'GET', '/service-plans', {})).json;
    check('a plan taken off sale leaves the public list', off.items.find((p: any) => p.code === 'premium_year').active === false
      && publicNow.plans.length === 1 && publicNow.plans[0].code === 'premium_month', publicNow.plans);

    // A8: discount codes.
    const code = `LIVE${RUN.toUpperCase()}`.slice(0, 32);
    const made = (await must(201, 'POST', '/admin/discount-codes', S, { code: code.toLowerCase(), percent: 20, maxUses: 5, days: 7, reason: 'live check' })).json;
    check('a code is stored upper-cased, active, ending in 7 days', made.code === code && made.state === 'active' && made.maxUses === 5
      && Math.round((Date.parse(made.expiresAt) - Date.parse(made.createdAt)) / 86_400_000) === 7, made);
    const twice = await call('POST', '/admin/discount-codes', S, { code, percent: 20, reason: 'live check' });
    check('the same code twice is refused', twice.status === 409 && twice.code === 'discount_code_exists', twice.code);
    const percent = await prisma.$executeRawUnsafe('UPDATE app.discount_codes SET percent = 95 WHERE id = $1::uuid', made.id)
      .then(() => 'accepted', () => 'refused');
    check('the database refuses more than 90 %', percent === 'refused', percent);
    const stopped = (await must(200, 'POST', `/admin/discount-codes/${made.id}/disable`, S, { reason: 'live check' })).json;
    const stopAgain = await call('POST', `/admin/discount-codes/${made.id}/disable`, S, { reason: 'live check' });
    check('a code is stopped once', stopped.state === 'disabled' && stopAgain.status === 409 && stopAgain.code === 'discount_code_not_active', stopAgain.code);
    const events = await prisma.auditEvent.findMany({ where: { actorUserId: admin.id, eventType: { startsWith: 'admin.' }, occurredAt: { gte: started } }, select: { eventType: true, targetUserId: true, metadata: true } });
    check('every administrator change is audited with its reason', events.map((e) => e.eventType).sort().join() ===
      'admin.discount_code_created,admin.discount_code_disabled,admin.service_plan_updated,admin.service_plan_updated'
      && events.every((e) => e.targetUserId === null && (e.metadata as any).reason === 'live check'), events.map((e) => e.eventType));

    // Data download and account deletion.
    const file = (await must(200, 'GET', '/me/data-export', U)).json;
    check('the data download has the Premium period and the monthly counts', file.subscriptions?.length === 1
      && file.planUsage?.length === 1 && file.planUsage[0].used === 10 && file.subscriptions[0].userId === undefined,
      { subscriptions: file.subscriptions?.length, planUsage: file.planUsage });
    await must(204, 'POST', '/auth/delete-account', U, { currentPassword: PASSWORD });
    const gone = { subscriptions: await prisma.subscription.count({ where: { userId: owner.id } }), usage: await prisma.planUsage.count({ where: { userId: owner.id } }) };
    check('deleting the account deletes its Premium periods and counts', gone.subscriptions === 0 && gone.usage === 0, gone);
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    await prisma.guestSession.deleteMany({ where: { createdAt: { gte: started } } });
    for (const plan of pricesBefore) {
      await prisma.servicePlan.update({ where: { code: plan.code }, data: { priceVnd: plan.priceVnd, active: plan.active } });
    }
    await prisma.discountCode.deleteMany({ where: { createdAt: { gte: started } } });
    const left = {
      accounts: await prisma.user.count(), subscriptions: await prisma.subscription.count(),
      planUsage: await prisma.planUsage.count(), discountCodes: await prisma.discountCode.count(),
    };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch136', generatedAt: new Date().toISOString(),
      database: 'scratch PostgreSQL, every migration applied', emailDelivery: 'dev-log', ml: 'not running',
      note: 'The monthly count is run through the API and straight through SubscriptionsService on PostgreSQL (10 requests at once). The Premium period is written straight into the database: nothing can be bought yet.',
      passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
