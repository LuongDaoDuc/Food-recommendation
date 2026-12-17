/**
 * Read-only diagnosis of "the reset / verification e-mail never arrives".
 * Prints (never writes) the state of auth.email_outbox and related rows for the
 * last HOURS hours (default 24). Never prints an e-mail address, token,
 * ciphertext or key; changes nothing in the database.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/email-outbox-diagnose.ts [--email you@example.com] [--hours 24]
 *
 * --email only checks whether that address matches an account that can
 * receive a reset (exists, active, verified); the address is not printed.
 */
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { normalizeEmail } from '../src/auth/account-provisioning';
import { config } from 'dotenv';
import { join } from 'node:path';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const hours = Number(arg('hours') ?? 24);
  const since = new Date(Date.now() - hours * 3600 * 1000);
  const prisma = createPrismaClient();
  try {
    console.log(`Window: last ${hours} h (since ${since.toISOString()})`);
    console.log(`EMAIL_DELIVERY in .env: ${process.env.EMAIL_DELIVERY ?? '(unset)'}`);

    const email = arg('email');
    if (email) {
      const user = await prisma.user.findUnique({
        where: { emailNormalized: normalizeEmail(email) },
        select: { id: true, isActive: true, emailVerifiedAt: true, role: true },
      });
      if (!user) {
        console.log('Account for --email: NOT FOUND (forgot-password silently does nothing).');
      } else {
        console.log(
          `Account for --email: found, role=${user.role}, active=${user.isActive}, `
            + `verified=${user.emailVerifiedAt !== null}`,
        );
        const tokens = await prisma.passwordResetToken.findMany({
          where: { userId: user.id, createdAt: { gte: since } },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true, consumedAt: true, revokedAt: true, outboxId: true },
        });
        console.log(`Reset tokens for this account in window: ${tokens.length}`);
        for (const t of tokens) {
          const row = t.outboxId
            ? await prisma.emailOutbox.findUnique({
                where: { id: t.outboxId },
                select: { status: true, attemptCount: true, lastErrorCode: true, finishedAt: true },
              })
            : null;
          console.log(
            `  ${t.createdAt.toISOString()} consumed=${t.consumedAt !== null} revoked=${t.revokedAt !== null} `
              + `outbox=${row ? `${row.status} attempts=${row.attemptCount} error=${row.lastErrorCode ?? '-'}` : 'none'}`,
          );
        }
      }
    }

    const rows = await prisma.emailOutbox.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        createdAt: true, messageType: true, status: true, attemptCount: true,
        maxAttempts: true, lastErrorCode: true, nextAttemptAt: true, finishedAt: true,
      },
    });
    console.log(`\nOutbox rows in window (newest 30): ${rows.length}`);
    for (const r of rows) {
      console.log(
        `  ${r.createdAt.toISOString()} ${r.messageType} ${r.status} attempts=${r.attemptCount}/${r.maxAttempts} `
          + `error=${r.lastErrorCode ?? '-'} next=${r.nextAttemptAt.toISOString()}`,
      );
    }

    // Raw values as PostgreSQL itself sees them (text, no driver conversion).
    const clock = await prisma.$queryRaw<Array<{ db_now: string; tz: string; js_now: string }>>`
      SELECT now()::text AS db_now, current_setting('TimeZone') AS tz, ${new Date().toISOString()}::text AS js_now`;
    console.log(`\nDB now(): ${clock[0].db_now}  DB TimeZone: ${clock[0].tz}  Node now: ${clock[0].js_now}`);
    const raw = await prisma.$queryRaw<
      Array<{ created: string; expires: string; finished: string | null; ttl_min: number }>
    >`
      SELECT created_at::text AS created, payload_expires_at::text AS expires, finished_at::text AS finished,
             round(extract(epoch FROM payload_expires_at - created_at) / 60)::int AS ttl_min
        FROM auth.email_outbox WHERE created_at >= ${since} ORDER BY created_at DESC LIMIT 5`;
    console.log('Raw outbox times (created | payload_expires | finished | ttl minutes):');
    for (const r of raw) console.log(`  ${r.created} | ${r.expires} | ${r.finished ?? '-'} | ${r.ttl_min}`);

    const requested = await prisma.auditEvent.count({
      where: { eventType: 'auth.password_reset_requested', occurredAt: { gte: since } },
    });
    console.log(`\nAudit auth.password_reset_requested in window: ${requested}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Diagnosis failed:', (error as Error).message);
  process.exit(1);
});
