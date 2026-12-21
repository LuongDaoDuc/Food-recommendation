import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { PrismaService } from '../../prisma/prisma.service';
import { OutboxMessageType, renderEmail, renderPlanReminder, renderSupportReply } from './email-templates';
import { classifyDeliveryError, MailTransport } from './mail-transport';
import { OutboxCrypto, OutboxDecryptError } from './outbox-crypto';

export const EMAIL_DELIVERY_CONTEXT = Symbol('EMAIL_DELIVERY_CONTEXT');

/** Everything the worker needs; null when EMAIL_DELIVERY is not 'smtp'. */
export interface EmailDeliveryContext {
  crypto: OutboxCrypto;
  transport: MailTransport;
  publicUrl: string;
  timeZone: string;
  intervalMs: number;
}

export const OUTBOX_BATCH_SIZE = 10;
export const OUTBOX_LEASE_SECONDS = 120;
export const OUTBOX_BACKOFF_BASE_MS = 30_000;
export const OUTBOX_BACKOFF_MAX_MS = 10 * 60_000;

/** Delay before attempt n+1 after n failed attempts: 30 s, 60 s, 120 s, … capped at 10 min. */
export function backoffMs(attemptCount: number): number {
  return Math.min(OUTBOX_BACKOFF_BASE_MS * 2 ** Math.max(0, attemptCount - 1), OUTBOX_BACKOFF_MAX_MS);
}

interface ClaimedRow {
  id: string;
  message_type: OutboxMessageType;
  attempt_count: number;
  max_attempts: number;
  payload_ciphertext: Buffer;
  payload_nonce: Buffer;
  wrapped_data_key: Buffer;
  encryption_key_id: string | null;
  payload_expires_at: Date;
}

export interface OutboxRunResult {
  sent: number;
  retried: number;
  deadLettered: number;
  cancelled: number;
  expired: number;
  reclaimed: number;
}

const PURGED = {
  payloadCiphertext: null,
  payloadNonce: null,
  wrappedDataKey: null,
} as const;

/**
 * Delivers auth.email_outbox rows written by EncryptedEmailOutbox.
 *
 * Each tick:
 *  1. stale leases (worker died mid-send) go back to retry_wait, or to
 *     dead_letter when no attempt is left;
 *  2. rows whose payload expired (= token expired) become 'expired';
 *  3. up to OUTBOX_BATCH_SIZE due rows are claimed with
 *     FOR UPDATE SKIP LOCKED (safe with several Backend processes) and sent.
 *
 * A row whose token was already revoked (newer resend) or consumed is
 * 'cancelled' instead of sent. Every terminal state purges the ciphertext.
 * Logs carry the outbox id and error code, never the recipient or token.
 */
