/**
 * Live end-to-end run of the account flows on the real PostgreSQL database
 * (report chapter 29). Needs a Backend started with EMAIL_DELIVERY=dev-log
 * whose stdout is written to SERVER_LOG, and the ML service (meal plan step).
 *
 *   User:  register -> token from server log -> verify -> login -> profile,
 *          health profile, meal plan; plus duplicate register, token reuse,
 *          wrong password.
 *   Admin: scripts/create-user.ts --role admin -> login; duplicate refused.
 *
 * Passwords are random per run and never written to the output. The demo
 * accounts (e-mails under example.com) are deleted at the end unless
 * KEEP_DEMO_ACCOUNTS=1; the counts before/after are recorded.
 * Writes Report/report_assets/auth_flow_live.json.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const SERVER_LOG = process.env.SERVER_LOG as string;
const RUN = Date.now().toString(36);
const USER_EMAIL = `demo.user.${RUN}@example.com`;
const ADMIN_EMAIL = `demo.admin.${RUN}@example.com`;
const USER_PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const ADMIN_PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

const steps: Array<Record<string, unknown>> = [];

async function call(step: string, method: string, path: string, body?: unknown, token?: string) {
  // A fresh connection per request: a pooled keep-alive socket can be closed
  // by the server while the admin script runs (observed ECONNRESET).
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const t0 = Date.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ms = Date.now() - t0;
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  steps.push({ step, request: `${method} /api/v1${path}`, status: res.status, ms });
  console.log(step, res.status, `${ms} ms`);
  return { status: res.status, json };
}

function tokensFromLog(email: string): string[] {
  const log = readFileSync(SERVER_LOG, 'utf8');
  return log
    .split(/\r?\n/)
    .filter((l) => l.includes('[DEV ONLY') && l.includes(email))
    .map((l) => /"token":"([A-Za-z0-9_-]+)"/.exec(l)?.[1])
    .filter((t): t is string => typeof t === 'string');
}

function tokenFromLog(email: string): string | null {
  const tokens = tokensFromLog(email);
  return tokens.length ? tokens[tokens.length - 1] : null;
}

const RESEND_DEMO = process.env.RESEND_DEMO === '1';
const resend: Record<string, unknown> = {};

/** Log line with the token masked (for the report). */
function maskedLogLine(email: string): string | null {
  const log = readFileSync(SERVER_LOG, 'utf8');
  const line = log.split(/\r?\n/).find((l) => l.includes('[DEV ONLY') && l.includes(email));
  if (!line) return null;
  // Strip ANSI colours and the per-run e-mail suffix.
  return line
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/"token":"([A-Za-z0-9_-]{6})[A-Za-z0-9_-]+"/, '"token":"$1…"')
    .replace(email, 'demo.user@example.com')
    .replace(/^\[Nest\] \d+\s+-\s+/, '[Nest] <pid> - ');
}

async function counts(prisma: PrismaClient) {
  const tables = ['auth.users', 'auth.sessions', 'auth.email_verification_tokens', 'auth.email_outbox',
    'auth.audit_events', 'app.user_profiles', 'app.health_profiles', 'app.meal_plans', 'app.meal_plan_items'];
  const out: Record<string, number> = {};
  for (const t of tables) {
    const [s, n] = t.split('.');
    const rows = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${s}"."${n}"`);
    out[t] = Number(rows[0].n);
  }
  return out;
}

