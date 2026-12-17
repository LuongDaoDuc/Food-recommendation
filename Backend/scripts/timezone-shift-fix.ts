/**
 * Moves the timestamps that Prisma wrote before the 2026-12-11 fix (TimeZone=UTC in
 * prisma-client-options.ts) 7 hours forward, to the real instant.
 *
 * Why only these values (measured, timezone-shift-diagnose.ts):
 *  - Without the fix, every DateTime Prisma sends, including @default(now()) and @updatedAt
 *    (Prisma fills them in itself), is stored 7 hours early; a DATE column is not affected.
 *  - Values written by SQL now() in email-outbox-worker.service.ts (status 'expired' or
 *    'dead_letter' by lease) are right: for those rows only created_at, payload_expires_at,
 *    next_attempt_at and sent_at came from Prisma.
 *  - The last shifted row was stored at 2026-12-10 20:06 UTC and the first right one at
 *    2026-12-11 03:15 UTC (outbox rows: updated_at - created_at = 420 min before, 0 after).
 *    Every value stored before CUTOFF is therefore shifted; the script stops if any value
 *    lies in the gap between the two, where it could be either.
 *  - Rate-limit buckets are left alone: written by SQL, and short-lived.
 *
 * Default is a dry run that prints counts per column (no e-mail, id or token). APPLY=1 runs
 * every UPDATE in one transaction and checks the counts again afterwards.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/timezone-shift-fix.ts [output.json]
 *   (Backend)  set APPLY=1 && npx ts-node --transpile-only scripts/timezone-shift-fix.ts [output.json]
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const LAST_SHIFTED = '2026-12-10 20:06:59+00';
const FIRST_RIGHT = '2026-12-11 03:15:00+00';
const SHIFT = "interval '7 hours'";

/** Columns written only through Prisma. */
const PRISMA_COLUMNS: Record<string, string[]> = {
  'auth.users': ['created_at', 'updated_at', 'email_verified_at', 'locked_until', 'last_login_at', 'password_changed_at'],
  'auth.email_verification_tokens': ['created_at', 'expires_at', 'consumed_at', 'revoked_at'],
  'auth.password_reset_tokens': ['created_at', 'expires_at', 'consumed_at', 'revoked_at'],
  'auth.sessions': ['created_at', 'last_used_at', 'absolute_expires_at', 'revoked_at', 'updated_at'],
  'auth.audit_events': ['occurred_at'],
  'app.user_profiles': ['created_at', 'updated_at'],
  'app.health_profiles': ['created_at', 'updated_at'],
  'app.recipe_ratings': ['created_at', 'updated_at'],
  'app.guest_sessions': ['created_at', 'expires_at', 'last_seen_at'],
  'app.meal_plans': ['created_at', 'updated_at'],
};
/** email_outbox: Prisma wrote every column of 'sent'/'pending'/'retry_wait' rows. */
const OUTBOX_ALWAYS = ['created_at', 'payload_expires_at', 'next_attempt_at', 'sent_at'];
const OUTBOX_PRISMA_STATUS = ['updated_at', 'finished_at', 'payload_purged_at', 'lease_expires_at'];
const PRISMA_STATUSES = `status IN ('sent', 'pending', 'retry_wait')`;

/**
 * Expiry columns hold "write time + lifetime", so their value may lie after the fix even when
 * the row was written before it: they follow the row's created_at instead of their own value.
 */
const BY_CREATED_AT = new Set([
  'auth.email_verification_tokens.expires_at', 'auth.password_reset_tokens.expires_at',
  'auth.sessions.absolute_expires_at', 'app.guest_sessions.expires_at',
  'auth.email_outbox.payload_expires_at', 'auth.email_outbox.next_attempt_at',
]);

type Target = { table: string; column: string; where: string; anchor: string };

function targets(): Target[] {
  const list: Target[] = [];
  for (const [table, columns] of Object.entries(PRISMA_COLUMNS)) {
    for (const column of columns) list.push({ table, column, where: 'TRUE', anchor: column });
  }
  for (const column of OUTBOX_ALWAYS) list.push({ table: 'auth.email_outbox', column, where: 'TRUE', anchor: column });
  for (const column of OUTBOX_PRISMA_STATUS) {
    list.push({ table: 'auth.email_outbox', column, where: PRISMA_STATUSES, anchor: column });
  }
  // Columns that follow created_at must move before created_at itself does.
  return list
    .map((t) => ({ ...t, anchor: BY_CREATED_AT.has(`${t.table}.${t.column}`) ? 'created_at' : t.column }))
    .sort((a, b) => Number(a.anchor === a.column) - Number(b.anchor === b.column));
}