@Injectable()
export class EmailOutboxWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('EmailOutbox');
  private readonly owner = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`.slice(0, 128);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<OutboxRunResult> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EMAIL_DELIVERY_CONTEXT) private readonly context: EmailDeliveryContext | null = null,
  ) {}

  get enabled(): boolean {
    return this.context !== null;
  }

  onApplicationBootstrap(): void {
    if (!this.context) return;
    this.logger.log(`SMTP delivery enabled; polling every ${this.context.intervalMs} ms.`);
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), this.context.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.context?.transport.close?.();
  }

  /** One tick; overlapping calls share the run in progress. */
  runOnce(): Promise<OutboxRunResult> {
    if (!this.running) {
      this.running = this.tick().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async tick(): Promise<OutboxRunResult> {
    const result: OutboxRunResult = { sent: 0, retried: 0, deadLettered: 0, cancelled: 0, expired: 0, reclaimed: 0 };
    if (!this.context) return result;
    try {
      result.reclaimed = await this.reclaimStaleLeases();
      result.deadLettered += await this.deadLetterExhaustedLeases();
      result.expired = await this.expireOverdue();
      const rows = await this.claim();
      for (const row of rows) {
        const outcome = await this.deliver(row);
        result[outcome] += 1;
      }
    } catch (error) {
      this.logger.warn(`Outbox tick failed (${(error as { code?: string }).code ?? 'error'}); will retry next tick.`);
    }
    return result;
  }

  private reclaimStaleLeases(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE auth.email_outbox
         SET status = 'retry_wait', lease_owner = NULL, lease_expires_at = NULL,
             next_attempt_at = now(), last_error_code = 'lease_expired', updated_at = now()
       WHERE status = 'processing' AND lease_expires_at < now() AND attempt_count < max_attempts`;
  }

  private deadLetterExhaustedLeases(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE auth.email_outbox
         SET status = 'dead_letter', lease_owner = NULL, lease_expires_at = NULL,
             payload_ciphertext = NULL, payload_nonce = NULL, wrapped_data_key = NULL,
             payload_purged_at = now(), finished_at = now(), last_error_code = 'lease_expired',
             updated_at = now()
       WHERE status = 'processing' AND lease_expires_at < now() AND attempt_count >= max_attempts`;
  }

  private expireOverdue(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE auth.email_outbox
         SET status = 'expired',
             payload_ciphertext = NULL, payload_nonce = NULL, wrapped_data_key = NULL,
             payload_purged_at = now(), finished_at = now(), updated_at = now()
       WHERE status IN ('pending', 'retry_wait') AND payload_expires_at <= now()`;
  }

  private claim(): Promise<ClaimedRow[]> {
    return this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE auth.email_outbox AS o
         SET status = 'processing', lease_owner = ${this.owner},
             lease_expires_at = now() + ${OUTBOX_LEASE_SECONDS}::int * interval '1 second',
             attempt_count = o.attempt_count + 1, updated_at = now()
       WHERE o.id IN (
             SELECT id FROM auth.email_outbox
              WHERE status IN ('pending', 'retry_wait')
                AND next_attempt_at <= now()
                AND payload_expires_at > now()
                AND payload_purged_at IS NULL
                AND attempt_count < max_attempts
              ORDER BY next_attempt_at
              LIMIT ${OUTBOX_BATCH_SIZE}
              FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.message_type, o.attempt_count, o.max_attempts,
                o.payload_ciphertext, o.payload_nonce, o.wrapped_data_key,
                o.encryption_key_id, o.payload_expires_at`;
  }

  private async tokenStillUsable(row: ClaimedRow): Promise<boolean> {
    // Ch.132: an answer has no token; it is sent until its payload expires.
    if (row.message_type === 'support_reply') return true;
    // Ch.151: a reminder is dropped if the account turned reminders off before it went out.
    if (row.message_type === 'plan_reminder') {
      const owner = await this.prisma.emailOutbox.findUnique({
        where: { id: row.id }, select: { user: { select: { isActive: true, emailPreference: { select: { planReminder: true } } } } },
      });
      return owner?.user?.isActive === true && owner.user.emailPreference?.planReminder === true;
    }
    const where = { outboxId: row.id };
    const select = { consumedAt: true, revokedAt: true } as const;
    const token =
      row.message_type === 'verify_email'
        ? await this.prisma.emailVerificationToken.findUnique({ where, select })
        : await this.prisma.passwordResetToken.findUnique({ where, select });
    return token !== null && token.consumedAt === null && token.revokedAt === null;
  }

  private async deliver(row: ClaimedRow): Promise<'sent' | 'retried' | 'deadLettered' | 'cancelled'> {
    const context = this.context as EmailDeliveryContext;
    if (!(await this.tokenStillUsable(row))) {
      await this.finish(row.id, 'cancelled', { lastErrorCode: 'token_inactive' });
      return 'cancelled';
    }

    let payload;
    try {
      payload = context.crypto.decrypt(row.id, row.message_type, {
        payloadCiphertext: row.payload_ciphertext,
        payloadNonce: row.payload_nonce,
        wrappedDataKey: row.wrapped_data_key,
        encryptionKeyId: row.encryption_key_id,
      });
    } catch (error) {
      const code = error instanceof OutboxDecryptError ? 'decrypt_failed' : 'payload_invalid';
      await this.finish(row.id, 'dead_letter', { lastErrorCode: code });
      this.logger.error(`Outbox ${row.id}: ${code}; moved to dead_letter.`);
      return 'deadLettered';
    }

    let email;
    if (row.message_type === 'plan_reminder') {
      if (typeof payload.planStart !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.planStart)) {
        await this.finish(row.id, 'dead_letter', { lastErrorCode: 'payload_invalid' });
        this.logger.error(`Outbox ${row.id}: payload_invalid; moved to dead_letter.`);
        return 'deadLettered';
      }
      email = renderPlanReminder({ publicUrl: context.publicUrl, planStart: payload.planStart, language: payload.language });
    } else if (row.message_type === 'support_reply') {
      if (typeof payload.subject !== 'string' || typeof payload.reply !== 'string') {
        await this.finish(row.id, 'dead_letter', { lastErrorCode: 'payload_invalid' });
        this.logger.error(`Outbox ${row.id}: payload_invalid; moved to dead_letter.`);
        return 'deadLettered';
      }
      email = renderSupportReply({
        publicUrl: context.publicUrl, subject: payload.subject, reply: payload.reply, language: payload.language,
      });
    } else {
      email = renderEmail(row.message_type, {
        publicUrl: context.publicUrl,
        rawToken: payload.rawToken,
        expiresAt: new Date(row.payload_expires_at),
        timeZone: context.timeZone,
        language: payload.language,
      });
    }

    try {
      await context.transport.send(payload.recipient, email);
    } catch (error) {
      const failure = classifyDeliveryError(error);
      if (failure.permanent || row.attempt_count >= row.max_attempts) {
        await this.finish(row.id, 'dead_letter', { lastErrorCode: failure.code });
        this.logger.error(`Outbox ${row.id}: ${failure.code} on attempt ${row.attempt_count}; moved to dead_letter.`);
        return 'deadLettered';
      }
      const delay = backoffMs(row.attempt_count);
      await this.prisma.emailOutbox.updateMany({
        where: { id: row.id, status: 'processing', leaseOwner: this.owner },
        data: {
          status: 'retry_wait',
          leaseOwner: null,
          leaseExpiresAt: null,
          nextAttemptAt: new Date(Date.now() + delay),
          lastErrorCode: failure.code,
        },
      });
      this.logger.warn(`Outbox ${row.id}: ${failure.code} on attempt ${row.attempt_count}; retry in ${delay / 1000} s.`);
      return 'retried';
    }

    const now = new Date();
    await this.finish(row.id, 'sent', { sentAt: now, lastErrorCode: null }, now);
    this.logger.log(`Outbox ${row.id}: ${row.message_type} sent (attempt ${row.attempt_count}).`);
    return 'sent';
  }

  /** Terminal state: release the lease and purge the payload (only if we still own it). */
  private finish(
    id: string,
    status: 'sent' | 'dead_letter' | 'cancelled',
    extra: Prisma.EmailOutboxUpdateManyMutationInput,
    now: Date = new Date(),
  ): Promise<Prisma.BatchPayload> {
    return this.prisma.emailOutbox.updateMany({
      where: { id, status: 'processing', leaseOwner: this.owner },
      data: {
        status,
        leaseOwner: null,
        leaseExpiresAt: null,
        ...PURGED,
        payloadPurgedAt: now,
        finishedAt: now,
        ...extra,
      },
    });
  }
}
