/**
 * Live run of the session features (report chapter 31) on the real
 * PostgreSQL database, against a Backend started normally (rate limiting on).
 * A demo account (demo.user.<run>@example.com, random password, never
 * written out) is created with provisionAccount and deleted at the end.
 * Writes Report/report_assets/session_flow_live.json.
 *
 *   (Backend)  node dist/main.js  (PORT=3100)
 *   (Backend)  npx ts-node --transpile-only scripts/session-flow-demo.ts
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
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const steps: Array<Record<string, unknown>> = [];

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
  steps.push({ step, request: `${method} /api/v1${path}`, status: res.status, ms,
    retryAfter: res.headers.get('retry-after'), message: json?.error?.message ?? null });
  console.log(step, res.status, `${ms} ms`);
  return { status: res.status, json, retryAfter: res.headers.get('retry-after') };
}

const login = (step: string, password = PASSWORD) => call(step, 'POST', '/auth/login', { email: EMAIL, password });
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function cleanup(prisma: PrismaClient) {
  const users = await prisma.user.findMany({
    where: { emailNormalized: { startsWith: 'demo.user.', endsWith: '@example.com' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (!ids.length) return 0;
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return ids.length;
}

async function main() {
  const prisma = createPrismaClient();
  try {
    await cleanup(prisma);
    const account = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    const out: Record<string, unknown> = {};

    // ---- 1. Session lifecycle -------------------------------------------
    const a = (await login('login')).json;
    const meTimes: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${a.accessToken}`, Connection: 'close' } });
      meTimes.push(performance.now() - t0);
    }
    out.meLatencyMs = { n: 20, median: Math.round(median(meTimes) * 10) / 10, max: Math.round(Math.max(...meTimes) * 10) / 10 };
    const me = await call('GET /auth/me', 'GET', '/auth/me', undefined, a.accessToken);
    out.meBody = me.json && { role: me.json.role, emailVerified: me.json.emailVerified, keys: Object.keys(me.json) };
    const b = (await call('refresh (rotation)', 'POST', '/auth/refresh', { refreshToken: a.refreshToken })).json;
    out.rotation = {
      sameSession: b.refreshToken.split('.')[0] === a.refreshToken.split('.')[0],
      newToken: b.refreshToken !== a.refreshToken,
    };
    await call('GET /auth/me with new access token', 'GET', '/auth/me', undefined, b.accessToken);
    await call('refresh with the old token (replay)', 'POST', '/auth/refresh', { refreshToken: a.refreshToken });
    await call('refresh with the newest token after replay', 'POST', '/auth/refresh', { refreshToken: b.refreshToken });
    await call('GET /auth/me after replay', 'GET', '/auth/me', undefined, b.accessToken);
    const reuseSession = await prisma.session.findUnique({
      where: { id: a.refreshToken.split('.')[0] }, select: { revokeReason: true },
    });
    const c = (await login('login again')).json;
    await call('POST /auth/logout', 'POST', '/auth/logout', { refreshToken: c.refreshToken });
    await call('GET /auth/me after logout', 'GET', '/auth/me', undefined, c.accessToken);
    await call('POST /auth/logout again', 'POST', '/auth/logout', { refreshToken: c.refreshToken });
    const logoutSession = await prisma.session.findUnique({
      where: { id: c.refreshToken.split('.')[0] }, select: { revokeReason: true },
    });
    out.revokeReasons = { replay: reuseSession?.revokeReason, logout: logoutSession?.revokeReason };

    // ---- 2. Account state checked on every request ------------------------
    const d = (await login('login (account-state test)')).json;
    await call('GET /me/profile before change', 'GET', '/me/profile', undefined, d.accessToken);
    await prisma.user.update({ where: { id: account.id }, data: { authVersion: { increment: 1 } } });
    await call('GET /me/profile after auth_version bump', 'GET', '/me/profile', undefined, d.accessToken);

    // ---- 3. Lockout ------------------------------------------------------
    for (let i = 1; i <= 5; i += 1) await login(`wrong password #${i}`, `wrong-password-${i}xx`);
    const locked = await prisma.user.findUnique({
      where: { id: account.id }, select: { lockedUntil: true, failedLoginCount: true },
    });
    await login('correct password while locked');
    out.lockout = {
      lockedMinutes: locked?.lockedUntil ? Math.round((locked.lockedUntil.getTime() - Date.now()) / 60000) : null,
      failedLoginCountAfterLock: locked?.failedLoginCount,
    };
    const events = await prisma.auditEvent.groupBy({
      by: ['eventType', 'outcome'],
      where: { targetUserId: account.id },
      _count: { _all: true },
    });
    out.auditEvents = events.map((e) => ({ eventType: e.eventType, outcome: e.outcome, count: e._count._all }));

    // ---- 4. Rate limit (fresh one-minute window) --------------------------
    await new Promise((r) => setTimeout(r, 61_000));
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i += 1) {
      const r = await call(`rate limit login #${i}`, 'POST', '/auth/login',
        { email: `nobody.${RUN}@example.com`, password: 'wrong-password-xx' });
      statuses.push(r.status);
    }
    out.rateLimit = {
      limitPerMinute: 10,
      statuses,
      retryAfter: steps[steps.length - 1].retryAfter,
      message: steps[steps.length - 1].message,
    };

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'session_flow_live.json');
    writeFileSync(file, JSON.stringify({ generatedUtc: new Date().toISOString(), baseUrl: BASE, steps, ...out }, null, 2), 'utf8');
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
