// @ts-nocheck -- Historical (ch.163): Free accounts can no longer turn sponsored suggestions off; the switch, its route
// and the sponsored_opt_outs table were removed, so this record of an earlier live check no longer runs.
/**
 * Live check of chapter 157 (sponsored suggestions on by default for Free accounts, with a switch to turn them off)
 * against the REAL database, through the running Backend (PORT=3100, EMAIL_DELIVERY=dev-log). The user ran
 * migration 20261227090000_sponsored_default_on first.
 *
 * Part 1 only reads: running campaigns and products today, Free/Premium accounts, health profiles, opt-out rows.
 * Part 2 makes ONE demo.user.* account (deleted at the end), writes an empty 1-day meal plan straight into the
 * database (its estimates need no ML) and checks the block is shown by default, hidden when turned off, shown again.
 * It never posts a view or click, so the sponsors' counts are untouched. It never prints DATABASE_URL.
 *
 *   SMOKE_BASE_URL=http://127.0.0.1:3100/api/v1 OUTPUT_NAME=ch157_live_check.json \
 *     npx ts-node --transpile-only scripts/ch157-live-check.ts
 */
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { config } from 'dotenv';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { activeSubscription } from '../src/subscriptions/subscriptions';

// The same <repo>/.env as the Backend (never printed).
config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

type Who = { bearer?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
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
  const now = new Date();
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const emails: string[] = [];
  let database: Record<string, unknown> = {};
  try {
    // Part 1: read only.
    const running = await prisma.sponsorCampaign.findMany({
      where: { disabledAt: null, startsOn: { lte: today }, endsOn: { gte: today }, sponsor: { active: true } },
      select: { productIds: true },
    });
    const productIds = [...new Set(running.flatMap((c) => c.productIds))];
    const activeProducts = await prisma.sponsoredProduct.count({ where: { id: { in: productIds }, active: true } });
    const users = await prisma.user.findMany({ where: { role: 'user' }, select: { id: true, emailNormalized: true } });
    const premiumIds = new Set((await prisma.subscription.findMany({ where: activeSubscription(now), select: { userId: true } })).map((s) => s.userId));
    const free = users.filter((u) => !premiumIds.has(u.id));
    const withHealth = new Set((await prisma.healthProfile.findMany({ where: { userId: { in: free.map((u) => u.id) } }, select: { userId: true } })).map((h) => h.userId));
    const optOuts = await prisma.sponsoredOptOut.count();
    const seed = (e: string) => e.startsWith('demo.user.seed.');
    database = {
      runningCampaigns: running.length, activeProductsInRunningCampaigns: activeProducts,
      userAccounts: users.length, premiumNow: users.length - free.length, free: free.length,
      freeWithHealthProfile: withHealth.size, optOutRows: optOuts,
      freeNotSeed: free.filter((u) => !seed(u.emailNormalized)).length,
      freeNotSeedWithHealthProfile: free.filter((u) => !seed(u.emailNormalized) && withHealth.has(u.id)).length,
      oldOptInTable: (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'app' AND table_name = 'sponsored_opt_ins'`)[0].n,
    };
    check('the migration dropped sponsored_opt_ins and starts with no opt-out rows', database.oldOptInTable === 0 && optOuts === 0, { optOuts });
    check('at least one campaign is running today with active products', running.length > 0 && activeProducts > 0, { campaigns: running.length, activeProducts });

    // Part 2: one demo account through the running Backend.
    const email = `demo.user.ch157${RUN}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: 'user' } as Parameters<typeof provisionAccount>[2]);
    const id = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id;
    const F = { bearer: (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string };
    const first = (await must(200, 'GET', '/sponsored/settings', F)).json;
    check('a new Free account has sponsored suggestions on', first.enabled === true && first.disabledAt === null && first.tier === 'free', first);
    const planId = randomUUID();
    await prisma.mealPlan.create({
      data: {
        id: planId, userId: id, startDate: today, days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'maintain', strategy: 'live_check',
        preferenceFilters: { dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], conditions: [] },
      },
    });
    const noHealth = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('without a health profile nothing is shown (no upper limit can be checked)', noHealth.status === 'none', noHealth.status);
    await must(200, 'PUT', '/me/health-profile', F, { gender: 'female', age: 40, heightCm: 160, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' });
    const shown = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('with a health profile the block is shown by default (1–3 products)', shown.status === 'shown' && shown.items.length >= 1 && shown.items.length <= 3,
      { status: shown.status, items: shown.items.length });
    const off = (await must(200, 'PUT', '/sponsored/settings', F, { enabled: false })).json;
    const row = await prisma.sponsoredOptOut.count({ where: { userId: id } });
    const outEvents = await prisma.auditEvent.count({ where: { actorUserId: id, eventType: 'sponsored.opt_out' } });
    check('turning it off stores one opt-out row and one audit event', off.enabled === false && typeof off.disabledAt === 'string' && row === 1 && outEvents === 1, { row, outEvents });
    const hidden = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('while off, the block is not shown', hidden.status === 'off', hidden.status);
    const exported = (await must(200, 'GET', '/me/data-export', F)).json;
    check('the data download says the suggestions are off', exported?.sponsoredSuggestions?.enabled === false, exported?.sponsoredSuggestions);
    const on = (await must(200, 'PUT', '/sponsored/settings', F, { enabled: true })).json;
    const rowAfter = await prisma.sponsoredOptOut.count({ where: { userId: id } });
    const inEvents = await prisma.auditEvent.count({ where: { actorUserId: id, eventType: 'sponsored.opt_in' } });
    check('turning it on again removes the row and is audited', on.enabled === true && on.disabledAt === null && rowAfter === 0 && inEvents === 1, { rowAfter, inEvents });
    const again = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('the block is shown again', again.status === 'shown', again.status);
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    const left = { demoAccountsOfThisRun: await prisma.user.count({ where: { emailNormalized: { in: emails } } }), optOutRows: await prisma.sponsoredOptOut.count() };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch157', generatedAt: new Date().toISOString(),
      database: 'real PostgreSQL after migration 20261227090000_sponsored_default_on (read-only counts; one demo.user.* account made and deleted)',
      emailDelivery: 'dev-log', ml: 'not running',
      note: 'The meal plan is written straight into the database without dishes, so its estimates need no ML. No view or click is posted.',
      counts: database, passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'counts', JSON.stringify(database), 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
