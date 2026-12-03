import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { DAY_MS } from './guest-session.service';

export const DEFAULT_SESSION_RETENTION_DAYS = 30;
/** How often old sessions and tokens are deleted while the server runs. */
export const SESSION_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface SessionCleanupResult {
  sessions: number;
  emailVerificationTokens: number;
  passwordResetTokens: number;
}

/**
 * Deletes account sessions and one-time e-mail tokens that stopped working more
 * than SESSION_RETENTION_DAYS ago (chapter 89, user decision 2026-12-02, default
 * 30 days; the rest of B6). A row is deleted only when every way it could still
 * be used has ended long enough ago:
 *   - session: absolute expiry, or revocation (sign-out, reuse, password change), is
 *     older than the cut-off. Active sessions are never touched.
 *   - verification / password-reset token: expired, consumed or revoked before
 *     the cut-off. The resend cool-down reads only the newest token of a user
 *     (minutes old), so it is not affected.
 * Audit events keep their rows: their session link becomes NULL (onDelete
 * SetNull), accepted by the user. Accounts are never deleted here.
 * Runs once at startup and then once a day; a failed run is logged and retried
 * on the next tick, it never stops the server.
 */
@Injectable()
export class SessionCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('SessionCleanup');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  get retentionDays(): number {
    return Number(this.config.get('SESSION_RETENTION_DAYS', DEFAULT_SESSION_RETENTION_DAYS));
  }

  onApplicationBootstrap(): void {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), SESSION_CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Where-clauses of one run (also used by the tests and scripts/session-cleanup-check.ts). */
  static filters(cutoff: Date) {
    const ended = { lt: cutoff };
    const token = { OR: [{ expiresAt: ended }, { consumedAt: ended }, { revokedAt: ended }] };
    return {
      session: { OR: [{ absoluteExpiresAt: ended }, { revokedAt: ended }] },
      token,
    };
  }

  async runOnce(now: Date = new Date()): Promise<SessionCleanupResult> {
    const days = this.retentionDays;
    const where = SessionCleanupService.filters(new Date(now.getTime() - days * DAY_MS));
    try {
      // Independent deletes: a partial run is harmless and finished on the next tick.
      const sessions = await this.prisma.session.deleteMany({ where: where.session });
      const verification = await this.prisma.emailVerificationToken.deleteMany({ where: where.token });
      const reset = await this.prisma.passwordResetToken.deleteMany({ where: where.token });
      const result = {
        sessions: sessions.count,
        emailVerificationTokens: verification.count,
        passwordResetTokens: reset.count,
      };
      if (result.sessions + result.emailVerificationTokens + result.passwordResetTokens > 0) {
        this.logger.log(
          `Deleted ${result.sessions} session(s), ${result.emailVerificationTokens} verification token(s) and `
            + `${result.passwordResetTokens} password-reset token(s) ended more than ${days} day(s) ago.`,
        );
      }
      return result;
    } catch {
      this.logger.warn('Session cleanup failed; will retry on the next run.');
      return { sessions: 0, emailVerificationTokens: 0, passwordResetTokens: 0 };
    }
  }
}
