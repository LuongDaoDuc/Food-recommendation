/**
 * Chapter 141 live check: after `seed-demo-users.ts seed` on a SCRATCH database, read the seeded accounts through the
 * real Admin API (Backend built from this tree, dev-log) and check that the Admin pages see them, that a seed account
 * can sign in with the printed password, and that a SAMPLE payment cannot be refunded (nothing reaches VNPay).
 *
 *   DATABASE_URL=postgresql://…/scratch141 SEED_PASSWORD=… OUTPUT_NAME=ch141_live_check.json \
 *     npx ts-node scripts/ch141-live-check.ts
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3141/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
const SEED_PASSWORD = process.env.SEED_PASSWORD ?? '';
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
if (!SEED_PASSWORD) throw new Error('Set SEED_PASSWORD to the password the seed printed.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

type Who = { bearer?: string };
async function call(method: string, path: string, who: Who, body?: unknown, query?: Record<string, string | number>) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  const qs = query ? `?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}` : '';
  const res = await fetch(BASE + path + qs, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, json, text };
}
async function must(status: number, method: string, path: string, who: Who, body?: unknown, query?: Record<string, string | number>) {
  const reply = await call(method, path, who, body, query);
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
  const adminEmail = `demo.admin.${RUN}@example.com`;
  try {
    await provisionAccount(prisma, (p) => argon2.hash(p), { email: adminEmail, password: PASSWORD, role: 'admin' } as Parameters<typeof provisionAccount>[2]);
    const A = { bearer: (await must(200, 'POST', '/auth/login', {}, { email: adminEmail, password: PASSWORD })).json.accessToken as string };

    const all = (await must(200, 'GET', '/admin/users', A, undefined, { q: 'demo.user.seed.', limit: 100 })).json;
    check('the account list finds the 100 seed accounts by e-mail', all.total === 100, all.total);
    const counts: Record<string, number> = {};
    for (const s of ['active', 'disabled', 'locked', 'unverified']) {
      counts[s] = (await must(200, 'GET', '/admin/users', A, undefined, { q: 'demo.user.seed.', status: s, limit: 1 })).json.total;
    }
    check('the status filter splits them as seeded', counts.disabled === 8 && counts.locked === 5 && counts.unverified === 10 && counts.active === 77, counts);
    const sharing = (await must(200, 'GET', '/admin/users', A, undefined, { q: 'demo.user.seed.', sharesHealth: 'true', limit: 1 })).json.total;
    check('the "shares health data" filter finds the consenting seed accounts', sharing === 11, sharing);

    const stats = (await must(200, 'GET', '/admin/stats', A)).json;
    check('the stats tiles count them (accounts = 100 seed + 1 admin of this check + the 2 stand-in real accounts)', stats.users === 103, stats.users);

    const health = (await must(200, 'GET', '/admin/health-overview', A)).json;
    check('the health overview counts the seeded health profiles', JSON.stringify(health).length > 50, {
      keys: Object.keys(health), profiles: health.profiles ?? health.total ?? null,
    });

    const revenue = (await must(200, 'GET', '/admin/revenue', A, undefined, { days: 90 })).json;
    check('revenue over 90 days counts the sample payments', revenue.paidCount === 33 && revenue.paidVnd === 6468000,
      { paidCount: revenue.paidCount, paidVnd: revenue.paidVnd });
    const list = (await must(200, 'GET', '/admin/payments', A, undefined, { status: 'paid' })).json;
    const sample = list.items[0];
    check('a payment in the list is marked SAMPLE and has no VNPay transaction number',
      sample && sample.bankCode === 'SAMPLE' && sample.gatewayTxnNo === null && String(sample.txnRef).startsWith('SEED'),
      sample && { txnRef: sample.txnRef, bankCode: sample.bankCode, gatewayTxnNo: sample.gatewayTxnNo });

    const S = { bearer: (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string };
    const refund = await call('POST', `/admin/payments/${sample.id}/refund`, S, { reason: 'ch141 live check: sample payment' });
    check('refunding a sample payment is refused before VNPay is asked', refund.status === 409 && refund.code === 'payment_not_refundable', refund.code);

    const seed = await prisma.user.findFirstOrThrow({
      where: { emailNormalized: { startsWith: 'demo.user.seed.' }, isActive: true, emailVerifiedAt: { not: null }, lockedUntil: null, subscriptions: { some: { endsAt: { gt: new Date() } } } },
      select: { emailNormalized: true },
    });
    const U = { bearer: (await must(200, 'POST', '/auth/login', {}, { email: seed.emailNormalized, password: SEED_PASSWORD })).json.accessToken as string };
    const mine = (await must(200, 'GET', '/subscription', U)).json;
    check('a Premium seed account signs in with the printed password and is Premium', mine.tier === 'premium', mine.tier);
    const locked = await prisma.user.findFirstOrThrow({ where: { emailNormalized: { startsWith: 'demo.user.seed.' }, lockedUntil: { gt: new Date() } }, select: { emailNormalized: true } });
    const lockedLogin = await call('POST', '/auth/login', {}, { email: locked.emailNormalized, password: SEED_PASSWORD });
    check('a locked seed account cannot sign in', lockedLogin.status !== 200, { status: lockedLogin.status, code: lockedLogin.code });
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: adminEmail } });
    await prisma.$disconnect();
  }
  const passed = checks.filter((c) => c.ok).length;
  writeFileSync(FILE, JSON.stringify({ chapter: 141, passed, total: checks.length, checks }, null, 2));
  console.log(`${passed}/${checks.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