/** Remove every demo account created by this script (also from failed runs). */
async function cleanup(prisma: PrismaClient): Promise<number> {
  const users = await prisma.user.findMany({
    where: {
      OR: [{ emailNormalized: { startsWith: 'demo.user.' } }, { emailNormalized: { startsWith: 'demo.admin.' } }],
      emailNormalized: { endsWith: '@example.com' },
    },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length === 0) return 0;
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
    prisma.emailVerificationToken.deleteMany({ where: { userId: { in: ids } } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return ids.length;
}

async function main() {
  const prisma = createPrismaClient();
  try {
    await run(prisma);
  } finally {
    if (process.env.KEEP_DEMO_ACCOUNTS !== '1') {
      console.log('Deleted demo accounts:', await cleanup(prisma));
    }
    await prisma.$disconnect();
  }
}

async function run(prisma: PrismaClient) {
  const leftover = await cleanup(prisma);
  const before = await counts(prisma);

  // ---- User: self-registration -------------------------------------------
  await call('register', 'POST', '/auth/register', { email: USER_EMAIL, password: USER_PASSWORD });
  if (RESEND_DEMO) {
    // Within the 60 s cooldown: same 202, no new token.
    const early = await call('resend within cooldown', 'POST', '/auth/resend-verification', { email: USER_EMAIL });
    resend.withinCooldown = { status: early.status, tokensInLog: tokensFromLog(USER_EMAIL).length };
    await new Promise((r) => setTimeout(r, 61_000));
    const late = await call('resend after cooldown', 'POST', '/auth/resend-verification', { email: USER_EMAIL });
    const all = tokensFromLog(USER_EMAIL);
    resend.afterCooldown = { status: late.status, tokensInLog: all.length, waitedSeconds: 61 };
    const old = await call('verify-email with replaced token', 'POST', '/auth/verify-email', { token: all[0], password: USER_PASSWORD });
    resend.oldTokenStatus = old.status;
    const tokenRows = await prisma.emailVerificationToken.findMany({
      where: { user: { emailNormalized: USER_EMAIL } },
      select: { revokedAt: true, consumedAt: true },
    });
    resend.tokenRows = { total: tokenRows.length, revoked: tokenRows.filter((t) => t.revokedAt).length };
    const verifiedUnknown = await call('resend unknown address', 'POST', '/auth/resend-verification',
      { email: `nobody.${RUN}@example.com` });
    resend.unknownAddress = { status: verifiedUnknown.status, sameMessage: verifiedUnknown.json?.message === late.json?.message };
  }
  const token = tokenFromLog(USER_EMAIL);
  const outboxRow = await prisma.emailOutbox.findFirst({
    where: { user: { emailNormalized: USER_EMAIL } },
    select: { status: true, payloadCiphertext: true, payloadPurgedAt: true, sentAt: true },
  });
  const loginBeforeVerify = await call('login before verify', 'POST', '/auth/login', { email: USER_EMAIL, password: USER_PASSWORD });
  await call('register same e-mail again', 'POST', '/auth/register', { email: USER_EMAIL, password: USER_PASSWORD });
  await call('verify-email', 'POST', '/auth/verify-email', { token, password: USER_PASSWORD });
  await call('verify-email reuse token', 'POST', '/auth/verify-email', { token, password: USER_PASSWORD });
  await call('login wrong password', 'POST', '/auth/login', { email: USER_EMAIL, password: 'wrong-password-123' });
  const login = await call('login', 'POST', '/auth/login', { email: USER_EMAIL, password: USER_PASSWORD });
  const access = login.json?.accessToken as string;
  await call('GET /me/profile', 'GET', '/me/profile', undefined, access);
  await call('PUT /me/profile', 'PUT', '/me/profile', { displayName: 'Demo', dietaryFlags: [], maxCookMinutes: 60 }, access);
  const health = await call('PUT /me/health-profile', 'PUT', '/me/health-profile',
    { gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'gain_weight' }, access);
  const plan = await call('POST /meal-plans (1 day)', 'POST', '/meal-plans', { days: 1 }, access);
  await call('GET /meal-plans', 'GET', '/meal-plans', undefined, access);
  await call('GET /me/profile without token', 'GET', '/me/profile');

  // ---- Admin: operator script ---------------------------------------------
  const script = join(__dirname, 'create-user.ts');
  const tsNode = join(__dirname, '..', 'node_modules', 'ts-node', 'dist', 'bin.js');
  const runScript = (email: string) => {
    try {
      const out = execFileSync(process.execPath, [tsNode, '--transpile-only', script, '--email', email, '--role', 'admin'], {
        cwd: join(__dirname, '..'),
        env: { ...process.env, CREATE_USER_PASSWORD: ADMIN_PASSWORD },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { exit: 0, out: out.trim() };
    } catch (error: any) {
      return { exit: error.status as number, out: String(error.stderr ?? '').trim() };
    }
  };
  const created = runScript(ADMIN_EMAIL);
  const duplicate = runScript(ADMIN_EMAIL);
  const adminLogin = await call('admin login', 'POST', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  const audit = await prisma.auditEvent.findFirst({
    where: { targetUser: { emailNormalized: ADMIN_EMAIL } },
    select: { eventType: true, outcome: true },
  });
  const during = await counts(prisma);

  // ---- Clean-up -------------------------------------------------------------
  const cleaned = process.env.KEEP_DEMO_ACCOUNTS !== '1' ? await cleanup(prisma) > 0 : false;
  const after = await counts(prisma);

  const day = plan.json?.dayPlans?.[0];
  const output = {
    generatedUtc: new Date().toISOString(),
    baseUrl: BASE,
    emailDelivery: 'dev-log',
    steps,
    tokenFoundInServerLog: token !== null,
    tokenLength: token?.length ?? 0,
    maskedLogLine: maskedLogLine(USER_EMAIL),
    outboxRow: outboxRow && {
      status: outboxRow.status,
      payloadStored: outboxRow.payloadCiphertext !== null,
      payloadPurged: outboxRow.payloadPurgedAt !== null,
      sent: outboxRow.sentAt !== null,
    },
    loginBeforeVerifyStatus: loginBeforeVerify.status,
    loginResponse: login.json && {
      tokenType: login.json.tokenType,
      expiresIn: login.json.expiresIn,
      hasRefreshToken: typeof login.json.refreshToken === 'string',
      user: login.json.user,
    },
    healthProfile: health.json && {
      bmiCategory: health.json.bmiCategory,
      targetDailyCalories: health.json.targetDailyCalories,
      proteinG: health.json.macroTargets?.proteinG,
    },
    mealPlan: plan.json && {
      strategy: plan.json.strategy,
      days: plan.json.days,
      dayTotalCalories: day?.totalCalories,
      deviationPct: day?.deviationPct,
      withinTargets: day?.nutrition?.withinTargets,
      items: day?.items?.map((i: any) => ({ slot: i.slot, recipeName: i.recipeName, calories: i.calories })),
    },
    adminScript: { createdExit: created.exit, createdOutput: created.out.replace(ADMIN_EMAIL, 'demo.admin@example.com').replace(/id [0-9a-f-]+/, 'id <uuid>'),
      duplicateExit: duplicate.exit, duplicateOutput: duplicate.out },
    adminLogin: { status: adminLogin.status, role: adminLogin.json?.user?.role },
    adminAuditEvent: audit,
    rowCounts: { before, during, after },
    demoAccountsDeleted: cleaned,
    leftoverDemoAccountsRemovedFirst: leftover,
    resend: RESEND_DEMO ? resend : null,
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', process.env.OUTPUT_NAME ?? 'auth_flow_live.json');
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
