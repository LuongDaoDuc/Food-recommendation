/**
 * Live check of chapter 77 (admin scope) on the real PostgreSQL database
 * against a normally started Backend (`npm run build`, PORT=3100). Creates
 * demo.admin.<run> / demo.user.<run>* (@example.com) with random passwords
 * that are never written out, and deletes them (and their audit rows) at the
 * end. Other accounts are only counted.
 *
 * Not covered: the last-admin rule itself. The database has a real admin, so a
 * demo admin is never the last one, and real accounts are not changed for a
 * test (see the unit tests).
 *
 * Writes Report/report_assets/admin_scope_live_ch77.json (OUTPUT_NAME to
 * change). ML_WAIT_S=n also records how GET /admin/ml-status changes for up to
 * n seconds, until it is ready.
 */
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { AuditCleanupService, DEFAULT_AUDIT_RETENTION_DAYS } from '../src/auth/audit-cleanup.service';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT = process.env.OUTPUT_NAME ?? 'admin_scope_live_ch77.json';
const ML_WAIT_S = Number(process.env.ML_WAIT_S ?? 0);
const DAY_MS = 86_400_000;
const RUN = Date.now().toString(36);
const NAMES = ['admin', 'user', 'unverified', 'disabled', 'guessed'] as const;
type Name = (typeof NAMES)[number];
const email = (name: Name) => (name === 'admin' ? `demo.admin.${RUN}@example.com` : `demo.user.${RUN}${name}@example.com`);
const passwords = Object.fromEntries(NAMES.map((n) => [n, `${randomBytes(18).toString('base64url')}-1`])) as Record<Name, string>;
const ids = {} as Record<Name, string>;

async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  return { status: res.status, json, code: json?.error?.code ?? null, details: json?.error?.details ?? null };
}

/** Deletes this run's accounts only. */
async function cleanup(prisma: PrismaClient) {
  const list = (await prisma.user.findMany({
    where: { emailNormalized: { in: NAMES.map(email) } }, select: { id: true },
  })).map((u) => u.id);
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: list } }, { actorUserId: { in: list } }] } }),
    prisma.user.deleteMany({ where: { id: { in: list } } }),
  ]);
  return list.length;
}

