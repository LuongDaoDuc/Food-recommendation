import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { isAcceptableNewPassword, PASSWORD_RULE_TEXT } from './password-policy';

export const PROVISION_ROLES = ['user', 'admin'] as const;
export type ProvisionRole = (typeof PROVISION_ROLES)[number];

export interface ProvisionInput {
  email: string;
  password: string;
  role: ProvisionRole;
}

export interface ProvisionResult {
  id: string;
  email: string;
  role: ProvisionRole;
}

export class ProvisioningError extends Error {}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Same canonical form as AuthService.normalizeEmail. */
export function normalizeEmail(email: string): string {
  return email.trim().normalize('NFC').toLowerCase();
}

/** Same password policy as RegisterDto (password-policy.ts). */
export function validateProvisionInput(input: ProvisionInput): void {
  const email = input.email.trim();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw new ProvisioningError('Invalid e-mail address.');
  }
  if (!isAcceptableNewPassword(input.password)) {
    throw new ProvisioningError(`Password must be ${PASSWORD_RULE_TEXT}.`);
  }
  if (!PROVISION_ROLES.includes(input.role)) {
    throw new ProvisioningError('Role must be user or admin.');
  }
}

/**
 * Operator-side account creation (no public endpoint): creates an active,
 * already-verified account with an Argon2id hash and records an audit event,
 * in one transaction. Existing e-mails are never modified.
 */
export async function provisionAccount(
  prisma: Pick<PrismaClient, '$transaction'>,
  hashPassword: (password: string) => Promise<string>,
  input: ProvisionInput,
  now: Date = new Date(),
): Promise<ProvisionResult> {
  validateProvisionInput(input);
  const emailDisplay = input.email.trim();
  const emailNormalized = normalizeEmail(emailDisplay);
  const passwordHash = await hashPassword(input.password);
  const id = randomUUID();
  try {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.user.create({
        data: {
          id,
          emailNormalized,
          emailDisplay,
          passwordHash,
          role: input.role,
          isActive: true,
          emailVerifiedAt: now,
        },
      });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          actorUserId: null,
          targetUserId: id,
          eventType: 'account.provisioned_by_operator',
          outcome: 'success',
          occurredAt: now,
          metadata: { role: input.role, source: 'scripts/create-user.ts' },
        },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ProvisioningError('An account with this e-mail already exists; nothing was changed.');
    }
    throw error;
  }
  return { id, email: emailNormalized, role: input.role };
}
