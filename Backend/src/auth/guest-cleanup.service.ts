import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DEFAULT_GUEST_RETENTION_DAYS, GuestSessionService } from './guest-session.service';

/** How often expired guest data is purged while the server runs. */
export const GUEST_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Deletes guest sessions (and, by CASCADE, their meal plans) once they are
 * GUEST_RETENTION_DAYS past expires_at (user decisions, chapters 35 and 82). Runs once
 * at startup and then every GUEST_CLEANUP_INTERVAL_MS. A failed run is logged
 * and retried on the next tick; it never stops the server.
 */
@Injectable()
export class GuestCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('GuestCleanup');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly guests: GuestSessionService,
    private readonly config: ConfigService,
  ) {}

  get retentionDays(): number {
    return Number(this.config.get('GUEST_RETENTION_DAYS', DEFAULT_GUEST_RETENTION_DAYS));
  }

  onApplicationBootstrap(): void {
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), GUEST_CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(now: Date = new Date()): Promise<number> {
    try {
      const deleted = await this.guests.purgeExpired(this.retentionDays, now);
      if (deleted > 0) {
        this.logger.log(`Deleted ${deleted} guest session(s) expired more than ${this.retentionDays} day(s) ago.`);
      }
      return deleted;
    } catch {
      this.logger.warn('Guest cleanup failed; will retry on the next run.');
      return 0;
    }
  }
}
