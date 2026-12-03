/**
 * Live run of the admin step-up (report chapter 46) on the real PostgreSQL
 * database against a normally started Backend (PORT=3100, `npm run build`
 * first). Creates demo.admin.<run>a / demo.admin.<run>b / demo.user.<run>
 * (@example.com) with random passwords that are never written out, and
 * deletes them (and their audit rows) at the end. Other accounts are not read.
 *
 * Takes about 6.5 minutes: it really waits 301 s for the 5-minute step-up
 * window to pass, and 61 s for the per-IP step-up rate-limit window.
 * Writes Report/report_assets/step_up_live_ch46.json (OUTPUT_NAME to change).
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT = process.env.OUTPUT_NAME ?? 'step_up_live_ch46.json';
const WINDOW_WAIT_MS = Number(process.env.STEP_UP_WAIT_MS ?? 301_000);
const RUN = Date.now().toString(36);
const A_EMAIL = `demo.admin.${RUN}a@example.com`;
const B_EMAIL = `demo.admin.${RUN}b@example.com`;
const U_EMAIL = `demo.user.${RUN}@example.com`;
const pw = () => `${randomBytes(18).toString('base64url')}-1`;
const A_PW = pw();
const B_PW = pw();
const U_PW = pw();
const steps: Array<Record<string, unknown>> = [];
const ids: Record<string, string> = {};

function masked(path: string) {
  let p = path;
  for (const [name, id] of Object.entries(ids)) p = p.split(id).join(`<${name}>`);
  return p.split(RUN).join('<run>');
}

/** Claims of an access token without its signature (never stored). */
function claims(token: string): Record<string, number | string> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

async function call(step: string, method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  steps.push({
    step,
    request: `${method} /api/v1${masked(path)}`,
    status: res.status,
    ms,
    code: json?.error?.code ?? null,
    details: json?.error?.details ?? null,
  });
  console.log(step, res.status, json?.error?.code ?? '', `${ms} ms`);
  return { status: res.status, json };
}

const login = (step: string, email: string, password: string) => call(step, 'POST', '/auth/login', { email, password });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function cleanup(prisma: PrismaClient) {
  const users = await prisma.user.findMany({
    where: {
      OR: [{ emailNormalized: { startsWith: 'demo.user.' } }, { emailNormalized: { startsWith: 'demo.admin.' } }],
      emailNormalized: { endsWith: '@example.com' },
    },
    select: { id: true },
  });
  const list = users.map((u) => u.id);
  if (!list.length) return 0;
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: list } }, { actorUserId: { in: list } }] } }),
    prisma.user.deleteMany({ where: { id: { in: list } } }),
  ]);
  return list.length;
}

