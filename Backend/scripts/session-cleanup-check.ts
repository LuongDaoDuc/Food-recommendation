/**
 * Live check of chapter 89 (session and token cleanup) on the real PostgreSQL
 * database. No Backend or ML is needed.
 *
 * Creates one account demo.user.<run>cleanup@example.com, gives it sessions,
 * e-mail outbox rows and tokens that ended at different ages, and runs the
 * cleanup filters of SessionCleanupService restricted to that account (AND
 * userId), so no other row is ever deleted by this script. Rows of other
 * accounts that the running Backend WILL delete are only counted.
 * The account (and by cascade its rows) is deleted at the end.
 *
 * Writes Report/report_assets/session_cleanup_live_ch89.json (OUTPUT_NAME to change).
 */
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { DEFAULT_SESSION_RETENTION_DAYS, SessionCleanupService } from '../src/auth/session-cleanup.service';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const OUTPUT = process.env.OUTPUT_NAME ?? 'session_cleanup_live_ch89.json';
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}cleanup@example.com`;
const DAYS = DEFAULT_SESSION_RETENTION_DAYS;

const hash32 = () => new Uint8Array(randomBytes(32));
const ago = (now: number, days: number) => new Date(now - days * DAY_MS);

async function main() {
  const prisma: PrismaClient = createPrismaClient();
  const now = Date.now();
  const cutoff = new Date(now - DAYS * DAY_MS);
  const filters = SessionCleanupService.filters(cutoff);
  let userId: string | null = null;
  const out: Record<string, unknown> = {};
  try {
    // Rows of OTHER accounts the Backend will delete on its next start (count only).
    const others = async () => {
      const notDemo = { userId: { not: userId ?? randomUUID() } };
      return {
        sessions: await prisma.session.count({ where: { AND: [filters.session, notDemo] } }),
        emailVerificationTokens: await prisma.emailVerificationToken.count({ where: { AND: [filters.token, notDemo] } }),
        passwordResetTokens: await prisma.passwordResetToken.count({ where: { AND: [filters.token, notDemo] } }),
        sessionsTotal: await prisma.session.count({ where: notDemo }),
        emailVerificationTokensTotal: await prisma.emailVerificationToken.count({ where: notDemo }),
        passwordResetTokensTotal: await prisma.passwordResetToken.count({ where: notDemo }),
      };
    };
    out.otherAccountsBefore = await others();

    userId = (await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), {
      email: EMAIL, password: `${randomBytes(18).toString('base64url')}-1`, role: 'user',
    })).id;
    const uid = userId;

    // Sessions: [label, created days ago, absolute expiry days ago (negative = future), revoked days ago | null, expected]
    const sessionCases: Array<[string, number, number, number | null, 'deleted' | 'kept']> = [
      ['expired 31 days ago', 38, DAYS + 1, null, 'deleted'],
      ['expired 29 days ago', 36, DAYS - 1, null, 'kept'],
      ['revoked 31 days ago', 32, 25, DAYS + 1, 'deleted'],
      ['revoked 1 day ago, not expired', 2, -5, 1, 'kept'],
      ['active', 0, -7, null, 'kept'],
    ];
    const sessionIds: Record<string, string> = {};
    for (const [label, created, expires, revoked] of sessionCases) {
      const id = randomUUID();
      sessionIds[label] = id;
      await prisma.session.create({
        data: {
          id, userId: uid, refreshTokenHash: hash32(),
          createdAt: ago(now, created), lastUsedAt: ago(now, created),
          absoluteExpiresAt: ago(now, expires),
          revokedAt: revoked === null ? null : ago(now, revoked),
          revokeReason: revoked === null ? null : 'logout',
        },
      });
    }
    // An audit event linked to a session that will be deleted: the row must stay.
    const auditId = randomUUID();
    await prisma.auditEvent.create({
      data: {
        id: auditId, actorUserId: uid, targetUserId: uid, sessionId: sessionIds['expired 31 days ago'],
        eventType: 'demo.session_cleanup', outcome: 'success', occurredAt: ago(now, 38),
      },
    });

    // Tokens: [label, created days ago (null = now), state, expected]; expiry 20 min after creation.
    const tokenCases: Array<[string, number | null, 'unused' | 'consumed' | 'revoked', 'deleted' | 'kept']> = [
      ['expired 31 days ago, unused', DAYS + 1, 'unused', 'deleted'],
      ['consumed 31 days ago', DAYS + 1, 'consumed', 'deleted'],
      ['revoked 31 days ago', DAYS + 1, 'revoked', 'deleted'],
      ['expired 29 days ago, unused', DAYS - 1, 'unused', 'kept'],
      ['active', null, 'unused', 'kept'],
    ];
    const tokenIds: Record<'verify_email' | 'password_reset', Record<string, string>> = { verify_email: {}, password_reset: {} };
    for (const type of ['verify_email', 'password_reset'] as const) {
      for (const [label, createdDays, state] of tokenCases) {
        const created = createdDays === null ? new Date(now - MIN_MS) : ago(now, createdDays);
        const expires = new Date(created.getTime() + 20 * MIN_MS);
        const usedAt = new Date(created.getTime() + 5 * MIN_MS);
        const outboxId = randomUUID();
        // Finished outbox row without payload, so the e-mail worker never picks it up.
        await prisma.emailOutbox.create({
          data: {
            id: outboxId, userId: uid, messageType: type, status: 'expired',
            payloadExpiresAt: expires, payloadPurgedAt: expires, createdAt: created, finishedAt: expires,
          },
        });
        const id = randomUUID();
        tokenIds[type][label] = id;
        const data = {
          id, userId: uid, outboxId, tokenHash: hash32(), createdAt: created, expiresAt: expires,
          consumedAt: state === 'consumed' ? usedAt : null, revokedAt: state === 'revoked' ? usedAt : null,
        };
        if (type === 'verify_email') await prisma.emailVerificationToken.create({ data });
        else await prisma.passwordResetToken.create({ data });
      }
    }

    // The cleanup, restricted to this account.
    const mine = { userId: uid };
    const deleted = {
      sessions: (await prisma.session.deleteMany({ where: { AND: [filters.session, mine] } })).count,
      emailVerificationTokens: (await prisma.emailVerificationToken.deleteMany({ where: { AND: [filters.token, mine] } })).count,
      passwordResetTokens: (await prisma.passwordResetToken.deleteMany({ where: { AND: [filters.token, mine] } })).count,
    };

    const exists = async (kind: 'session' | 'verify_email' | 'password_reset', id: string) =>
      kind === 'session' ? (await prisma.session.count({ where: { id } })) === 1
        : kind === 'verify_email' ? (await prisma.emailVerificationToken.count({ where: { id } })) === 1
          : (await prisma.passwordResetToken.count({ where: { id } })) === 1;
    const cases: Array<{ table: string; case: string; expected: string; actual: string; ok: boolean }> = [];
    for (const [label, , , , expected] of sessionCases) {
      const actual = (await exists('session', sessionIds[label])) ? 'kept' : 'deleted';
      cases.push({ table: 'sessions', case: label, expected, actual, ok: actual === expected });
    }
    for (const type of ['verify_email', 'password_reset'] as const) {
      for (const [label, , , expected] of tokenCases) {
        const actual = (await exists(type, tokenIds[type][label])) ? 'kept' : 'deleted';
        cases.push({
          table: type === 'verify_email' ? 'email_verification_tokens' : 'password_reset_tokens',
          case: label, expected, actual, ok: actual === expected,
        });
      }
    }
    const audit = await prisma.auditEvent.findUnique({ where: { id: auditId }, select: { sessionId: true } });
    out.retentionDays = DAYS;
    out.deleted = deleted;
    out.cases = cases;
    out.allCasesAsExpected = cases.every((c) => c.ok);
    out.auditEventOfDeletedSession = { rowKept: audit !== null, sessionIdNow: audit === null ? 'row missing' : audit.sessionId };
    out.accountStillExists = (await prisma.user.count({ where: { id: uid } })) === 1;
    out.otherAccountsAfter = await others();
    for (const c of cases) console.log(c.ok ? 'ok  ' : 'FAIL', c.table, '|', c.case, '->', c.actual);
  } finally {
    if (userId) {
      await prisma.auditEvent.deleteMany({ where: { OR: [{ actorUserId: userId }, { targetUserId: userId }] } });
      // Tokens restrict their outbox rows: delete them first, the user cascade does the rest.
      await prisma.emailVerificationToken.deleteMany({ where: { userId } });
      await prisma.passwordResetToken.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      out.demoAccountDeleted = (await prisma.user.count({ where: { id: userId } })) === 0;
    }
    await prisma.$disconnect();
  }
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT);
  writeFileSync(file, JSON.stringify({
    generatedUtc: new Date().toISOString(),
    note: 'One demo account, deleted afterwards. Deletes were restricted to it (AND userId); rows of other '
      + 'accounts were only counted (otherAccounts*: rows the running Backend will delete with the default '
      + `${DAYS} days, and table totals).`,
    ...out,
  }, null, 2), 'utf8');
  console.log('Saved', file, 'all as expected:', out.allCasesAsExpected);
}

main().catch((error) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : 'failed');
  process.exit(1);
});
