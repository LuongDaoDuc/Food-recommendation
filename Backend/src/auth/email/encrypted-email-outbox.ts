import { Prisma } from '@prisma/client';
import {
  EmailVerificationOutbox,
  PlanReminderEmailMessage,
  SupportReplyEmailMessage,
  VerificationEmailMessage,
} from '../email-verification-outbox';
import { emailLanguage, OutboxMessageType } from './email-templates';
import { OutboxCrypto, SealedPayload } from './outbox-crypto';

export const OUTBOX_MAX_ATTEMPTS = 5;

/**
 * EMAIL_DELIVERY=smtp: the message is written to auth.email_outbox inside the
 * caller's transaction (status 'pending', payload encrypted), so the token row
 * and its e-mail commit or roll back together. EmailOutboxWorker delivers it.
 */
export class EncryptedEmailOutbox implements EmailVerificationOutbox {
  constructor(private readonly crypto: OutboxCrypto) {}

  ensureAvailable(): void {
    // Configuration is validated at startup; nothing to check per request.
  }

  enqueueVerification(transaction: Prisma.TransactionClient, message: VerificationEmailMessage): Promise<void> {
    return this.enqueue(transaction, message, 'verify_email');
  }

  enqueuePasswordReset(transaction: Prisma.TransactionClient, message: VerificationEmailMessage): Promise<void> {
    return this.enqueue(transaction, message, 'password_reset');
  }

  /** Ch.132: no token; the payload carries the answer, the address is the guest's. */
  enqueueSupportReply(transaction: Prisma.TransactionClient, message: SupportReplyEmailMessage): Promise<void> {
    const sealed = this.crypto.encrypt(message.id, 'support_reply', {
      recipient: message.recipient,
      rawToken: '',
      language: emailLanguage(message.language),
      subject: message.subject,
      reply: message.reply,
    });
    return this.write(transaction, message.id, null, 'support_reply', message.expiresAt, sealed);
  }

  /** Ch.151: no token; the payload carries only the address, language and the plan's first day. */
  enqueuePlanReminder(transaction: Prisma.TransactionClient, message: PlanReminderEmailMessage): Promise<void> {
    const sealed = this.crypto.encrypt(message.id, 'plan_reminder', {
      recipient: message.recipient,
      rawToken: '',
      language: emailLanguage(message.language),
      planStart: message.planStart,
    });
    return this.write(transaction, message.id, message.userId, 'plan_reminder', message.expiresAt, sealed);
  }

  private async enqueue(
    transaction: Prisma.TransactionClient,
    message: VerificationEmailMessage,
    messageType: OutboxMessageType,
  ): Promise<void> {
    const sealed = this.crypto.encrypt(message.id, messageType, {
      recipient: message.recipient,
      rawToken: message.rawToken,
      language: emailLanguage(message.language),
    });
    await this.write(transaction, message.id, message.userId, messageType, message.expiresAt, sealed);
  }

  private async write(
    transaction: Prisma.TransactionClient,
    id: string,
    userId: string | null,
    messageType: OutboxMessageType,
    expiresAt: Date,
    sealed: SealedPayload,
  ): Promise<void> {
    await transaction.emailOutbox.create({
      data: {
        id,
        userId,
        messageType,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: OUTBOX_MAX_ATTEMPTS,
        nextAttemptAt: new Date(),
        payloadExpiresAt: expiresAt,
        // Prisma Bytes expects Uint8Array<ArrayBuffer>, not a pooled Buffer.
        payloadCiphertext: Uint8Array.from(sealed.payloadCiphertext),
        payloadNonce: Uint8Array.from(sealed.payloadNonce),
        wrappedDataKey: Uint8Array.from(sealed.wrappedDataKey),
        encryptionKeyId: sealed.encryptionKeyId,
        encryptionKeyVersion: sealed.encryptionKeyVersion,
      },
    });
  }
}
