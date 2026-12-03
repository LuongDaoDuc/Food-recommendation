/**
 * Live run of chapter 43 (devices + self-service account deletion) on the
 * real PostgreSQL database, against a Backend started normally:
 *
 *   (Backend)  npm run build
 *   (Backend)  PORT=3100 NODE_ENV=development EMAIL_DELIVERY=dev-log node dist/main.js
 *   (Backend)  npx ts-node --transpile-only scripts/account-devices-demo.ts
 *
 * Only demo accounts (demo.user.<run>@example.com, random passwords never
 * written out) are created; they are deleted by the API under test or at the
 * end. Writes Report/report_assets/account_devices_live_ch43.json.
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
const OUT = join(__dirname, '..', '..', 'Report', 'report_assets', process.env.OUTPUT_NAME ?? 'account_devices_live_ch43.json');
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}@example.com`;
const OTHER_EMAIL = `demo.user.${RUN}.other@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const OTHER_PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const UA = {
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  safariIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
};
const steps: Array<Record<string, unknown>> = [];
const round = (x: number) => Math.round(x * 10) / 10;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function call(
  step: string,
  method: string,
  path: string,
  options: { body?: unknown; token?: string; ua?: string } = {},
) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.ua) headers['User-Agent'] = options.ua;
  const t0 = performance.now();
  const res = await fetch(BASE + path, {
    method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const ms = round(performance.now() - t0);
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  steps.push({ step, request: `${method} /api/v1${path.replace(/[0-9a-f-]{36}/gi, ':id')}`, status: res.status, ms,
    code: json?.error?.code ?? null });
  console.log(step, res.status, `${ms} ms`, json?.error?.code ?? '');
  return { status: res.status, json, setCookie: res.headers.get('set-cookie') };
}

const sid = (refreshToken: string) => refreshToken.split('.')[0];

async function main() {
  const prisma = createPrismaClient();
  const startedAt = new Date();
  const out: Record<string, unknown> = { generatedAt: startedAt.toISOString(), base: BASE };
  const auditIds = new Set<string>();
  let otherId: string | null = null;
  try {
    const hash = (p: string) => argon2.hash(p, { type: argon2.argon2id });
    const account = await provisionAccount(prisma, hash, { email: EMAIL, password: PASSWORD, role: 'user' });
    const other = await provisionAccount(prisma, hash, { email: OTHER_EMAIL, password: OTHER_PASSWORD, role: 'user' });
    otherId = other.id;

    // Data that must disappear with the account.
    await prisma.userProfile.create({ data: { userId: account.id, cuisines: ['italian'] } });
    await prisma.healthProfile.create({
      data: {
        userId: account.id, gender: 'male', age: 30, heightCm: 175, weightKg: 70, activityLevel: 'moderate',
        goal: 'maintain', bmi: 22.9, bmiCategory: 'normal', bodyFatPercentage: 18, bodyFatCategory: 'normal',
        bmrKcal: 1650, tdeeKcal: 2550, targetDailyCalories: 2550,
      },
    });
    await prisma.recipeRating.create({ data: { id: randomUUID(), userId: account.id, recipeId: 38, rating: 5 } });
    await prisma.mealPlan.create({
      data: {
        id: randomUUID(), userId: account.id, startDate: new Date('2026-11-26'), days: 1, mealsPerDay: 3,
        targetDailyCalories: 2000, goal: 'maintain', strategy: 'demo', items: {
          create: [{
            id: randomUUID(), dayIndex: 0, position: 0, slot: 'lunch', recipeId: 38,
            recipeName: 'demo item', targetCalories: 2000,
          }],
        },
      },
    });

    // ---- 1. Three devices --------------------------------------------------
    const a = (await call('login (Chrome · Windows)', 'POST', '/auth/login',
      { body: { email: EMAIL, password: PASSWORD }, ua: UA.chromeWindows })).json;
    const b = (await call('login (Firefox · Linux)', 'POST', '/auth/login',
      { body: { email: EMAIL, password: PASSWORD }, ua: UA.firefoxLinux })).json;
    const c = (await call('login (Safari · iOS)', 'POST', '/auth/login',
      { body: { email: EMAIL, password: PASSWORD }, ua: UA.safariIos })).json;
    const o = (await call('login other demo user', 'POST', '/auth/login',
      { body: { email: OTHER_EMAIL, password: OTHER_PASSWORD }, ua: UA.chromeWindows })).json;

    const list = await call('GET /auth/sessions (from Chrome)', 'GET', '/auth/sessions', { token: a.accessToken });
    out.sessionList = {
      count: list.json.items.length,
      labels: list.json.items.map((i: any) => i.deviceLabel).sort(),
      currentIsCaller: list.json.items.filter((i: any) => i.current).map((i: any) => i.id).join() === sid(a.refreshToken),
      keys: Object.keys(list.json.items[0]).sort(),
      containsOtherUsersSession: list.json.items.some((i: any) => i.id === sid(o.refreshToken)),
    };
    const stored = await prisma.session.findMany({
      where: { userId: account.id }, select: { deviceLabel: true },
    });
    out.storedDeviceLabels = stored.map((s) => s.deviceLabel).sort();
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'auth' AND table_name = 'sessions' ORDER BY ordinal_position`;
    out.sessionColumns = columns.map((r) => r.column_name);

    const times: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      await fetch(`${BASE}/auth/sessions`, { headers: { Authorization: `Bearer ${a.accessToken}`, Connection: 'close' } });
      times.push(performance.now() - t0);
    }
    out.listLatencyMs = { n: 20, median: round(median(times)), max: round(Math.max(...times)) };

    // ---- 2. Sign out one device -------------------------------------------
    await call('GET /auth/me (Firefox) before', 'GET', '/auth/me', { token: b.accessToken });
    const revokeOne = await call('DELETE /auth/sessions/:firefox', 'DELETE', `/auth/sessions/${sid(b.refreshToken)}`,
      { token: a.accessToken });
    const meB = await call('GET /auth/me (Firefox) right after', 'GET', '/auth/me', { token: b.accessToken });
    const refreshB = await call('refresh (Firefox) after', 'POST', '/auth/refresh', { body: { refreshToken: b.refreshToken } });
    const own = await call('DELETE /auth/sessions/:current', 'DELETE', `/auth/sessions/${sid(a.refreshToken)}`,
      { token: a.accessToken });
    const foreign = await call('DELETE /auth/sessions/:other-user', 'DELETE', `/auth/sessions/${sid(o.refreshToken)}`,
      { token: a.accessToken });
    const unknown = await call('DELETE /auth/sessions/:unknown', 'DELETE', `/auth/sessions/${randomUUID()}`,
      { token: a.accessToken });
    const again = await call('DELETE /auth/sessions/:firefox again', 'DELETE', `/auth/sessions/${sid(b.refreshToken)}`,
      { token: a.accessToken });
    const otherStillOk = await call('GET /auth/me (other user) still works', 'GET', '/auth/me', { token: o.accessToken });
    const firefoxRow = await prisma.session.findUnique({
      where: { id: sid(b.refreshToken) }, select: { revokeReason: true },
    });
    out.revokeOne = {
      status: revokeOne.status,
      revokedAccessToken: meB.status,
      revokedRefresh: refreshB.status,
      revokeReason: firefoxRow?.revokeReason,
      currentSession: [own.status, own.json?.error?.code],
      otherUsersSession: [foreign.status, foreign.json?.error?.code],
      unknownSession: [unknown.status, unknown.json?.error?.code],
      alreadyRevoked: [again.status, again.json?.error?.code],
      otherUserUnaffected: otherStillOk.status,
    };

    // ---- 3. Sign out every other device -----------------------------------
    const others = await call('POST /auth/sessions/revoke-others', 'POST', '/auth/sessions/revoke-others',
      { token: a.accessToken });
    const meC = await call('GET /auth/me (Safari) after', 'GET', '/auth/me', { token: c.accessToken });
    const meA = await call('GET /auth/me (Chrome, current) after', 'GET', '/auth/me', { token: a.accessToken });
    const after = await call('GET /auth/sessions after', 'GET', '/auth/sessions', { token: a.accessToken });
    out.revokeOthers = {
      status: others.status, body: others.json, revokedDevice: meC.status, currentDevice: meA.status,
      remaining: after.json.items.length,
    };

    // ---- 4. Delete the account --------------------------------------------
    const forgot = await call('POST /auth/forgot-password (creates outbox + token rows)', 'POST', '/auth/forgot-password',
      { body: { email: EMAIL } });
    const before = await counts(prisma, account.id);
    const userAudit = await prisma.auditEvent.findMany({
      where: { OR: [{ actorUserId: account.id }, { targetUserId: account.id }] }, select: { id: true },
    });
    userAudit.forEach((e) => auditIds.add(e.id));
    const noBody = await call('POST /auth/delete-account (no password)', 'POST', '/auth/delete-account',
      { token: a.accessToken, body: {} });
    const wrong = await call('POST /auth/delete-account (wrong password)', 'POST', '/auth/delete-account',
      { token: a.accessToken, body: { currentPassword: 'definitely-not-the-password' } });
    const stillThere = await prisma.user.count({ where: { id: account.id } });
    const del = await call('POST /auth/delete-account', 'POST', '/auth/delete-account',
      { token: a.accessToken, body: { currentPassword: PASSWORD } });
    const meAfter = await call('GET /auth/me after deletion', 'GET', '/auth/me', { token: a.accessToken });
    const loginAfter = await call('login after deletion', 'POST', '/auth/login',
      { body: { email: EMAIL, password: PASSWORD }, ua: UA.chromeWindows });
    const afterCounts = await counts(prisma, account.id);
    const keptAudit = await prisma.auditEvent.findMany({
      where: { id: { in: [...auditIds] } }, select: { actorUserId: true, targetUserId: true, sessionId: true },
    });
    const deletedEvent = await prisma.auditEvent.findFirst({
      where: { eventType: 'auth.account_deleted', occurredAt: { gte: startedAt } },
      orderBy: { occurredAt: 'desc' },
      select: { id: true, actorUserId: true, targetUserId: true, sessionId: true, metadata: true },
    });
    if (deletedEvent) auditIds.add(deletedEvent.id);
    const failedEvent = await prisma.auditEvent.findFirst({
      where: { eventType: 'auth.account_delete', outcome: 'failure', occurredAt: { gte: startedAt } },
      select: { id: true },
    });
    if (failedEvent) auditIds.add(failedEvent.id);
    out.deleteAccount = {
      forgotPasswordStatus: forgot.status,
      missingPassword: [noBody.status, noBody.json?.error?.code],
      wrongPassword: [wrong.status, wrong.json?.error?.code, { userStillExists: stillThere === 1 }],
      status: del.status,
      cookieCleared: /frs_refresh=;/.test(del.setCookie ?? '') && /Max-Age=0/i.test(del.setCookie ?? ''),
      accessTokenAfter: meAfter.status,
      loginAfter: [loginAfter.status, loginAfter.json?.error?.code],
      rowsBefore: before,
      rowsAfter: afterCounts,
      auditRowsOfUserKept: { before: userAudit.length, after: keptAudit.length },
      auditRowsStillLinked: keptAudit.filter((e) => e.actorUserId || e.targetUserId).length,
      deletionEvent: deletedEvent && {
        actorUserId: deletedEvent.actorUserId, targetUserId: deletedEvent.targetUserId,
        sessionId: deletedEvent.sessionId, metadata: deletedEvent.metadata,
        containsUserId: JSON.stringify(deletedEvent.metadata).includes(account.id),
      },
    };
    out.steps = steps;
  } finally {
    // Demo rows only: the other demo user and audit rows created by this run.
    if (otherId) {
      const otherAudit = await prisma.auditEvent.findMany({
        where: { OR: [{ actorUserId: otherId }, { targetUserId: otherId }] }, select: { id: true },
      });
      otherAudit.forEach((e) => auditIds.add(e.id));
    }
    await prisma.auditEvent.deleteMany({ where: { id: { in: [...auditIds] } } });
    await prisma.user.deleteMany({
      where: { emailNormalized: { in: [EMAIL, OTHER_EMAIL] } },
    });
    await prisma.$disconnect();
  }
  writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  console.log(`wrote ${OUT}`);
}

async function counts(prisma: PrismaClient, userId: string) {
  const [users, sessions, profiles, health, ratings, mealPlans, outbox, verifyTokens, resetTokens] = await Promise.all([
    prisma.user.count({ where: { id: userId } }),
    prisma.session.count({ where: { userId } }),
    prisma.userProfile.count({ where: { userId } }),
    prisma.healthProfile.count({ where: { userId } }),
    prisma.recipeRating.count({ where: { userId } }),
    prisma.mealPlan.count({ where: { userId } }),
    prisma.emailOutbox.count({ where: { userId } }),
    prisma.emailVerificationToken.count({ where: { userId } }),
    prisma.passwordResetToken.count({ where: { userId } }),
  ]);
  return { users, sessions, profiles, health, ratings, mealPlans, outbox, verifyTokens, resetTokens };
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
