import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  EmailVerificationOutbox,
  PlanReminderEmailMessage,
  SupportReplyEmailMessage,
  VerificationEmailMessage,
} from './email-verification-outbox';

export const EMAIL_DELIVERY_MODES = ['disabled', 'dev-log', 'smtp'] as const;
export type EmailDeliveryMode = (typeof EMAIL_DELIVERY_MODES)[number];

/**
 * Development-only "delivery": the verification token is written to the
 * server log instead of being e-mailed, so register -> verify -> login can be
 * exercised locally without an SMTP account.
 *
 * Safety:
 *  - only selectable with EMAIL_DELIVERY=dev-log, which the environment
 *    validation rejects unless NODE_ENV=development;
 *  - the raw token is never stored: the outbox row is recorded as already
 *    sent with its payload purged (no ciphertext, no plaintext);
 *  - the database still keeps only the SHA-256 digest of the token.
 */
export class DevLogEmailVerificationOutbox implements EmailVerificationOutbox {
  private readonly logger = new Logger('DevEmail');

  constructor(private readonly nodeEnv: string | undefined) {}

  ensureAvailable(): void {
    if (this.nodeEnv !== 'development') {
      throw new ServiceUnavailableException();
    }
  }

  async enqueueVerification(
    transaction: Prisma.TransactionClient,
    message: VerificationEmailMessage,
  ): Promise<void> {
    await this.record(transaction, message, 'verify_email');
    this.logger.warn(
      `[DEV ONLY - not an e-mail] Verification for ${message.recipient}: ` +
        `POST /api/v1/auth/verify-email {"token":"${message.rawToken}"} ` +
        `(expires ${message.expiresAt.toISOString()}; language ${message.language ?? 'en'})`,
    );
  }

  async enqueuePasswordReset(
    transaction: Prisma.TransactionClient,
    message: VerificationEmailMessage,
  ): Promise<void> {
    await this.record(transaction, message, 'password_reset');
    this.logger.warn(
      `[DEV ONLY - not an e-mail] Password reset for ${message.recipient}: ` +
        `POST /api/v1/auth/reset-password {"token":"${message.rawToken}","newPassword":"..."} ` +
        `(expires ${message.expiresAt.toISOString()}; language ${message.language ?? 'en'})`,
    );
  }

  /** Ch.132: only the length of the answer goes to the log, not its words. */
  async enqueueSupportReply(
    transaction: Prisma.TransactionClient,
    message: SupportReplyEmailMessage,
  ): Promise<void> {
    await this.record(transaction, { ...message, userId: null }, 'support_reply');
    this.logger.warn(
      `[DEV ONLY - not an e-mail] Support reply ${message.id} for ${message.recipient} ` +
        `(${message.reply.length} characters; language ${message.language})`,
    );
  }

  /** Ch.151: the address and the plan's first day only. */
  async enqueuePlanReminder(
    transaction: Prisma.TransactionClient,
    message: PlanReminderEmailMessage,
  ): Promise<void> {
    await this.record(transaction, message, 'plan_reminder');
    this.logger.warn(
      `[DEV ONLY - not an e-mail] Plan reminder ${message.id} for ${message.recipient} ` +
        `(plan from ${message.planStart}; language ${message.language})`,
    );
  }

  /** Outbox row recorded as sent with its payload purged: the token is never stored. */
  private async record(
    transaction: Prisma.TransactionClient,
    message: { id: string; userId: string | null; expiresAt: Date },
    messageType: 'verify_email' | 'password_reset' | 'support_reply' | 'plan_reminder',
  ): Promise<void> {
    this.ensureAvailable();
    const now = new Date();
    await transaction.emailOutbox.create({
      data: {
        id: message.id,
        userId: message.userId,
        messageType,
        status: 'sent',
        attemptCount: 1,
        payloadExpiresAt: message.expiresAt,
        payloadPurgedAt: now,
        sentAt: now,
        finishedAt: now,
      },
    });
  }
}
