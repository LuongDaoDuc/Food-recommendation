/**
 * Live run of the Admin features (report chapter 32) on the real
 * PostgreSQL database against a normally started Backend (PORT=3100).
 * Creates demo.admin.<run>@example.com and demo.user.<run>@example.com with
 * random passwords (never written out) and deletes them at the end. Other
 * accounts are only counted (GET /admin/stats), never read or changed.
 * Writes Report/report_assets/admin_flow_live.json.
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
const ADMIN_EMAIL = `demo.admin.${RUN}@example.com`;
const USER_EMAIL = `demo.user.${RUN}@example.com`;
const ADMIN_PW = `${randomBytes(18).toString('base64url')}-1`;
const USER_PW = `${randomBytes(18).toString('base64url')}-1`;
const steps: Array<Record<string, unknown>> = [];
const ids: Record<string, string> = {};

function masked(path: string) {
  let p = path;
  for (const [name, id] of Object.entries(ids)) p = p.split(id).join(`<${name}>`);
  return p.replace(RUN, '<run>');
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
  steps.push({ step, request: `${method} /api/v1${masked(path)}`, status: res.status, ms, message: json?.error?.message ?? null });
  console.log(step, res.status, `${ms} ms`);
  return { status: res.status, json };
}

const login = (step: string, email: string, password: string) => call(step, 'POST', '/auth/login', { email, password });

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
  try {
    await cleanup(prisma);
    ids.admin = (await provisionAccount(prisma, hash, { email: ADMIN_EMAIL, password: ADMIN_PW, role: 'admin' })).id;
    ids.user = (await provisionAccount(prisma, hash, { email: USER_EMAIL, password: USER_PW, role: 'user' })).id;
    const out: Record<string, unknown> = {};
    const U = `/admin/users/${ids.user}`;

    // 1. Authorization
    const u1 = (await login('user login', USER_EMAIL, USER_PW)).json;
    await call('user calls GET /admin/users', 'GET', '/admin/users', undefined, u1.accessToken);
    await call('no token GET /admin/users', 'GET', '/admin/users');
    const a = (await login('admin login', ADMIN_EMAIL, ADMIN_PW)).json;
    // Ch.46: admin changes need a step-up made at most 5 minutes earlier.
    a.accessToken = (await call('admin step-up (ch.46)', 'POST', '/auth/step-up', { currentPassword: ADMIN_PW }, a.accessToken))
      .json.accessToken;
    const stats = await call('GET /admin/stats', 'GET', '/admin/stats', undefined, a.accessToken);
    out.statsKeys = Object.keys(stats.json ?? {});
    const list = await call('GET /admin/users?q=demo.', 'GET', '/admin/users?q=demo.&limit=10', undefined, a.accessToken);
    out.list = {
      total: list.json?.total,
      itemKeys: list.json?.items?.[0] ? Object.keys(list.json.items[0]) : [],
      containsHealthFields: /weight|height|bmi|health|password/i.test(JSON.stringify(list.json ?? {})),
    };

    // 2. Disable / enable
    await call('admin disables user', 'PATCH', `${U}/status`, { isActive: false, reason: 'demo: disable' }, a.accessToken);
    await call('user GET /auth/me after disable', 'GET', '/auth/me', undefined, u1.accessToken);
    await call('user refresh after disable', 'POST', '/auth/refresh', { refreshToken: u1.refreshToken });
    await login('user login while disabled', USER_EMAIL, USER_PW);
    const afterDisable = await prisma.user.findUnique({ where: { id: ids.user }, select: { authVersion: true } });
    const revokedDisable = await prisma.session.groupBy({
      by: ['revokeReason'], where: { userId: ids.user }, _count: { _all: true },
    });
    out.disable = {
      authVersion: afterDisable?.authVersion,
      sessions: revokedDisable.map((r) => ({ reason: r.revokeReason, count: r._count._all })),
    };
    await call('admin enables user', 'PATCH', `${U}/status`, { isActive: true, reason: 'demo: enable' }, a.accessToken);
    await login('user login after enable', USER_EMAIL, USER_PW);

    // 3. Lockout + unlock (fresh rate-limit window for the logins that follow)
    for (let i = 1; i <= 5; i += 1) await login(`user wrong password #${i}`, USER_EMAIL, `wrong-password-${i}x`);
    const lockedRow = await call('admin sees lock', 'GET', U, undefined, a.accessToken);
    out.lockedUntilSet = lockedRow.json?.lockedUntil !== null;
    await new Promise((r) => setTimeout(r, 61_000));
    await login('user correct password while locked', USER_EMAIL, USER_PW);
    await call('admin unlocks user', 'POST', `${U}/unlock`, { reason: 'demo: unlock' }, a.accessToken);
    const u2 = (await login('user login after unlock', USER_EMAIL, USER_PW)).json;

    // 4. Role change
    await call('admin promotes user', 'PATCH', `${U}/role`, { role: 'admin', reason: 'demo: promote' }, a.accessToken);
    await call('old user token after promotion', 'GET', '/auth/me', undefined, u2.accessToken);
    const u3 = (await login('promoted user login', USER_EMAIL, USER_PW)).json;
    out.promotedRole = u3?.user?.role;
    await call('promoted user GET /admin/stats', 'GET', '/admin/stats', undefined, u3.accessToken);
    await call('admin demotes user', 'PATCH', `${U}/role`, { role: 'user', reason: 'demo: demote' }, a.accessToken);
    await call('demoted user GET /admin/stats', 'GET', '/admin/stats', undefined, u3.accessToken);

    // 5. Force sign-out, self-protection, validation
    const u4 = (await login('user login before revoke', USER_EMAIL, USER_PW)).json;
    await call('admin revokes user sessions', 'POST', `${U}/revoke-sessions`, { reason: 'demo: lost phone' }, a.accessToken);
    await call('user token after revoke-sessions', 'GET', '/auth/me', undefined, u4.accessToken);
    await call('admin disables self', 'PATCH', `/admin/users/${ids.admin}/status`, { isActive: false, reason: 'demo: self' }, a.accessToken);
    await call('admin demotes self', 'PATCH', `/admin/users/${ids.admin}/role`, { role: 'user', reason: 'demo: self' }, a.accessToken);
    await call('admin change without reason', 'PATCH', `${U}/status`, { isActive: false }, a.accessToken);
    await call('unknown user', 'GET', '/admin/users/00000000-0000-4000-8000-000000000000', undefined, a.accessToken);

    // 6. Audit trail of the demo user
    const audit = await call('GET /admin/audit-events?userId=<user>', 'GET', `/admin/audit-events?userId=${ids.user}&limit=100`,
      undefined, a.accessToken);
    const counts: Record<string, number> = {};
    for (const e of audit.json?.items ?? []) counts[`${e.eventType}/${e.outcome}`] = (counts[`${e.eventType}/${e.outcome}`] ?? 0) + 1;
    out.auditCounts = counts;
    out.adminAuditSample = (audit.json?.items ?? [])
      .filter((e: any) => e.eventType.startsWith('admin.'))
      .map((e: any) => ({ eventType: e.eventType, actorIsAdmin: e.actorUserId === ids.admin, metadata: e.metadata }))
      .reverse();

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'admin_flow_live.json');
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