async function main() {
  const prisma = createPrismaClient();
  const hash = (p: string) => argon2.hash(p, { type: argon2.argon2id });
  const startedAt = Date.now();
  const out: Record<string, unknown> = {};
  const userRow = () =>
    prisma.user.findUnique({ where: { id: ids.user }, select: { isActive: true, authVersion: true } });
  const adminRow = (id: string) =>
    prisma.user.findUnique({ where: { id }, select: { failedLoginCount: true, lockedUntil: true } });
  try {
    await cleanup(prisma);
    ids.adminA = (await provisionAccount(prisma, hash, { email: A_EMAIL, password: A_PW, role: 'admin' })).id;
    ids.adminB = (await provisionAccount(prisma, hash, { email: B_EMAIL, password: B_PW, role: 'admin' })).id;
    ids.user = (await provisionAccount(prisma, hash, { email: U_EMAIL, password: U_PW, role: 'user' })).id;
    const U = `/admin/users/${ids.user}`;

    // 1. Sign-in alone is enough to read, not to change.
    const a = (await login('1. admin A login', A_EMAIL, A_PW)).json;
    out.loginTokenHasSua = 'sua' in claims(a.accessToken);
    await call('1. GET /admin/stats (no step-up)', 'GET', '/admin/stats', undefined, a.accessToken);
    await call('1. GET /admin/users/<user> (no step-up)', 'GET', U, undefined, a.accessToken);
    const noStepUp: Record<string, number> = {};
    for (const [name, method, path, body] of [
      ['status', 'PATCH', `${U}/status`, { isActive: false, reason: 'ch46 demo' }],
      ['role', 'PATCH', `${U}/role`, { role: 'admin', reason: 'ch46 demo' }],
      ['unlock', 'POST', `${U}/unlock`, { reason: 'ch46 demo' }],
      ['revoke-sessions', 'POST', `${U}/revoke-sessions`, { reason: 'ch46 demo' }],
      ['resend', 'POST', '/admin/email-outbox/00000000-0000-4000-8000-000000000000/resend', { reason: 'ch46 demo' }],
    ] as const) {
      noStepUp[name] = (await call(`1. ${name} without step-up`, method, path, body, a.accessToken)).status;
    }
    out.changesWithoutStepUp = noStepUp;
    out.userAfterRefusedChanges = await userRow();

    // 2. Wrong password, then the right one.
    const wrong = await call('2. step-up wrong password', 'POST', '/auth/step-up', { currentPassword: 'not-the-password' }, a.accessToken);
    out.wrongStepUp = { status: wrong.status, code: wrong.json?.error?.code, adminA: await adminRow(ids.adminA) };
    const t0 = Date.now();
    const ok = await call('2. step-up right password', 'POST', '/auth/step-up', { currentPassword: A_PW }, a.accessToken);
    const stepped = ok.json.accessToken as string;
    const c = claims(stepped);
    const old = claims(a.accessToken);
    out.stepUp = {
      status: ok.status,
      bodyKeys: Object.keys(ok.json ?? {}).sort(),
      sameSession: c.sid === old.sid,
      sameAuthVersion: c.av === old.av,
      suaEqualsIat: c.sua === c.iat,
      windowSeconds: Math.round((Date.parse(ok.json.stepUpExpiresAt) - Number(c.sua) * 1000) / 1000),
      accessTokenSeconds: Number(c.exp) - Number(c.iat),
      stepUpExpiresInSecondsAtResponse: Math.round((Date.parse(ok.json.stepUpExpiresAt) - t0) / 1000),
      adminAAfter: await adminRow(ids.adminA),
    };

    // 3. Within the window: changes go through.
    const disable = await call('3. disable user (stepped-up token)', 'PATCH', `${U}/status`, { isActive: false, reason: 'ch46 demo: disable' }, stepped);
    const afterDisable = await userRow();
    const enable = await call('3. enable user (stepped-up token)', 'PATCH', `${U}/status`, { isActive: true, reason: 'ch46 demo: enable' }, stepped);
    out.withinWindow = { disable: disable.status, afterDisable, enable: enable.status, afterEnable: await userRow() };

    // 4. A refresh does not carry the step-up forward.
    const refreshed = await call('4. refresh (JSON transport)', 'POST', '/auth/refresh', { refreshToken: a.refreshToken });
    out.refreshedTokenHasSua = 'sua' in claims(refreshed.json.accessToken);
    out.afterRefresh = (await call('4. disable with refreshed token', 'PATCH', `${U}/status`,
      { isActive: false, reason: 'ch46 demo' }, refreshed.json.accessToken)).status;
    // The stepped-up token is tied to the session, which the refresh kept alive.
    out.steppedTokenAfterRefresh = (await call('4. GET user with stepped-up token after refresh', 'GET', U, undefined, stepped)).status;

    // 5. A user (non-admin) cannot step up.
    const u = (await login('5. user login', U_EMAIL, U_PW)).json;
    out.userStepUp = (await call('5. user step-up', 'POST', '/auth/step-up', { currentPassword: U_PW }, u.accessToken)).status;
    out.userStepUpCode = steps.at(-1)?.code;

    // 6. The window really ends after 5 minutes (real wait).
    const b = (await login('6. admin B login', B_EMAIL, B_PW)).json;
    const waitStart = Date.now();
    console.log(`waiting ${WINDOW_WAIT_MS / 1000} s for the step-up window to pass...`);
    await sleep(WINDOW_WAIT_MS);
    const expired = await call('6. disable with the stepped-up token after 301 s', 'PATCH', `${U}/status`,
      { isActive: false, reason: 'ch46 demo' }, stepped);
    out.afterWindow = {
      waitedSeconds: Math.round((Date.now() - waitStart) / 1000),
      tokenAgeSeconds: Math.round(Date.now() / 1000 - Number(c.iat)),
      accessTokenStillValid: (await call('6. GET user with the same token', 'GET', U, undefined, stepped)).status,
      change: expired.status,
      code: expired.json?.error?.code,
      user: await userRow(),
    };

    // 7. Wrong step-up passwords share the login lockout (admin B).
    const wrongB: number[] = [];
    for (let i = 1; i <= 5; i += 1) {
      wrongB.push((await call(`7. admin B wrong step-up #${i}`, 'POST', '/auth/step-up', { currentPassword: `wrong-${i}-x` }, b.accessToken)).status);
    }
    const lockedB = await adminRow(ids.adminB);
    out.lockout = {
      wrongStatuses: wrongB,
      lockedUntilSet: lockedB?.lockedUntil !== null,
      lockMinutes: lockedB?.lockedUntil ? Math.round((lockedB.lockedUntil.getTime() - Date.now()) / 60000) : null,
      sixthWithinMinute: (await call('7. admin B 6th try in the same minute', 'POST', '/auth/step-up', { currentPassword: B_PW }, b.accessToken)).status,
    };
    console.log('waiting 61 s for the step-up rate-limit window...');
    await sleep(61_000);
    const rightWhileLocked = await call('7. admin B right password while locked', 'POST', '/auth/step-up', { currentPassword: B_PW }, b.accessToken);
    Object.assign(out.lockout as object, {
      rightPasswordWhileLocked: { status: rightWhileLocked.status, code: rightWhileLocked.json?.error?.code },
      loginWhileLocked: (await login('7. admin B login while locked', B_EMAIL, B_PW)).status,
      existingTokenStillReads: (await call('7. admin B GET /admin/stats with its token', 'GET', '/admin/stats', undefined, b.accessToken)).status,
    });

    // 8. Audit trail of the demo admins.
    const events = await prisma.auditEvent.findMany({
      where: { OR: [{ actorUserId: { in: [ids.adminA, ids.adminB] } }, { targetUserId: { in: [ids.adminA, ids.adminB] } }] },
      select: { eventType: true, outcome: true, metadata: true },
    });
    const counts: Record<string, number> = {};
    for (const e of events) counts[`${e.eventType}/${e.outcome}`] = (counts[`${e.eventType}/${e.outcome}`] ?? 0) + 1;
    out.auditCounts = counts;
    out.lockAuditMetadata = events.find((e) => e.eventType === 'auth.account_locked')?.metadata ?? null;
    out.stepUpLatencyMs = steps.filter((s) => String(s.request).endsWith('/auth/step-up') && s.status === 200).map((s) => s.ms);

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT);
    writeFileSync(file, JSON.stringify({
      generatedUtc: new Date().toISOString(),
      baseUrl: BASE,
      durationSeconds: Math.round((Date.now() - startedAt) / 1000),
      note: 'Demo accounts demo.admin.<run>a/b and demo.user.<run>; passwords random, never stored; deleted afterwards.',
      ...out,
      steps,
    }, null, 2), 'utf8');
    console.log('Saved', file);
  } finally {
    console.log('Deleted demo accounts:', await cleanup(prisma));
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
