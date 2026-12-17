import { Prisma } from '@prisma/client';
import {
  EmailVerificationOutbox,
  VerificationEmailMessage,
} from '../email-verification-outbox';
import { emailLanguage, OutboxMessageType } from './email-templates';
import { OutboxCrypto } from './outbox-crypto';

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
    await transaction.emailOutbox.create({
      data: {
        id: message.id,
        userId: message.userId,
        messageType,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: OUTBOX_MAX_ATTEMPTS,
        nextAttemptAt: new Date(),
        payloadExpiresAt: message.expiresAt,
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