type Count = { column: string; shifted: number; ambiguous: number };

async function main() {
  const apply = process.env.APPLY === '1';
  const prisma = createPrismaClient();
  const q = async (sql: string) => Number(((await prisma.$queryRawUnsafe(sql)) as { n: bigint }[])[0].n);
  const count = async (): Promise<Count[]> => {
    const out: Count[] = [];
    for (const t of targets()) {
      out.push({
        column: `${t.table}.${t.column}${t.where === 'TRUE' ? '' : ' (sent/pending/retry_wait)'}${t.anchor === t.column ? '' : ' (by created_at)'}`,
        shifted: await q(`SELECT count(*) AS n FROM ${t.table} WHERE ${t.where} AND ${t.column} IS NOT NULL AND ${t.anchor} <= '${LAST_SHIFTED}'`),
        ambiguous: await q(
          `SELECT count(*) AS n FROM ${t.table} WHERE ${t.where} AND ${t.column} IS NOT NULL AND ${t.anchor} > '${LAST_SHIFTED}' AND ${t.anchor} < '${FIRST_RIGHT}'`),
      });
    }
    return out;
  };
  try {
    const before = await count();
    const outboxStatuses = (await prisma.$queryRawUnsafe(
      `SELECT status, count(*)::int AS n FROM auth.email_outbox WHERE created_at <= '${LAST_SHIFTED}' GROUP BY 1 ORDER BY 1`)) as Record<string, unknown>[];
    const ambiguous = before.reduce((s, c) => s + c.ambiguous, 0);
    const result: Record<string, unknown> = {
      apply, lastShifted: LAST_SHIFTED, firstRight: FIRST_RIGHT, shiftHours: 7,
      outboxStatusesBeforeCutoff: outboxStatuses,
      totalValuesToShift: before.reduce((s, c) => s + c.shifted, 0), ambiguousValues: ambiguous,
      columns: before.filter((c) => c.shifted || c.ambiguous),
    };
    // Guard against a second run: before the move, outbox rows expired by SQL now() show
    // updated_at - created_at = 420 min (measured); after it, 0.
    const anchor = (await prisma.$queryRawUnsafe(
      `SELECT round(extract(epoch FROM updated_at - created_at) / 60)::int AS minutes, count(*)::int AS n
       FROM auth.email_outbox WHERE status = 'expired' AND created_at <= '${LAST_SHIFTED}' GROUP BY 1 ORDER BY 1`)) as { minutes: number; n: number }[];
    result.expiredOutboxMinutes = anchor;
    const alreadyMoved = anchor.length === 0 || anchor.some((r) => r.minutes !== 420);
    const unknownStatus = outboxStatuses.some((r) => !['sent', 'expired', 'pending', 'retry_wait'].includes(String(r.status)));
    if (ambiguous > 0 || unknownStatus || alreadyMoved) {
      result.stopped = ambiguous > 0 ? 'values in the ambiguous gap'
        : unknownStatus ? 'outbox status not covered by the rules' : 'anchor rows are not 420 min apart (already moved?)';
    } else if (apply) {
      let updated = 0;
      await prisma.$transaction(async (tx) => {
        // One UPDATE per table moving every column at once: CHECK constraints such as
        // expires_at > created_at (with an upper bound) fail if the columns move one by one.
        // Every CASE reads the old values, so the anchors are the values before the move.
        const byTable = new Map<string, Target[]>();
        for (const t of targets()) byTable.set(t.table, [...(byTable.get(t.table) ?? []), t]);
        for (const [table, list] of byTable) {
          const cond = (t: Target) => `${t.where} AND ${t.anchor} <= '${LAST_SHIFTED}'`;
          const sets = list.map((t) => `${t.column} = CASE WHEN ${cond(t)} THEN ${t.column} + ${SHIFT} ELSE ${t.column} END`);
          const changedValues = await q(
            `SELECT (${list.map((t) => `count(*) FILTER (WHERE ${t.column} IS NOT NULL AND ${cond(t)})`).join(' + ')}) AS n FROM ${table}`);
          await tx.$executeRawUnsafe(
            `UPDATE ${table} SET ${sets.join(', ')} WHERE ${list.map((t) => `(${cond(t)})`).join(' OR ')}`);
          updated += changedValues;
        }
      }, { timeout: 60_000 });
      result.valuesShifted = updated;
      result.expiredOutboxMinutesAfter = await prisma.$queryRawUnsafe(
        `SELECT round(extract(epoch FROM updated_at - created_at) / 60)::int AS minutes, count(*)::int AS n
         FROM auth.email_outbox WHERE status = 'expired' GROUP BY 1 ORDER BY 1`);
    }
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
