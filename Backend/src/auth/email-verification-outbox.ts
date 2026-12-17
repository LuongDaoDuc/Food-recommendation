import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { EmailLanguage } from './email/email-templates';

export const EMAIL_VERIFICATION_OUTBOX = Symbol(
  'EMAIL_VERIFICATION_OUTBOX',
);

export interface VerificationEmailMessage {
  id: string;
  userId: string;
  recipient: string;
  // The outbox adapter must encrypt this value before persisting its payload.
  rawToken: string;
  expiresAt: Date;
  /** Language of the e-mail (ch.95); English when left out. */
  language?: EmailLanguage;
}

export interface EmailVerificationOutbox {
  ensureAvailable(): void;
  enqueueVerification(
    transaction: Prisma.TransactionClient,
    message: VerificationEmailMessage,
  ): Promise<void>;
  /** Same message shape; the token resets the password (TTL ≤ 30 min). */
  enqueuePasswordReset(
    transaction: Prisma.TransactionClient,
    message: VerificationEmailMessage,
  ): Promise<void>;
}

export class PendingEmailVerificationOutbox
  implements EmailVerificationOutbox
{
  ensureAvailable(): void {
    throw new ServiceUnavailableException();
  }

  async enqueueVerification(
    _transaction: Prisma.TransactionClient,
    _message: VerificationEmailMessage,
  ): Promise<void> {
    throw new ServiceUnavailableException();
  }

  async enqueuePasswordReset(
    _transaction: Prisma.TransactionClient,
    _message: VerificationEmailMessage,
  ): Promise<void> {
    throw new ServiceUnavailableException();
  }
}