async function main() {
  const prisma = createPrismaClient();
  const hash = (p: string) => argon2.hash(p, { type: argon2.argon2id });
  const out: Record<string, unknown> = {};
  try {
    for (const name of NAMES) {
      ids[name] = (await provisionAccount(prisma, hash, {
        email: email(name), password: passwords[name], role: name === 'admin' ? 'admin' : 'user',
      })).id;
    }
    await prisma.user.update({ where: { id: ids.unverified }, data: { emailVerifiedAt: null } });
    await prisma.user.update({ where: { id: ids.disabled }, data: { isActive: false } });

    const login = await call('POST', '/auth/login', { email: email('admin'), password: passwords.admin });
    const admin = (await call('POST', '/auth/step-up', { currentPassword: passwords.admin }, login.json.accessToken))
      .json.accessToken as string;

    // L7: who can become an admin.
    const role = async (name: Name, to: string, reason: string) => {
      const r = await call('PATCH', `/admin/users/${ids[name]}/role`, { role: to, reason }, admin);
      return { status: r.status, code: r.code, details: r.details };
    };
    out.grantAdmin = {
      unverified: await role('unverified', 'admin', 'ch77 refused'),
      disabled: await role('disabled', 'admin', 'ch77 refused'),
      user: await role('user', 'admin', 'ch77 promote'),
      demoteAgain: await role('user', 'user', 'ch77 demote'),
      rolesAfter: await prisma.user.groupBy({
        by: ['role'], where: { id: { in: [ids.unverified, ids.disabled, ids.user] } }, _count: true,
      }),
    };

    // L11: one status per account; a lock that has ended is not reported.
    const groups = async () => {
      const found: Record<string, string[]> = {};
      for (const status of ['active', 'disabled', 'locked', 'unverified']) {
        const r = await call('GET', `/admin/users?q=${RUN}&status=${status}`, undefined, admin);
        found[status] = (r.json.items as { id: string }[])
          .map((u) => NAMES.find((n) => ids[n] === u.id) ?? 'other').sort();
      }
      return found;
    };
    const lock = async (ms: number) => {
      await prisma.user.update({ where: { id: ids.user }, data: { lockedUntil: new Date(Date.now() + ms) } });
      const r = await call('GET', `/admin/users/${ids.user}`, undefined, admin);
      return { lockedUntilReported: r.json.lockedUntil !== null, groups: await groups() };
    };
    const lockRunning = await lock(600_000);
    const lockEnded = await lock(-1000);
    const stats = (await call('GET', '/admin/stats', undefined, admin)).json;
    out.status = {
      lockRunning, lockEnded,
      statsGroupsAddUp: stats.active + stats.disabled + stats.lockedNow + stats.unverified === stats.users,
    };

    // L10: pages, e-mails and reasons.
    const auditPath = `/admin/audit-events?userId=${ids.user}&type=admin.&limit=1&page=`;
    const pages = [1, 2, 3].map((p) => call('GET', auditPath + p, undefined, admin));
    out.audit = (await Promise.all(pages)).map((r) => ({
      status: r.status, page: r.json.page, total: r.json.total,
      items: r.json.items.map((e: any) => ({
        eventType: e.eventType, reason: e.metadata.reason,
        actorEmailIsAdmin: e.actorEmail === email('admin'), targetEmailIsUser: e.targetEmail === email('user'),
      })),
    }));

    // L8: wrong passwords on both routes share one counter.
    const token = (await call('POST', '/auth/login', { email: email('guessed'), password: passwords.guessed }))
      .json.accessToken as string;
    const change = (currentPassword: string) =>
      call('POST', '/auth/change-password', { currentPassword, newPassword: `${randomBytes(18).toString('base64url')}-1` }, token);
    const remove = (currentPassword: string) => call('POST', '/auth/delete-account', { currentPassword }, token);
    const wrong: unknown[] = [];
    for (const [route, act] of [
      ['change-password', change], ['delete-account', remove], ['change-password', change],
      ['delete-account', remove], ['change-password', change],
    ] as const) {
      const r = await act('wrong-password-x');
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: ids.guessed }, select: { failedLoginCount: true, lockedUntil: true },
      });
      wrong.push({ route, status: r.status, code: r.code, failedLoginCount: row.failedLoginCount, locked: row.lockedUntil !== null });
    }
    const brief = (r: { status: number; code: string | null }) => ({ status: r.status, code: r.code });
    out.lockout = {
      wrong,
      rightPasswordWhileLocked: {
        changePassword: brief(await change(passwords.guessed)),
        deleteAccount: brief(await remove(passwords.guessed)),
        login: brief(await call('POST', '/auth/login', { email: email('guessed'), password: passwords.guessed })),
      },
      accountStillExists: (await prisma.user.count({ where: { id: ids.guessed } })) === 1,
    };

    // B6: only when there is nothing old to delete except this run's own rows.
    const cutoff = new Date(Date.now() - DEFAULT_AUDIT_RETENTION_DAYS * DAY_MS);
    const oldBefore = await prisma.auditEvent.count({ where: { occurredAt: { lt: cutoff } } });
    if (oldBefore > 0) {
      out.retention = { skipped: true, oldRowsBefore: oldBefore };
    } else {
      const total = await prisma.auditEvent.count();
      const add = (days: number) => prisma.auditEvent.create({
        data: {
          id: randomUUID(), targetUserId: ids.user, eventType: 'demo.retention', outcome: 'success',
          occurredAt: new Date(Date.now() - days * DAY_MS),
        },
      });
      await add(DEFAULT_AUDIT_RETENTION_DAYS + 1);
      await add(DEFAULT_AUDIT_RETENTION_DAYS - 1);
      const service = new AuditCleanupService(prisma as never, { get: (_k: string, fallback: unknown) => fallback } as never);
      const deleted = await service.runOnce();
      const left = await prisma.auditEvent.findMany({
        where: { targetUserId: ids.user, eventType: 'demo.retention' }, select: { occurredAt: true },
      });
      out.retention = {
        skipped: false, days: DEFAULT_AUDIT_RETENTION_DAYS, oldRowsBefore: oldBefore, deleted,
        remainingAgesInDays: left.map((e) => Math.round((Date.now() - e.occurredAt.getTime()) / DAY_MS)),
        otherRowsKept: (await prisma.auditEvent.count()) === total + 1,
      };
    }

    // B7
    const seen: { afterSeconds: number; status: string; recipes: number | null; ms: number }[] = [];
    const t0 = Date.now();
    for (;;) {
      const t = performance.now();
      const r = await call('GET', '/admin/ml-status', undefined, admin);
      if (seen.at(-1)?.status !== r.json.status) {
        seen.push({
          afterSeconds: Math.round((Date.now() - t0) / 1000), status: r.json.status, recipes: r.json.recipes,
          ms: Math.round(performance.now() - t),
        });
        console.log('ml-status', seen.at(-1));
      }
      if (r.json.status === 'ready' || Date.now() - t0 > ML_WAIT_S * 1000) break;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    const root = BASE.replace(/\/api\/v1$/, '');
    const ready = await fetch(`${root}/api/v1/health/ready`);
    out.mlStatus = { seen, healthReady: ready.status };

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT);
    writeFileSync(file, JSON.stringify({
      generatedUtc: new Date().toISOString(),
      note: 'Demo accounts only, deleted afterwards; other accounts are only counted. The last-admin rule is not covered.',
      ...out,
    }, null, 2), 'utf8');
    console.log('Saved', file);
  } finally {
    console.log('Deleted demo accounts:', await cleanup(prisma));
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : 'failed');
  process.exit(1);
});
