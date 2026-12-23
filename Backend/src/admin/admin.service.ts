import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { USABLE_ADMIN } from '../auth/usable-admin';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { ACTIVE_HEALTH_SHARING } from '../privacy/health-sharing';
import { activeSubscription } from '../subscriptions/subscriptions';
import { refundQuote } from '../payments/payments';
import {
  AdminStatsDto,
  AdminUserDto,
  AdminUserListDto,
  AuditEventListDto,
  AuditQueryDto,
  ListUsersQueryDto,
  UserStatus,
} from './dto/admin.dto';

/** Account fields an admin may see. No password, token, profile or health data. */
const USER_SELECT = (now: Date) =>
  ({
    id: true,
    emailNormalized: true,
    emailDisplay: true,
    role: true,
    isActive: true,
    emailVerifiedAt: true,
    lockedUntil: true,
    createdAt: true,
    lastLoginAt: true,
    _count: {
      select: {
        sessions: { where: { revokedAt: null, absoluteExpiresAt: { gt: now } } },
        healthSharing: { where: ACTIVE_HEALTH_SHARING },
        // Ch.144: Free or Premium at `now`, for the Accounts table (a payment complaint starts there).
        subscriptions: { where: activeSubscription(now) },
      },
    },
    // Ch.171: periods not refunded and not over, with what was paid for them, so disabling an account or making it an
    // administrator says what Premium it still has and the unused part that could be refunded first.
    subscriptions: {
      where: { refundedAt: null, endsAt: { gt: now } },
      select: { startsAt: true, endsAt: true, payments: { where: { status: 'paid' }, select: { amountVnd: true } } },
    },
  }) satisfies Prisma.UserSelect;

type UserRow = Prisma.UserGetPayload<{ select: ReturnType<typeof USER_SELECT> }>;

/** The e-mail shown for the two people of an audit event. */
const EMAIL_SELECT = { select: { emailDisplay: true, emailNormalized: true } } as const;
const emailOf = (user: { emailDisplay: string | null; emailNormalized: string } | null): string | null =>
  user ? (user.emailDisplay ?? user.emailNormalized) : null;

/**
 * The status of an account is the first that applies: disabled, locked,
 * unverified, active. The filters, the counts and the web's Status column use
 * this order, so every account is in exactly one group (chapter 77).
 */
