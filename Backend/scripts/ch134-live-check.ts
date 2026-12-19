/**
 * Live check of chapter 134 (feedback on account plans, U17; counts for the
 * administrators, A9) against a SCRATCH PostgreSQL database, through a freshly
 * built Backend started with EMAIL_DELIVERY=dev-log. The ML service is not
 * needed: the plans are written straight into the database (making a plan needs
 * the catalogue); the feedback goes through the API. Extra accounts that only
 * make the counts big enough get their feedback straight in the database too
 * (signing them all in would hit the limit of 10 logins a minute).
 * It never loads .env: DATABASE_URL must point at a database whose name
 * contains "scratch".
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3134/api/v1 \
 *     OUTPUT_NAME=ch134_live_check.json npx ts-node --transpile-only scripts/ch134-live-check.ts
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

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3134/api/v1';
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
  const plan = async (userId: string) => (await prisma.mealPlan.create({
    data: {
      id: randomUUID(), userId, startDate: new Date('2026-12-20'), days: 1, mealsPerDay: 3,
      targetDailyCalories: 2000, goal: 'maintain', strategy: 'live-check',
      items: { create: [{ id: randomUUID(), dayIndex: 0, position: 0, slot: 'lunch', recipeId: 38, recipeName: 'live check', targetCalories: 2000 }] },
    },
  })).id;
  const started = new Date();
  try {
    const before = await prisma.planFeedback.count();
    check('the scratch database starts without feedback', before === 0, before);
    const owner = await provision('user', 1);
    const other = await provision('user', 2);
    const admin = await provision('admin', 3);
    const U = { bearer: await signIn(owner.email) };
    const O = { bearer: await signIn(other.email) };
    const A = { bearer: await signIn(admin.email) };
    const planId = await plan(owner.id);
    const url = `/meal-plans/${planId}/feedback`;

    // U17 through the API.
    check('no feedback at first', (await must(200, 'GET', url, U)).json.feedback === null);
    const saved = await must(200, 'PUT', url, U, { satisfied: false, reasons: ['taste', 'hard_to_cook'] });
    const row = await prisma.planFeedback.findUnique({ where: { mealPlanId: planId } });
    check('reasons are stored in the fixed order, with the owner', saved.json.reasons.join() === 'hard_to_cook,taste'
      && row?.userId === owner.id && row.reasons.join() === 'hard_to_cook,taste', row?.reasons);
    const mixed = await call('PUT', url, U, { satisfied: true, reasons: ['taste'] });
    check('reasons with "satisfied" are refused', mixed.status === 400 && mixed.code === 'feedback_reasons_not_allowed', mixed.code);
    const unknown = await call('PUT', url, U, { satisfied: false, reasons: ['salty'] });
    check('an unknown reason is refused', unknown.status === 400 && unknown.code === 'validation_failed', unknown.code);
    await must(200, 'PUT', url, U, { satisfied: true, reasons: [] });
    check('the answer can be changed (one row per plan)',
      (await prisma.planFeedback.count({ where: { mealPlanId: planId } })) === 1
      && (await must(200, 'GET', url, U)).json.feedback?.satisfied === true);
    const foreign = [await call('GET', url, O), await call('PUT', url, O, { satisfied: true, reasons: [] }), await call('DELETE', url, O)];
    check('another account gets 404 for read, write and delete', foreign.every((r) => r.status === 404), foreign.map((r) => r.status));
    const guest = await must(201, 'POST', '/guest/sessions', {});
    const asGuest = await call('GET', url, { guest: guest.json.guestToken });
    check('a guest gets 403', asGuest.status === 403, asGuest.status);

    // The database itself refuses what the API refuses.
    const direct = async (satisfied: boolean, reasons: string[]) => prisma.$executeRawUnsafe(
      'UPDATE app.plan_feedback SET satisfied = $1, reasons = $2::varchar(16)[] WHERE meal_plan_id = $3::uuid', satisfied, reasons, planId,
    ).then(() => 'accepted', () => 'refused');
    const both = [await direct(true, ['taste']), await direct(false, ['salty'])];
    check('the CHECK refuses reasons with satisfied and unknown reasons', both.every((r) => r === 'refused'), both);

    // A9: counts.
    const asUser = await call('GET', '/admin/plan-feedback', U);
    check('the counts are for administrators only', asUser.status === 403, asUser.status);
    const few = (await must(200, 'GET', '/admin/plan-feedback', A)).json;
    check('one account: nothing is shown', few.accounts === null && few.plans === null && few.satisfied === null, few);
    // 5 more accounts satisfied, 2 not: 6 "suited", 2 "did not suit" -> the pair is hidden.
    const extra: string[] = [];
    for (let n = 0; n < 7; n += 1) extra.push((await provision('user', 10 + n)).id);
    const feedback = async (userId: string, satisfied: boolean, reasons: string[] = []) =>
      prisma.planFeedback.create({ data: { mealPlanId: await plan(userId), userId, satisfied, reasons } });
    for (const id of extra.slice(0, 5)) await feedback(id, true);
    for (const id of extra.slice(5)) await feedback(id, false, ['taste']);
    const pairHidden = (await must(200, 'GET', '/admin/plan-feedback', A)).json;
    check('8 accounts, 2 of them "did not suit": total shown, suited/did not suit hidden together, small reason hidden',
      pairHidden.accounts === 8 && pairHidden.plans === 8 && pairHidden.satisfied === null && pairHidden.notSatisfied === null
      && pairHidden.reasons.find((r: any) => r.key === 'taste').count === null, pairHidden);
    // 3 more "did not suit" with "taste" -> 5 accounts on that side.
    for (let n = 0; n < 3; n += 1) await feedback((await provision('user', 20 + n)).id, false, ['taste', 'portions']);
    const shown = (await must(200, 'GET', '/admin/plan-feedback', A)).json;
    check('5 accounts on each side: both shown; "taste" from 5 accounts shown, "portions" from 3 hidden',
      shown.accounts === 11 && shown.satisfied === 6 && shown.notSatisfied === 5
      && shown.reasons.find((r: any) => r.key === 'taste').count === 5 && shown.reasons.find((r: any) => r.key === 'portions').count === null,
      { accounts: shown.accounts, satisfied: shown.satisfied, notSatisfied: shown.notSatisfied, accountPlans: shown.accountPlans });
    check('the response has counts only, no account id', !JSON.stringify(shown).includes(owner.id) && !extra.some((id) => JSON.stringify(shown).includes(id)));

    // Data download, deleting a plan, deleting the account.
    const file = await must(200, 'GET', '/me/data-export', U);
    check('the data download has the feedback, linked to the plan', file.json.planFeedback?.length === 1
      && file.json.planFeedback[0].mealPlanId === planId && file.json.planFeedback[0].userId === undefined, file.json.planFeedback);
    const second = await plan(owner.id);
    await must(200, 'PUT', `/meal-plans/${second}/feedback`, U, { satisfied: false, reasons: [] });
    await must(204, 'DELETE', `/meal-plans/${second}`, U);
    check('deleting a plan deletes its feedback', (await prisma.planFeedback.count({ where: { mealPlanId: second } })) === 0);
    await must(204, 'DELETE', url, U);
    check('the owner can remove the answer', (await must(200, 'GET', url, U)).json.feedback === null);
    await must(200, 'PUT', url, U, { satisfied: true, reasons: [] });
    await must(204, 'POST', '/auth/delete-account', U, { currentPassword: PASSWORD });
    check('deleting the account deletes its feedback', (await prisma.planFeedback.count({ where: { userId: owner.id } })) === 0);
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    // The one guest session of this run (scratch database only).
    await prisma.guestSession.deleteMany({ where: { createdAt: { gte: started } } });
    const left = { accounts: await prisma.user.count(), plans: await prisma.mealPlan.count(), feedback: await prisma.planFeedback.count() };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch134', generatedAt: new Date().toISOString(),
      database: 'scratch PostgreSQL, every migration applied', emailDelivery: 'dev-log',
      note: 'Plans written straight into the database (the ML catalogue is not running); feedback of the 2 signed-in accounts goes through the API, that of the extra accounts for the counts straight into the database.',
      passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
