/**
 * Live run of chapter 35 on the real PostgreSQL database, against a Backend
 * on PORT=3100 started with NODE_ENV=development EMAIL_DELIVERY=dev-log whose
 * stdout is written to SERVER_LOG (the reset token is read from that log).
 *
 * Part 1 describes chapter 35 only: since chapter 82 login never moves guest
 * data, so rerunning this script no longer gives the chapter 35 result.
 *
 *   1. Guest -> User: login with X-Guest-Token moves meal plans, copies
 *      preferences, deletes the guest session; an expired guest within the
 *      retention period is still claimed; beyond it, nothing is claimed and
 *      the retention purge deletes the session and its plans.
 *   2. Forgot / reset password (with a locked account).
 *   3. Change password.
 *
 * Guest meal plans are inserted directly in app.meal_plans (the ML service
 * is not needed for this chapter; the plan content is irrelevant to the
 * ownership transfer). Demo rows (demo.user.<run>, the guest sessions created
 * here) are deleted at the end. Passwords are random and never written out.
 * Writes Report/report_assets/password_guest_flow_live_ch35.json.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { GuestSessionService } from '../src/auth/guest-session.service';
import { PrismaService } from '../src/prisma/prisma.service';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const SERVER_LOG = process.env.SERVER_LOG as string;
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}@example.com`;
const PW1 = `${randomBytes(18).toString('base64url')}-1`;
const PW2 = `${randomBytes(18).toString('base64url')}-1`;
const PW3 = `${randomBytes(18).toString('base64url')}-1`;
const steps: Array<Record<string, unknown>> = [];
const guestIds: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  steps.push({ step, request: `${method} /api/v1${path}`, status: res.status, ms, code: json?.error?.code ?? null });
  console.log(step, res.status, `${ms} ms`, json?.error?.code ?? '');
  return { status: res.status, json };
}

function resetTokensFromLog(): string[] {
  return readFileSync(SERVER_LOG, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.includes('[DEV ONLY') && l.includes('Password reset') && l.includes(EMAIL))
    .map((l) => /"token":"([A-Za-z0-9_-]{43})"/.exec(l)?.[1])
    .filter((t): t is string => typeof t === 'string');
}

async function guestWithPlans(prisma: PrismaClient, step: string, plans: number, preferences: object) {
  const r = await call(step, 'POST', '/guest/sessions');
  const token = r.json.guestToken as string;
  const id = token.split('.')[0];
  guestIds.push(id);
  await prisma.guestSession.update({ where: { id }, data: { preferences: preferences as never } });
  for (let i = 0; i < plans; i += 1) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "app"."meal_plans" ("id","guest_session_id","start_date","days","meals_per_day","target_daily_calories","goal","strategy")
       VALUES ('${randomUUID()}', '${id}', CURRENT_DATE, 1, 3, 2000, 'custom', 'test')`,
    );
  }
  return { token, id };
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
    prisma.mealPlan.deleteMany({ where: { userId: { in: ids } } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return { guestSessions: g.count, users: ids.length };
}

async function main() {
  if (!SERVER_LOG) throw new Error('Set SERVER_LOG to the Backend stdout file.');
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  try {
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PW1, role: 'user' });
    const userId = user.id as string;
    const prefs = { cuisines: ['italian'], excludedIngredients: ['peanut'], maxCookMinutes: 30 };

    // ---- 1. Guest -> User ---------------------------------------------------
    const g1 = await guestWithPlans(prisma, 'guest #1 POST /guest/sessions (+2 plans in DB)', 2, prefs);
    const login1 = await call('login with X-Guest-Token (active guest)', 'POST', '/auth/login',
      { guest: g1.token, body: { email: EMAIL, password: PW1 } });
    out.claimActive = {
      guestClaim: login1.json?.guestClaim ?? null,
      plansNowOwnedByUser: await prisma.mealPlan.count({ where: { userId } }),
      plansStillOnGuest: await prisma.mealPlan.count({ where: { guestSessionId: g1.id } }),
      guestRowExists: (await prisma.guestSession.count({ where: { id: g1.id } })) === 1,
      profileCopied: await prisma.userProfile.findUnique({
        where: { userId },
        select: { cuisines: true, excludedIngredients: true, maxCookMinutes: true },
      }),
    };
    await call('guest #1 token after claim GET /guest/session', 'GET', '/guest/session', { guest: g1.token });
    const relogin = await call('login again with the same (claimed) guest token', 'POST', '/auth/login',
      { guest: g1.token, body: { email: EMAIL, password: PW1 } });
    out.reclaim = { guestClaimPresent: relogin.json?.guestClaim !== undefined };

    const g2 = await guestWithPlans(prisma, 'guest #2 (+1 plan), expired 10 days ago', 1, { cuisines: ['thai'] });
    await prisma.$executeRawUnsafe(
      `UPDATE "app"."guest_sessions" SET "created_at" = now() - interval '17 days', "expires_at" = now() - interval '10 days' WHERE "id" = '${g2.id}'`,
    );
    await call('expired guest #2 GET /meal-plans', 'GET', '/meal-plans', { guest: g2.token });
    const login2 = await call('login with expired guest #2 (within 30-day retention)', 'POST', '/auth/login',
      { guest: g2.token, body: { email: EMAIL, password: PW1 } });
    const profileAfter = await prisma.userProfile.findUnique({ where: { userId }, select: { cuisines: true } });
    out.claimExpiredWithinRetention = {
      guestClaim: login2.json?.guestClaim ?? null,
      existingProfileKept: JSON.stringify(profileAfter?.cuisines) === JSON.stringify(['italian']),
    };

    const g3 = await guestWithPlans(prisma, 'guest #3 (+1 plan), expired 31 days ago', 1, {});
    await prisma.$executeRawUnsafe(
      `UPDATE "app"."guest_sessions" SET "created_at" = now() - interval '38 days', "expires_at" = now() - interval '31 days' WHERE "id" = '${g3.id}'`,
    );
    const login3 = await call('login with guest #3 (beyond retention)', 'POST', '/auth/login',
      { guest: g3.token, body: { email: EMAIL, password: PW1 } });
    const plansBeforePurge = await prisma.mealPlan.count({ where: { guestSessionId: g3.id } });
    const purged = await new GuestSessionService(prisma as unknown as PrismaService).purgeExpired(30);
    out.beyondRetention = {
      loginStatus: login3.status,
      guestClaimPresent: login3.json?.guestClaim !== undefined,
      plansBeforePurge,
      purgeDeletedSessions: purged,
      guest3RowAfterPurge: await prisma.guestSession.count({ where: { id: g3.id } }),
      guest3PlansAfterPurge: await prisma.mealPlan.count({ where: { guestSessionId: g3.id } }),
    };
    out.userPlansAfterClaims = await prisma.mealPlan.count({ where: { userId } });

    // ---- 2. Forgot / reset password ----------------------------------------
    console.log('waiting 61 s for the per-minute login limit window...');
    await sleep(61_000);
    const oldLogin = await call('login (session to be revoked by reset)', 'POST', '/auth/login', { body: { email: EMAIL, password: PW1 } });
    for (let i = 1; i <= 5; i += 1) {
      await call(`wrong password #${i}`, 'POST', '/auth/login', { body: { email: EMAIL, password: 'wrong-password-123' } });
    }
    await call('login with correct password while locked', 'POST', '/auth/login', { body: { email: EMAIL, password: PW1 } });
    const locked = await prisma.user.findUnique({ where: { id: userId }, select: { lockedUntil: true } });
    out.lockedBeforeReset = locked?.lockedUntil !== null;

    await call('forgot-password', 'POST', '/auth/forgot-password', { body: { email: EMAIL } });
    await call('forgot-password again within 60 s', 'POST', '/auth/forgot-password', { body: { email: EMAIL } });
    await call('forgot-password unknown address', 'POST', '/auth/forgot-password', { body: { email: `nobody.${RUN}@example.com` } });
    await sleep(500);
    const tokens = resetTokensFromLog();
    out.resetTokensInLog = tokens.length;
    const resetRow = await prisma.passwordResetToken.findFirst({
      where: { userId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, expiresAt: true },
    });
    out.resetTokenTtlMinutes = resetRow ? (resetRow.expiresAt.getTime() - resetRow.createdAt.getTime()) / 60_000 : null;

    await call('reset-password with a short password', 'POST', '/auth/reset-password', { body: { token: tokens[0], newPassword: 'short' } });
    await call('reset-password', 'POST', '/auth/reset-password', { body: { token: tokens[0], newPassword: PW2 } });
    await call('reset-password reusing the token', 'POST', '/auth/reset-password', { body: { token: tokens[0], newPassword: PW3 } });
    await call('old access token GET /auth/me', 'GET', '/auth/me', { bearer: oldLogin.json.accessToken });
    await call('old refresh token POST /auth/refresh', 'POST', '/auth/refresh', { body: { refreshToken: oldLogin.json.refreshToken } });
    await call('login with old password', 'POST', '/auth/login', { body: { email: EMAIL, password: PW1 } });
    const afterReset = await call('login with new password (lock cleared)', 'POST', '/auth/login', { body: { email: EMAIL, password: PW2 } });

    // ---- 3. Change password -------------------------------------------------
    const bearer = afterReset.json.accessToken as string;
    await call('change-password with wrong current password', 'POST', '/auth/change-password',
      { bearer, body: { currentPassword: 'wrong-password-123', newPassword: PW3 } });
    await call('change-password same as current', 'POST', '/auth/change-password',
      { bearer, body: { currentPassword: PW2, newPassword: PW2 } });
    await call('change-password without token', 'POST', '/auth/change-password',
      { body: { currentPassword: PW2, newPassword: PW3 } });
    await call('change-password', 'POST', '/auth/change-password', { bearer, body: { currentPassword: PW2, newPassword: PW3 } });
    await call('same access token GET /auth/me after change', 'GET', '/auth/me', { bearer });
    await call('refresh after change', 'POST', '/auth/refresh', { body: { refreshToken: afterReset.json.refreshToken } });
    console.log('waiting 61 s for the per-minute login limit window...');
    await sleep(61_000);
    await call('login with new password after change', 'POST', '/auth/login', { body: { email: EMAIL, password: PW3 } });

    // ---- Database state of the demo account --------------------------------
    const sessions = await prisma.session.groupBy({ by: ['revokeReason'], where: { userId }, _count: { _all: true } });
    out.sessionsByRevokeReason = Object.fromEntries(sessions.map((s) => [s.revokeReason ?? 'active', s._count._all]));
    const resetTokens = await prisma.passwordResetToken.findMany({ where: { userId }, select: { consumedAt: true, revokedAt: true } });
    out.passwordResetTokens = {
      total: resetTokens.length,
      consumed: resetTokens.filter((t) => t.consumedAt).length,
      revoked: resetTokens.filter((t) => t.revokedAt).length,
    };
    const audits = await prisma.auditEvent.groupBy({
      by: ['eventType', 'outcome'], where: { OR: [{ targetUserId: userId }, { actorUserId: userId }] }, _count: { _all: true },
    });
    out.auditEvents = audits.map((a) => ({ eventType: a.eventType, outcome: a.outcome, count: a._count._all }))
      .sort((a, b) => a.eventType.localeCompare(b.eventType) || a.outcome.localeCompare(b.outcome));
    const finalUser = await prisma.user.findUnique({ where: { id: userId }, select: { authVersion: true, lockedUntil: true } });
    out.finalUser = { authVersion: finalUser?.authVersion, locked: finalUser?.lockedUntil !== null && finalUser!.lockedUntil! > new Date() };

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'password_guest_flow_live_ch35.json');
    writeFileSync(file, JSON.stringify({ generatedUtc: new Date().toISOString(), baseUrl: BASE,
      notes: 'Guest meal plans inserted directly in app.meal_plans (ML service not running); demo rows deleted afterwards.',
      steps, ...out }, null, 2), 'utf8');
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