export function statusWhere(status: UserStatus, now: Date): Prisma.UserWhereInput {
  const notLocked: Prisma.UserWhereInput = { OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] };
  switch (status) {
    case 'disabled': return { isActive: false };
    case 'locked': return { isActive: true, lockedUntil: { gt: now } };
    case 'unverified': return { isActive: true, emailVerifiedAt: null, ...notLocked };
    case 'active': return { isActive: true, emailVerifiedAt: { not: null }, ...notLocked };
  }
}

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async listUsers(query: ListUsersQueryDto, now = new Date()): Promise<AdminUserListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.UserWhereInput = query.status ? statusWhere(query.status, now) : {};
    if (query.q) where.emailNormalized = { contains: query.q };
    if (query.role) where.role = query.role;
    if (query.sharesHealth) where.healthSharing = { some: ACTIVE_HEALTH_SHARING };
    if (query.tier === 'premium') where.subscriptions = { some: activeSubscription(now) };
    if (query.tier === 'free') where.subscriptions = { none: activeSubscription(now) };
    const [total, rows] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.user.count({ where }),
        this.prisma.user.findMany({
          where,
          select: USER_SELECT(now),
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]),
    );
    return { items: rows.map((row) => toDto(row, now)), page, limit, total };
  }

  async getUser(id: string, now = new Date()): Promise<AdminUserDto> {
    const row = await withDatabase(() =>
      this.prisma.user.findUnique({ where: { id }, select: USER_SELECT(now) }),
    );
    if (!row) throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
    return toDto(row, now);
  }

  /**
   * Disable or re-enable an account. Disabling bumps auth_version and
   * revokes every session, so the user's access ends on the next request.
   */
  async setStatus(actorId: string, id: string, isActive: boolean, reason: string): Promise<AdminUserDto> {
    const now = new Date();
    await this.serializable(async (tx) => {
      const user = await this.findForChange(tx, id);
      if (user.isActive === isActive) return;
      if (!isActive) {
        if (id === actorId) throw new ConflictException({ code: 'cannot_disable_self', message: 'You cannot disable your own account.' });
        if (user.role === 'admin') await this.assertAnotherActiveAdmin(tx, id);
      }
      await tx.user.update({
        where: { id },
        data: isActive ? { isActive: true } : { isActive: false, authVersion: { increment: 1 } },
      });
      const revoked = isActive ? 0 : await this.revokeAll(tx, id, 'account_disabled', now);
      await this.audit(tx, actorId, id, isActive ? 'admin.user_enabled' : 'admin.user_disabled', {
        reason, sessionsRevoked: revoked,
      });
    });
    return this.getUser(id, now);
  }

  /**
   * Change the role; the user must sign in again (auth_version bump + sessions
   * revoked). Only an active, verified account can become an admin: the others
   * cannot sign in (409 admin_ineligible).
   */
  async setRole(actorId: string, id: string, role: string, reason: string): Promise<AdminUserDto> {
    const now = new Date();
    await this.serializable(async (tx) => {
      const user = await this.findForChange(tx, id);
      if (user.role === role) return;
      if (user.role === 'admin') {
        if (id === actorId) throw new ConflictException({ code: 'cannot_demote_self', message: 'You cannot remove your own admin role.' });
        await this.assertAnotherActiveAdmin(tx, id);
      }
      if (role === 'admin' && (!user.isActive || user.emailVerifiedAt === null)) {
        throw new ConflictException({
          code: 'admin_ineligible',
          message: 'Only an active account with a verified e-mail address can become an admin.',
          details: { reason: user.isActive ? 'not_verified' : 'account_disabled' },
        });
      }
      await tx.user.update({ where: { id }, data: { role, authVersion: { increment: 1 } } });
      const revoked = await this.revokeAll(tx, id, 'role_changed', now);
      await this.audit(tx, actorId, id, 'admin.role_changed', {
        reason, from: user.role, to: role, sessionsRevoked: revoked,
      });
    });
    return this.getUser(id, now);
  }

  /** Clear a temporary lock caused by wrong passwords. */
  async unlock(actorId: string, id: string, reason: string): Promise<AdminUserDto> {
    const now = new Date();
    await this.serializable(async (tx) => {
      await this.findForChange(tx, id);
      await tx.user.update({ where: { id }, data: { lockedUntil: null, failedLoginCount: 0 } });
      await this.audit(tx, actorId, id, 'admin.user_unlocked', { reason });
    });
    return this.getUser(id, now);
  }

  /** Sign the user out everywhere without disabling the account. */
  async revokeSessions(actorId: string, id: string, reason: string): Promise<AdminUserDto> {
    const now = new Date();
    await this.serializable(async (tx) => {
      await this.findForChange(tx, id);
      const revoked = await this.revokeAll(tx, id, 'admin_revoke', now);
      await this.audit(tx, actorId, id, 'admin.sessions_revoked', { reason, sessionsRevoked: revoked });
    });
    return this.getUser(id, now);
  }

  async auditEvents(query: AuditQueryDto): Promise<AuditEventListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const where: Prisma.AuditEventWhereInput = {};
    if (query.userId) where.OR = [{ actorUserId: query.userId }, { targetUserId: query.userId }];
    if (query.type) where.eventType = { startsWith: query.type };
    const [total, rows] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.auditEvent.count({ where }),
        this.prisma.auditEvent.findMany({
          where,
          // Events of one transaction can share a time; the id keeps pages stable.
          orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true, occurredAt: true, eventType: true, outcome: true,
            actorUserId: true, targetUserId: true, metadata: true,
            actorUser: EMAIL_SELECT, targetUser: EMAIL_SELECT,
          },
        }),
      ]),
    );
    return {
      items: rows.map(({ actorUser, targetUser, ...event }) => ({
        ...event,
        occurredAt: event.occurredAt.toISOString(),
        actorEmail: emailOf(actorUser),
        targetEmail: emailOf(targetUser),
      })),
      page,
      limit,
      total,
    };
  }

  /** Aggregate counts only (no per-user data). */
  async stats(now = new Date()): Promise<AdminStatsDto> {
    const day = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [users, admins, active, disabled, unverified, lockedNow, activeSessions, mealPlans, ratings, audit24h, deadLetter] =
      await withDatabase(() =>
        this.prisma.$transaction([
          this.prisma.user.count(),
          this.prisma.user.count({ where: { role: 'admin' } }),
          this.prisma.user.count({ where: statusWhere('active', now) }),
          this.prisma.user.count({ where: statusWhere('disabled', now) }),
          this.prisma.user.count({ where: statusWhere('unverified', now) }),
          this.prisma.user.count({ where: statusWhere('locked', now) }),
          this.prisma.session.count({ where: { revokedAt: null, absoluteExpiresAt: { gt: now } } }),
          this.prisma.mealPlan.count(),
          this.prisma.recipeRating.count(),
          this.prisma.auditEvent.count({ where: { occurredAt: { gte: day } } }),
          this.prisma.emailOutbox.count({ where: { status: 'dead_letter' } }),
        ]),
      );
    return {
      users, admins, active, disabled, unverified, lockedNow,
      activeSessions, mealPlans, ratings, auditEventsLast24h: audit24h, emailDeadLetter: deadLetter,
    };
  }

  // -------------------------------------------------------------------------
  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof ConflictException || error instanceof NotFoundException) throw error;
      rethrowDatabaseError(error);
    }
  }

  private async findForChange(tx: Prisma.TransactionClient, id: string) {
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, role: true, isActive: true, emailVerifiedAt: true } });
    if (!user) throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
    return user;
  }

  /** Design chapter 8: never leave the system without an admin who can sign in. */
  private async assertAnotherActiveAdmin(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const others = await tx.user.count({ where: { ...USABLE_ADMIN, id: { not: id } } });
    if (others === 0) throw new ConflictException({ code: 'last_admin', message: 'This is the last admin who can sign in.' });
  }

  private async revokeAll(tx: Prisma.TransactionClient, userId: string, reason: string, now: Date): Promise<number> {
    const result = await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokeReason: reason },
    });
    return result.count;
  }

  private async audit(
    tx: Prisma.TransactionClient,
    actorId: string,
    targetId: string,
    eventType: string,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    await tx.auditEvent.create({
      data: {
        id: randomUUID(),
        actorUserId: actorId,
        targetUserId: targetId,
        eventType,
        outcome: 'success',
        metadata,
      },
    });
  }
}

