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

/** Ch.132: the administrators' answer to a guest's question; the guest has no account. */
export interface SupportReplyEmailMessage {
  id: string;
  recipient: string;
  subject: string;
  reply: string;
  language: EmailLanguage;
  /** The row is dropped unsent after this. */
  expiresAt: Date;
}

/** Ch.151 (U9): the last day of the account's newest meal plan; no token, no health data. */
export interface PlanReminderEmailMessage {
  id: string;
  userId: string;
  recipient: string;
  language: EmailLanguage;
  /** YYYY-MM-DD: the plan's first day, so the reader knows which plan. */
  planStart: string;
  /** The row is dropped unsent after this (the end of the plan's last day). */
  expiresAt: Date;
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
  enqueueSupportReply(
    transaction: Prisma.TransactionClient,
    message: SupportReplyEmailMessage,
  ): Promise<void>;
  enqueuePlanReminder(
    transaction: Prisma.TransactionClient,
    message: PlanReminderEmailMessage,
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

  async enqueueSupportReply(
    _transaction: Prisma.TransactionClient,
    _message: SupportReplyEmailMessage,
  ): Promise<void> {
    throw new ServiceUnavailableException();
  }

  async enqueuePlanReminder(
    _transaction: Prisma.TransactionClient,
    _message: PlanReminderEmailMessage,
  ): Promise<void> {
    throw new ServiceUnavailableException();
  }
}
