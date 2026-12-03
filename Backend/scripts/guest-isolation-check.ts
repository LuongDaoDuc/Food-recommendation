/**
 * Chapter 82, on the real PostgreSQL and a running Backend: signing in with a
 * valid X-Guest-Token must not move the trial's meal plans or preferences.
 * Run it against the old and the new build (no ML needed; the one plan row is
 * inserted directly, its content does not matter for ownership):
 *
 *   SMOKE_BASE_URL=http://127.0.0.1:3101/api/v1 CHECK_TAG=before_ch82 npx ts-node scripts/guest-isolation-check.ts
 *
 * Writes Report/report_assets/guest_isolation_<CHECK_TAG>.json. Only this run's
 * demo.user.<run> account and guest session are used, and both are deleted.
 * The password is random and never written out.
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL;
const TAG = process.env.CHECK_TAG;
const email = `demo.user.${Date.now().toString(36)}@example.com`;
const password = `${randomBytes(18).toString('base64url')}-1`;

async function call(method: string, path: string, opts: { body?: unknown; bearer?: string; guest?: string } = {}) {
  const headers: Record<string, string> = { Connection: 'close' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.guest) headers['X-Guest-Token'] = opts.guest;
  const res = await fetch(BASE + path, {
    method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function main() {
  if (!BASE || !TAG || !/^[a-z0-9_]+$/.test(TAG)) throw new Error('Set SMOKE_BASE_URL and CHECK_TAG.');
  const prisma = createPrismaClient();
  let userId: string | undefined;
  let guestId: string | undefined;
  const out: Record<string, unknown> = { tag: TAG, measuredAt: new Date().toISOString() };
  try {
    const account = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email, password, role: 'user' });
    userId = account.id as string;
    const started = await call('POST', '/guest/sessions');
    if (started.status !== 201) throw new Error(`guest session: HTTP ${started.status}`);
    const guest = started.json.guestToken as string;
    guestId = guest.split('.')[0];
    const planId = randomUUID();
    await prisma.guestSession.update({
      where: { id: guestId }, data: { preferences: { cuisines: ['italian'], excludedIngredients: ['peanut'] } },
    });
    await prisma.$executeRaw`
      INSERT INTO "app"."meal_plans"
        ("id","guest_session_id","start_date","days","meals_per_day","target_daily_calories","goal","strategy")
      VALUES (${planId}::uuid, ${guestId}::uuid, CURRENT_DATE, 1, 3, 2000, 'custom', 'test')`;

    const login = await call('POST', '/auth/login', { guest, body: { email, password } });
    if (login.status !== 200) throw new Error(`login: HTTP ${login.status}`);
    const bearer = login.json.accessToken as string;
    const asUser = await call('GET', '/meal-plans', { bearer });
    const asGuest = await call('GET', '/meal-plans', { guest });
    const plan = await prisma.mealPlan.findUnique({
      where: { id: planId }, select: { userId: true, guestSessionId: true },
    });
    Object.assign(out, {
      login: { status: login.status, guestClaim: login.json.guestClaim ?? null },
      account: {
        listStatus: asUser.status,
        plansListed: asUser.json?.total ?? null,
        opensTrialPlanStatus: (await call('GET', `/meal-plans/${planId}`, { bearer })).status,
        preferencesRowInDb: (await prisma.userProfile.count({ where: { userId } })) === 1,
      },
      trial: {
        rowInDb: (await prisma.guestSession.count({ where: { id: guestId } })) === 1,
        listStatus: asGuest.status,
        plansListed: asGuest.json?.total ?? null,
      },
      planOwnerInDb: plan?.userId === userId ? 'account' : plan?.guestSessionId === guestId ? 'trial' : 'other',
      auditEvents: (await prisma.auditEvent.findMany({
        where: { targetUserId: userId }, select: { eventType: true }, orderBy: { occurredAt: 'asc' },
      })).map((e) => e.eventType),
    });
  } finally {
    const guestSessions = guestId ? (await prisma.guestSession.deleteMany({ where: { id: guestId } })).count : 0;
    let left = 0;
    if (userId) {
      await prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: userId }, { actorUserId: userId }] } });
      await prisma.mealPlan.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: userId, emailNormalized: email } });
      left = await prisma.user.count({ where: { id: userId } });
    }
    out.cleanup = { guestSessionsDeleted: guestSessions, demoAccountsLeft: left };
    await prisma.$disconnect();
  }
  writeFileSync(join(__dirname, '..', '..', 'Report', 'report_assets', `guest_isolation_${TAG}.json`),
    `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 1));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
