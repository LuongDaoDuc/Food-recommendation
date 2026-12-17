/**
 * Read-only diagnosis of the 7-hour shift fixed on 2026-12-11 (prisma-client-options.ts:
 * TimeZone=UTC). Before the fix, a DateTime that Prisma sent as a parameter was read by
 * PostgreSQL (server TimeZone Asia/Bangkok) as local time and stored 7 hours early; a value
 * filled by the database itself (DEFAULT now(), SQL now()) was right.
 *
 * 1. Experiment, always rolled back: a client WITHOUT the fix writes one guest session
 *    (created_at sent by the app, last_seen_at left to DEFAULT now()) and one meal plan
 *    (start_date, a DATE), reads them back with SQL in the same transaction, then throws.
 * 2. Counts only (no e-mail, id or token is printed): rows per table written before the fix
 *    date, for demo accounts and for the other (real) accounts, and pairs of columns whose
 *    difference is fixed by the code (expires_at - created_at = lifetime), grouped by the
 *    difference in whole hours: a 7-hour gap shows rows where one column of the pair shifted.
 *
 * Nothing is changed in the database.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/timezone-shift-diagnose.ts [output.json]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const FIX_DATE = '2026-12-11';
const ROLLBACK = 'rollback-experiment';

type Row = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'bigint' ? Number(v) : Number(v));

async function experiment() {
  // The client as it was before the fix: no session TimeZone option.
  const buggy = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const result: Row = {};
  try {
    const [tz] = await buggy.$queryRaw<Row[]>`SELECT current_setting('TimeZone') AS tz`;
    result.sessionTimeZoneWithoutFix = tz.tz;
    await buggy.$transaction(async (tx) => {
      const id = randomUUID();
      const now = new Date();
      await tx.guestSession.create({
        data: { id, tokenHash: randomBytes(32), createdAt: now, expiresAt: new Date(now.getTime() + 3600_000) },
      });
      await tx.mealPlan.create({
        data: {
          id: randomUUID(), guestSessionId: id, startDate: new Date(Date.UTC(2026, 11, 16)), days: 1,
          mealsPerDay: 3, targetDailyCalories: 2000, goal: 'maintain', strategy: ROLLBACK,
        },
      });
      const [g] = await tx.$queryRaw<Row[]>`
        SELECT round(extract(epoch FROM created_at - now()))::int AS sent_minus_now,
               round(extract(epoch FROM last_seen_at - now()))::int AS default_minus_now
        FROM app.guest_sessions WHERE id = ${id}::uuid`;
      const [p] = await tx.$queryRaw<Row[]>`
        SELECT start_date::text AS start_date,
               round(extract(epoch FROM created_at - now()))::int AS default_minus_now
        FROM app.meal_plans WHERE guest_session_id = ${id}::uuid`;
      result.guestSession = { appSentCreatedAtMinusNowSeconds: num(g.sent_minus_now), defaultLastSeenAtMinusNowSeconds: num(g.default_minus_now) };
      result.mealPlan = { startDateSent: '2026-12-16', startDateStored: p.start_date, defaultCreatedAtMinusNowSeconds: num(p.default_minus_now) };
      throw new Error(ROLLBACK);
    }).catch((e: Error) => {
      if (e.message !== ROLLBACK) throw e;
    });
    const [left] = await buggy.$queryRaw<Row[]>`SELECT count(*) AS n FROM app.meal_plans WHERE strategy = ${ROLLBACK}`;
    result.rowsLeftAfterRollback = num(left.n);
  } finally {
    await buggy.$disconnect();
  }
  return result;
}

const DEMO = `(email_normalized LIKE 'demo.user.%' OR email_normalized LIKE 'demo.admin.%' OR email_normalized LIKE 'smoke%')`;

async function counts(prisma: PrismaClient) {
  const q = async (sql: string) => num(((await prisma.$queryRawUnsafe(sql)) as Row[])[0].n);
  const before = `'${FIX_DATE} 00:00:00+07'`;
  const out: Row = {};
  out.users = {
    total: await q('SELECT count(*) AS n FROM auth.users'),
    realAccounts: await q(`SELECT count(*) AS n FROM auth.users WHERE NOT ${DEMO}`),
    realCreatedBeforeFix: await q(`SELECT count(*) AS n FROM auth.users WHERE NOT ${DEMO} AND created_at < ${before}`),
  };
  for (const [name, table, owner] of [
    ['mealPlans', 'app.meal_plans', 'user_id'], ['ratings', 'app.recipe_ratings', 'user_id'],
    ['sessions', 'auth.sessions', 'user_id'], ['healthProfiles', 'app.health_profiles', 'user_id'],
    ['userProfiles', 'app.user_profiles', 'user_id'],
  ] as const) {
    out[name] = {
      total: await q(`SELECT count(*) AS n FROM ${table}`),
      beforeFix: await q(`SELECT count(*) AS n FROM ${table} WHERE created_at < ${before}`),
      realAccountsBeforeFix: await q(
        `SELECT count(*) AS n FROM ${table} t JOIN auth.users u ON u.id = t.${owner} WHERE NOT ${DEMO} AND t.created_at < ${before}`),
    };
  }
  out.auditEvents = {
    total: await q('SELECT count(*) AS n FROM auth.audit_events'),
    beforeFix: await q(`SELECT count(*) AS n FROM auth.audit_events WHERE occurred_at < ${before}`),
  };
  out.guestSessions = { total: await q('SELECT count(*) AS n FROM app.guest_sessions'), beforeFix: await q(`SELECT count(*) AS n FROM app.guest_sessions WHERE created_at < ${before}`) };
  return out;
}

async function pairs(prisma: PrismaClient) {
  const groups = async (table: string, a: string, b: string) => {
    const rows = (await prisma.$queryRawUnsafe(`
      SELECT round(extract(epoch FROM ${a} - ${b}) / 3600)::int AS hours,
             (${b} < '${FIX_DATE} 00:00:00+07') AS before_fix, count(*) AS n
      FROM ${table} WHERE ${a} IS NOT NULL AND ${b} IS NOT NULL GROUP BY 1, 2 ORDER BY 2 DESC, 1`)) as Row[];
    return rows.map((r) => ({ hours: num(r.hours), beforeFix: r.before_fix, rows: num(r.n) }));
  };
  return {
    'users.email_verified_at - created_at': await groups('auth.users', 'email_verified_at', 'created_at'),
    'sessions.absolute_expires_at - created_at': await groups('auth.sessions', 'absolute_expires_at', 'created_at'),
    'sessions.last_used_at - created_at': await groups('auth.sessions', 'last_used_at', 'created_at'),
    'guest_sessions.expires_at - created_at': await groups('app.guest_sessions', 'expires_at', 'created_at'),
    'email_verification_tokens.expires_at - created_at': await groups('auth.email_verification_tokens', 'expires_at', 'created_at'),
    'password_reset_tokens.expires_at - created_at': await groups('auth.password_reset_tokens', 'expires_at', 'created_at'),
    'email_outbox.payload_expires_at - created_at': await groups('auth.email_outbox', 'payload_expires_at', 'created_at'),
    'meal_plans.updated_at - created_at': await groups('app.meal_plans', 'updated_at', 'created_at'),
    'recipe_ratings.updated_at - created_at': await groups('app.recipe_ratings', 'updated_at', 'created_at'),
  };
}

async function main() {
  const prisma = createPrismaClient();
  try {
    const [server] = await prisma.$queryRaw<Row[]>`SELECT reset_val AS tz FROM pg_settings WHERE name = 'TimeZone'`;
    const result = {
      fixDate: FIX_DATE,
      serverTimeZone: server.tz,
      experiment: await experiment(),
      counts: await counts(prisma),
      pairsByHours: await pairs(prisma),
    };
    const out = process.argv[2];
    if (out) writeFileSync(out, JSON.stringify(result, null, 1));
    console.log(JSON.stringify(result, null, 1));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
