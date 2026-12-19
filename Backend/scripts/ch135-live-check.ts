/**
 * Live check of chapter 135 (activity per day for the administrators, A6)
 * against a SCRATCH PostgreSQL database, through a freshly built Backend
 * started with EMAIL_DELIVERY=dev-log and the ML service (a guest plan is made
 * through the API, so the count is added where the real request adds it).
 * Account plans are written straight into the database (an account needs a
 * health profile to plan; the count reads meal_plans either way).
 * It never loads .env: DATABASE_URL must point at a database whose name
 * contains "scratch".
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3135/api/v1 \
 *     OUTPUT_NAME=ch135_live_check.json npx ts-node --transpile-only scripts/ch135-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. Every
 * account of this run (demo.user.*, demo.admin.*) is deleted at the end.
 */
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3135/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };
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
  const plan = async (userId: string) => prisma.mealPlan.create({
    data: {
      id: randomUUID(), userId, startDate: new Date('2026-12-20'), days: 1, mealsPerDay: 3,
      targetDailyCalories: 2000, goal: 'maintain', strategy: 'live-check',
      items: { create: [{ id: randomUUID(), dayIndex: 0, position: 0, slot: 'lunch', recipeId: 38, recipeName: 'live check', targetCalories: 2000 }] },
    },
  });
  const TZ = 'Asia/Ho_Chi_Minh';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const counts = async () => Object.fromEntries((await prisma.dailyCount.findMany({ where: { day: new Date(`${today}T00:00:00Z`) } }))
    .map((row) => [row.metric, row.count]));
  const started = new Date();
  try {
    check('the scratch database starts without daily counts', (await prisma.dailyCount.count()) === 0);
    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'daily_counts' ORDER BY ordinal_position`;
    check('a daily count row has only day, metric and count', columns.map((c) => c.column_name).join() === 'day,metric,count', columns.map((c) => c.column_name));

    // Guests through the API.
    const g1 = (await must(201, 'POST', '/guest/sessions', {})).json.guestToken as string;
    await must(201, 'POST', '/guest/sessions', {});
    check('two new guest trials: guest_sessions of today = 2 (day in APP_TIME_ZONE)', (await counts()).guest_sessions === 2, await counts());
    const guestPlan = await call('POST', '/meal-plans', { guest: g1 }, { days: 1, health: HEALTH });
    check('a guest plan through the API (ML): guest_plans of today = 1', guestPlan.status === 201 && (await counts()).guest_plans === 1,
      { status: guestPlan.status, counts: await counts() });
    await must(204, 'DELETE', '/guest/session', { guest: g1 });
    const gone = await prisma.mealPlan.count({ where: { guestSessionId: { not: null } } });
    check('ending the trial deletes the guest plan, the counts stay', gone === 0 && (await counts()).guest_plans === 1 && (await counts()).guest_sessions === 2,
      { guestPlans: gone, counts: await counts() });
    const burst = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/guest/sessions', {})));
    check('10 trials at the same time: counted 10 (one atomic statement each)', burst.every((r) => r.status === 201) && (await counts()).guest_sessions === 12,
      { statuses: [...new Set(burst.map((r) => r.status))], counts: await counts() });
    const bad = await prisma.$executeRawUnsafe(`INSERT INTO app.daily_counts (day, metric, count) VALUES (CURRENT_DATE, 'session_ids', 1)`)
      .then(() => 'accepted', () => 'refused');
    const negative = await prisma.$executeRawUnsafe(`UPDATE app.daily_counts SET count = -1 WHERE metric = 'guest_plans'`).then(() => 'accepted', () => 'refused');
    check('the CHECKs refuse another metric and a negative count', bad === 'refused' && negative === 'refused', { bad, negative });

    // Accounts.
    const admin = await provision('admin', 1);
    const fresh = await provision('user', 2);
    const old = await provision('user', 3);
    // An account made 3 days ago that signs in today is "returning"; one made today is not.
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    await prisma.user.update({ where: { id: old.id }, data: { createdAt: threeDaysAgo } });
    const A = { bearer: await signIn(admin.email) };
    await signIn(fresh.email);
    const O = { bearer: await signIn(old.email) };
    await signIn(old.email); // twice on one day: still one account
    await plan(old.id);
    await plan(fresh.id);
    await plan(fresh.id);
    const asUser = await call('GET', '/admin/activity', O);
    check('the activity is for administrators only', asUser.status === 403, asUser.status);
    const tooShort = await call('GET', '/admin/activity?days=3', A);
    check('fewer than 7 days is refused', tooShort.status === 400 && tooShort.code === 'validation_failed', tooShort.code);
    const res = (await must(200, 'GET', '/admin/activity?days=7', A)).json;
    const last = res.series.at(-1);
    const oldDay = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(threeDaysAgo);
    check('7 rows, oldest first, ending today in the time zone', res.series.length === 7 && res.to === today && last.day === today
      && res.timeZone === TZ && res.guestCountsSince === today, { from: res.from, to: res.to, timeZone: res.timeZone, since: res.guestCountsSince });
    check('today: 2 new accounts, 1 returning (signed in twice), 3 account plans, 12 trials, 1 guest plan',
      last.registrations === 2 && last.returningAccounts === 1 && last.accountPlans === 3 && last.guestSessions === 12 && last.guestPlans === 1, last);
    check('the account made 3 days ago is counted on its own day', res.series.find((r: any) => r.day === oldDay)?.registrations === 1,
      res.series.find((r: any) => r.day === oldDay));
    const text = JSON.stringify(res);
    check('the response has counts only, no account id or e-mail', ![admin.id, fresh.id, old.id].some((id) => text.includes(id)) && !text.includes('@'));
    const long = (await must(200, 'GET', '/admin/activity?days=180', A)).json;
    check('180 days: 180 rows', long.series.length === 180 && long.loginHistoryDays === 180, { rows: long.series.length, loginHistoryDays: long.loginHistoryDays });
    await must(204, 'POST', '/auth/delete-account', O, { currentPassword: PASSWORD });
    const after = (await must(200, 'GET', '/admin/activity?days=7', A)).json.series.at(-1);
    check('a deleted account and its plans drop out of the counts (stated limit)', after.returningAccounts === 0 && after.accountPlans === 2, after);
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    // Guest sessions and counts of this run (scratch database only).
    await prisma.guestSession.deleteMany({ where: { createdAt: { gte: started } } });
    await prisma.dailyCount.deleteMany({});
    const left = { accounts: await prisma.user.count(), plans: await prisma.mealPlan.count(), guests: await prisma.guestSession.count(), dailyCounts: await prisma.dailyCount.count() };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch135', generatedAt: new Date().toISOString(),
      database: 'scratch PostgreSQL, every migration applied', emailDelivery: 'dev-log', ml: 'running (guest plan through the API)',
      note: 'Guest trials and the guest plan go through the API; account plans are written straight into the database; one account is moved 3 days back to be "returning".',
      passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