/**
 * Ch.171: the end of the last period not refunded, and the unused part of the paid ones (refundQuote, as a refund
 * would suggest). Periods given without a payment (scripts) have nothing to refund.
 */
export function premiumLeft(periods: UserRow['subscriptions'], now: Date): AdminUserDto['premium'] {
  if (periods.length === 0) return null;
  const until = new Date(Math.max(...periods.map((p) => p.endsAt.getTime())));
  const refundableVnd = periods.reduce(
    (sum, p) => sum + p.payments.reduce((s, pay) => s + refundQuote(pay.amountVnd, p, now).suggestedVnd, 0), 0,
  );
  return { until: until.toISOString(), refundableVnd };
}

function toDto(row: UserRow, now: Date): AdminUserDto {
  return {
    id: row.id,
    email: row.emailDisplay ?? row.emailNormalized,
    role: row.role,
    isActive: row.isActive,
    emailVerified: row.emailVerifiedAt !== null,
    // Signing in does not clear an old lock, so one that has ended is not reported.
    lockedUntil: row.lockedUntil && row.lockedUntil > now ? row.lockedUntil.toISOString() : null,
    activeSessions: row._count.sessions,
    sharesHealth: row._count.healthSharing > 0,
    tier: row._count.subscriptions > 0 ? 'premium' : 'free',
    premium: premiumLeft(row.subscriptions, now),
    createdAt: row.createdAt.toISOString(),
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
  };
}
