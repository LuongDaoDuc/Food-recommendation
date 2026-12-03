import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { DAY_MS } from './guest-session.service';

export const DEFAULT_AUDIT_RETENTION_DAYS = 180;
/** How often old audit events are deleted while the server runs. */
export const AUDIT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes audit events older than AUDIT_RETENTION_DAYS (user decision,
 * chapter 77). Runs once at startup and then once a day. A failed run is
 * logged and retried on the next tick; it never stops the server.
 */
@Injectable()
export class AuditCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('AuditCleanup');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), AUDIT_CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(now: Date = new Date()): Promise<number> {
    const days = Number(this.config.get('AUDIT_RETENTION_DAYS', DEFAULT_AUDIT_RETENTION_DAYS));
    try {
      const { count } = await this.prisma.auditEvent.deleteMany({
        where: { occurredAt: { lt: new Date(now.getTime() - days * DAY_MS) } },
      });
      if (count > 0) this.logger.log(`Deleted ${count} audit event(s) older than ${days} day(s).`);
      return count;
    } catch {
      this.logger.warn('Audit cleanup failed; will retry on the next run.');
      return 0;
    }
  }
}
