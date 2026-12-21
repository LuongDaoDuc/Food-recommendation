import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from './access';
import { AccountSessionDto } from './dto/account-session.dto';
import { isLocked, recordFailedPassword } from './failed-password';
import { PasswordHasher } from './password-hasher.service';
import { USABLE_ADMIN } from './usable-admin';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const INVALID_SESSION_MESSAGE = 'Session is no longer valid; sign in again.';

type AuditInput = {
  eventType: string;
  outcome: 'success' | 'failure' | 'blocked';
  actorUserId?: string | null;
  targetUserId?: string | null;
  sessionId?: string | null;
  metadata?: Prisma.InputJsonObject;
};

export interface DeletedAccountSummary {
  mealPlans: number;
  ratings: number;
  sessions: number;
}

/**
 * Self-service account management (chapter 43): the signed-in user's
 * devices (active sessions) and deleting the account.
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  /** Active sessions (not revoked, not expired), most recently used first. */
  async listSessions(principal: AuthenticatedUser, now = new Date()): Promise<AccountSessionDto[]> {
    const rows = await withDatabase(() =>
      this.prisma.session.findMany({
        where: { userId: principal.id, revokedAt: null, absoluteExpiresAt: { gt: now } },
        orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
        take: 100,
        select: { id: true, deviceLabel: true, createdAt: true, lastUsedAt: true, absoluteExpiresAt: true },
      }),
    );
    return rows.map((row) => ({
      id: row.id,
      deviceLabel: row.deviceLabel,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt.toISOString(),
      expiresAt: row.absoluteExpiresAt.toISOString(),
      current: row.id === principal.sessionId,
    }));
  }

  /**
   * Sign one other device out (revoke_reason user_revoke). Its access token
   * stops working at the next request (SessionValidator). The current session
   * must use /auth/logout (400 current_session); a session that is not the
   * caller's, already revoked or expired gives 404 (no enumeration).
   */
  async revokeSession(principal: AuthenticatedUser, sessionId: string, now = new Date()): Promise<void> {
    if (sessionId.toLowerCase() === principal.sessionId.toLowerCase()) {
      throw new BadRequestException({
        code: 'current_session',
        message: 'Use /auth/logout to end the current session.',
      });
    }
    await this.transaction(async (tx) => {
      const revoked = await tx.session.updateMany({
        where: { id: sessionId, userId: principal.id, revokedAt: null, absoluteExpiresAt: { gt: now } },
        data: { revokedAt: now, revokeReason: 'user_revoke' },
      });
      if (revoked.count !== 1) {
        throw new NotFoundException({ code: 'session_not_found', message: 'Session not found.' });
      }
      await this.audit(tx, {
        eventType: 'auth.session_revoked',
        outcome: 'success',
        actorUserId: principal.id,
        targetUserId: principal.id,
        sessionId: principal.sessionId,
        metadata: { revokedSessionId: sessionId },
      });
    });
  }

  /** Sign out every other device; the current session stays. */
  async revokeOtherSessions(principal: AuthenticatedUser, now = new Date()): Promise<number> {
    let count = 0;
    await this.transaction(async (tx) => {
      const revoked = await tx.session.updateMany({
        where: { userId: principal.id, revokedAt: null, id: { not: principal.sessionId } },
        data: { revokedAt: now, revokeReason: 'user_revoke' },
      });
      count = revoked.count;
      await this.audit(tx, {
        eventType: 'auth.sessions_revoked_others',
        outcome: 'success',
        actorUserId: principal.id,
        targetUserId: principal.id,
        sessionId: principal.sessionId,
        metadata: { sessionsRevoked: revoked.count },
      });
    });
    return count;
  }

  /**
   * Permanently delete the signed-in account after re-checking the password.
   * Removes sessions, tokens, e-mail outbox rows, preferences, the health
   * profile, ratings and meal plans (FK cascades). Audit rows stay, with the
   * account columns set to NULL by the existing ON DELETE SET NULL; the
   * deletion itself is audited without any identifier of the person.
   * The last admin who can sign in cannot delete itself (409 last_admin).
   * A wrong password counts toward the login lockout; while the account is
   * locked the right password gives the same 400 (chapter 77).
   */
  async deleteAccount(
    principal: AuthenticatedUser,
    currentPassword: string,
  ): Promise<DeletedAccountSummary> {
    const stored = await withDatabase(() =>
      this.prisma.user.findUnique({ where: { id: principal.id }, select: { passwordHash: true, lockedUntil: true } }),
    );
    if (!stored) {
      throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
    }
    const passwordMatches = await this.passwordHasher.verify(stored.passwordHash, currentPassword);
    if (!passwordMatches || isLocked(stored.lockedUntil)) {
      await withDatabase(() =>
        recordFailedPassword(this.prisma, (event) => this.auditQuietly(event), principal.id, stored.lockedUntil, {
          eventType: 'auth.account_delete',
          sessionId: principal.sessionId,
        }),
      );
      throw new BadRequestException({
        code: 'invalid_current_password',
        message: 'The current password is incorrect.',
      });
    }

    let summary: DeletedAccountSummary = { mealPlans: 0, ratings: 0, sessions: 0 };
    await this.transaction(async (tx) => {
      // The password must not have changed since it was checked above.
      const user = await tx.user.findFirst({
        where: { id: principal.id, passwordHash: stored.passwordHash },
        select: { role: true, isActive: true },
      });
      if (!user) {
        throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
      }
      if (user.role === 'admin') {
        const others = await tx.user.count({ where: { ...USABLE_ADMIN, id: { not: principal.id } } });
        if (others === 0) {
          throw new ConflictException({ code: 'last_admin', message: 'This is the last admin who can sign in.' });
        }
      }
      // Ch.158: a payment still open at VNPay could be paid after the account is gone, and then the money is taken
      // with nobody to give Premium to. It is open for PAYMENT_TTL_MINUTES at most, so the person waits that long.
      const waiting = await tx.payment.findFirst({
        where: { userId: principal.id, status: 'pending', expiresAt: { gt: new Date() } },
        orderBy: { expiresAt: 'desc' }, select: { expiresAt: true },
      });
      if (waiting) {
        throw new ConflictException({
          code: 'account_delete_payment_pending',
          message: 'A payment of this account is still open; finish it or wait until it expires, then delete the account.',
          details: { expiresAt: waiting.expiresAt.toISOString() },
        });
      }
      const mealPlans = await tx.mealPlan.count({ where: { userId: principal.id } });
      const ratings = await tx.recipeRating.count({ where: { userId: principal.id } });
      const sessions = await tx.session.count({ where: { userId: principal.id } });
      const healthProfile = await tx.healthProfile.count({ where: { userId: principal.id } });
      // Token rows reference the outbox with ON DELETE RESTRICT, so they go first.
      await tx.emailVerificationToken.deleteMany({ where: { userId: principal.id } });
      await tx.passwordResetToken.deleteMany({ where: { userId: principal.id } });
      await tx.emailOutbox.deleteMany({ where: { userId: principal.id } });
      await tx.user.delete({ where: { id: principal.id } });
      await this.audit(tx, {
        eventType: 'auth.account_deleted',
        outcome: 'success',
        metadata: { role: user.role, mealPlans, ratings, sessions, healthProfile: healthProfile > 0 },
      });
      summary = { mealPlans, ratings, sessions };
    });
    return summary;
  }

  // -------------------------------------------------------------------------
  private async transaction(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (
        error instanceof BadRequestException ||
        error instanceof ConflictException ||
        error instanceof NotFoundException ||
        error instanceof UnauthorizedException
      ) {
        throw error;
      }
      rethrowDatabaseError(error);
    }
  }

  private async audit(client: Pick<Prisma.TransactionClient, 'auditEvent'>, event: AuditInput): Promise<void> {
    await client.auditEvent.create({
      data: {
        id: randomUUID(),
        actorUserId: event.actorUserId ?? null,
        targetUserId: event.targetUserId ?? null,
        sessionId: event.sessionId ?? null,
        eventType: event.eventType,
        outcome: event.outcome,
        metadata: event.metadata ?? {},
      },
    });
  }

  private async auditQuietly(event: AuditInput): Promise<void> {
    try {
      await this.audit(this.prisma, event);
    } catch {
      this.logger.warn(`Audit write failed (${event.eventType}).`);
    }
  }
}
