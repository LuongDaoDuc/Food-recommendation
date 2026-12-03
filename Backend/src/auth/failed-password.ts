import { Prisma } from '@prisma/client';

/** Consecutive wrong passwords before a temporary lock. */
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

export interface FailedPasswordEvent {
  eventType: string;
  outcome: 'success' | 'failure' | 'blocked';
  actorUserId?: string | null;
  targetUserId?: string | null;
  sessionId?: string | null;
  metadata?: Prisma.InputJsonObject;
}

export function isLocked(lockedUntil: Date | null | undefined, now = new Date()): boolean {
  return !!lockedUntil && lockedUntil > now;
}

/**
 * Count a wrong password for an existing account. After MAX_FAILED_LOGINS
 * consecutive failures the account is locked for LOCKOUT_MS. Failures while
 * locked do not extend the lock.
 *
 * Every place that checks a password uses this one counter (login, step-up
 * and, since chapter 77, change-password and delete-account): otherwise a
 * stolen access token could guess the password where guesses are not counted
 * and then pass the step-up. `audit` must not throw.
 */
export async function recordFailedPassword(
  prisma: Pick<Prisma.TransactionClient, 'user'>,
  audit: (event: FailedPasswordEvent) => Promise<void>,
  userId: string,
  lockedUntil: Date | null,
  source: { eventType: string; sessionId?: string },
): Promise<void> {
  const now = new Date();
  const actor = source.sessionId ? { actorUserId: userId, sessionId: source.sessionId } : {};
  if (isLocked(lockedUntil, now)) {
    await audit({
      eventType: source.eventType, outcome: 'blocked', targetUserId: userId, ...actor, metadata: { reason: 'locked' },
    });
    return;
  }
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true },
  });
  if (updated.failedLoginCount >= MAX_FAILED_LOGINS) {
    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + LOCKOUT_MS) },
    });
    await audit({
      eventType: 'auth.account_locked',
      outcome: 'success',
      targetUserId: userId,
      metadata: {
        failures: updated.failedLoginCount,
        lockMinutes: LOCKOUT_MS / 60000,
        ...(source.eventType === 'auth.login' ? {} : { source: source.eventType }),
      },
    });
  }
  await audit({
    eventType: source.eventType, outcome: 'failure', targetUserId: userId, ...actor, metadata: { reason: 'password' },
  });
}
