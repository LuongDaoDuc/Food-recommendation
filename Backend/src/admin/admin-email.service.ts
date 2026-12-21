import {
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import {
  EmailOutboxItemDto,
  EmailOutboxListDto,
  EmailOutboxQueryDto,
  EmailOutboxSummaryDto,
  EmailResendResultDto,
  OUTBOX_RESENDABLE,
  OUTBOX_STATUSES,
} from './dto/admin.dto';

/** Delivery metadata only. The encrypted payload and tokens are never selected. */
const OUTBOX_SELECT = {
  id: true,
  userId: true,
  messageType: true,
  status: true,
  attemptCount: true,
  maxAttempts: true,
  lastErrorCode: true,
  createdAt: true,
  updatedAt: true,
  nextAttemptAt: true,
  finishedAt: true,
  payloadExpiresAt: true,
  payloadPurgedAt: true,
  user: { select: { emailDisplay: true, emailNormalized: true, isActive: true, emailVerifiedAt: true } },
} satisfies Prisma.EmailOutboxSelect;

type OutboxRow = Prisma.EmailOutboxGetPayload<{ select: typeof OUTBOX_SELECT }>;

export type IneligibleReason = 'account_disabled' | 'already_verified' | 'not_verified' | 'guest_answer' | 'reminder';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const DAY_MS = 24 * 60 * 60 * 1000;

/** Why the account can no longer receive this kind of link (null = it can). */
export function ineligibleReason(
  messageType: string,
  user: { isActive: boolean; emailVerifiedAt: Date | null } | null,
): IneligibleReason | null {
  // Ch.132: the answer to a guest; the address was deleted when it was queued.
  if (!user || messageType === 'support_reply') return 'guest_answer';
  // Ch.151: a reminder belongs to its day; the next plan's last day brings a new one.
  if (messageType === 'plan_reminder') return 'reminder';
  if (!user.isActive) return 'account_disabled';
  if (messageType === 'verify_email' && user.emailVerifiedAt !== null) return 'already_verified';
  if (messageType === 'password_reset' && user.emailVerifiedAt === null) return 'not_verified';
  return null;
}

/**
 * Admin view of auth.email_outbox (ch.42).
 *
 * A failed message cannot be re-sent as is: its payload (recipient + raw
 * token) is purged when the row reaches dead_letter/expired, and the DB keeps
 * only the token digest. "Resend" therefore issues a NEW link through the
 * same code path as self-service resend / forgot-password (older unused
 * tokens revoked), and only once per failure: a newer message of the same
 * type for the user supersedes the failed row.
 */
@Injectable()
export class AdminEmailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  async list(query: EmailOutboxQueryDto): Promise<EmailOutboxListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.EmailOutboxWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.type) where.messageType = query.type;
    if (query.userId) where.userId = query.userId;
    const [total, rows] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.emailOutbox.count({ where }),
        this.prisma.emailOutbox.findMany({
          where,
          select: OUTBOX_SELECT,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]),
    );
    const superseded = await this.supersededIds(rows);
    return { items: rows.map((r) => toItem(r, superseded.has(r.id))), page, limit, total };
  }

  async summary(now = new Date()): Promise<EmailOutboxSummaryDto> {
    const [groups, deadLetterLast24h, errors, oldest] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.emailOutbox.groupBy({ by: ['status'], orderBy: { status: 'asc' }, _count: { _all: true } }),
        this.prisma.emailOutbox.count({
          where: { status: 'dead_letter', finishedAt: { gte: new Date(now.getTime() - DAY_MS) } },
        }),
        this.prisma.emailOutbox.groupBy({
          by: ['lastErrorCode'],
          where: { status: 'dead_letter' },
          orderBy: { _count: { lastErrorCode: 'desc' } },
          _count: { _all: true, lastErrorCode: true },
          take: 10,
        }),
        this.prisma.emailOutbox.findFirst({
          where: { status: { in: ['pending', 'retry_wait'] } },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        }),
      ]),
    );
    const byStatus: Record<string, number> = Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, 0]));
    for (const g of groups) byStatus[g.status] = countAll(g._count);
    return {
      byStatus,
      deadLetterLast24h,
      deadLetterErrors: errors
        .map((e) => ({ code: e.lastErrorCode, count: countAll(e._count) }))
        .sort((a, b) => b.count - a.count),
      oldestWaitingAt: oldest?.createdAt.toISOString() ?? null,
    };
  }

  /** Issue a fresh link for a dead_letter/expired message; audited as admin.email_resent. */
  async resend(actorId: string, id: string, reason: string): Promise<EmailResendResultDto> {
    this.auth.ensureEmailDeliveryAvailable();
    const now = new Date();
    let newId = '';
    try {
      await this.prisma.$transaction(async (tx) => {
        const row = await tx.emailOutbox.findUnique({ where: { id }, select: OUTBOX_SELECT });
        if (!row) throw new NotFoundException({ code: 'outbox_not_found', message: 'Outbox message not found.' });
        if (!(OUTBOX_RESENDABLE as readonly string[]).includes(row.status)) {
          throw new ConflictException({
            code: 'outbox_not_resendable',
            message: 'Only dead_letter or expired messages can be resent.',
            details: { status: row.status },
          });
        }
        const newer = await tx.emailOutbox.findFirst({
          where: { userId: row.userId, messageType: row.messageType, createdAt: { gt: row.createdAt } },
          orderBy: { createdAt: 'desc' },
          select: { id: true, status: true },
        });
        if (newer) {
          throw new ConflictException({
            code: 'outbox_superseded',
            message: 'A newer message of the same type already exists for this user.',
            details: { newerOutboxId: newer.id, newerStatus: newer.status },
          });
        }
        const ineligible = ineligibleReason(row.messageType, row.user);
        if (ineligible) {
          throw new ConflictException({
            code: 'outbox_recipient_ineligible',
            message: 'The account can no longer receive this kind of link.',
            details: { reason: ineligible },
          });
        }
        // ineligibleReason has ruled out guest answers (no user) above.
        const user = row.user as NonNullable<OutboxRow['user']>;
        const userId = row.userId as string;
        const recipient = user.emailDisplay ?? user.emailNormalized;
        newId = row.messageType === 'verify_email'
          ? await this.auth.issueVerificationEmail(tx, userId, recipient, now)
          : await this.auth.issuePasswordResetEmail(tx, userId, recipient, now);
        await tx.auditEvent.create({
          data: {
            id: randomUUID(),
            actorUserId: actorId,
            targetUserId: row.userId,
            eventType: 'admin.email_resent',
            outcome: 'success',
            metadata: {
              reason,
              outboxId: row.id,
              newOutboxId: newId,
              messageType: row.messageType,
              previousStatus: row.status,
              previousErrorCode: row.lastErrorCode,
            },
          },
        });
      }, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
    const created = await withDatabase(() =>
      this.prisma.emailOutbox.findUniqueOrThrow({ where: { id: newId }, select: OUTBOX_SELECT }),
    );
    return { previousOutboxId: id, outbox: toItem(created, false) };
  }

  /** Ids of rows that have a newer message of the same type for the same user. */
  private async supersededIds(rows: OutboxRow[]): Promise<Set<string>> {
    const candidates = rows.filter((r) => (OUTBOX_RESENDABLE as readonly string[]).includes(r.status));
    if (candidates.length === 0) return new Set();
    const newer = await withDatabase(() =>
      this.prisma.emailOutbox.findMany({
        where: {
          OR: candidates.map((r) => ({
            userId: r.userId, messageType: r.messageType, createdAt: { gt: r.createdAt },
          })),
        },
        select: { userId: true, messageType: true, createdAt: true },
      }),
    );
    return new Set(
      candidates
        .filter((r) => newer.some((n) =>
          n.userId === r.userId && n.messageType === r.messageType && n.createdAt > r.createdAt))
        .map((r) => r.id),
    );
  }
}

function countAll(count: unknown): number {
  return typeof count === 'object' && count !== null ? Number((count as { _all?: number })._all ?? 0) : 0;
}

function toItem(row: OutboxRow, superseded: boolean): EmailOutboxItemDto {
  return {
    id: row.id,
    userId: row.userId,
    email: row.user ? row.user.emailDisplay ?? row.user.emailNormalized : null,
    messageType: row.messageType,
    status: row.status,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    payloadExpiresAt: row.payloadExpiresAt.toISOString(),
    payloadPurged: row.payloadPurgedAt !== null,
    resendable:
      (OUTBOX_RESENDABLE as readonly string[]).includes(row.status) &&
      !superseded &&
      ineligibleReason(row.messageType, row.user) === null,
  };
}
