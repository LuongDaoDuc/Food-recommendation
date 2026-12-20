import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

/** Ch.133 (U4): in-web notices to accounts only (user decision 2026-12-19: guests get none). */
export const NOTIFICATION_KINDS = ['report_closed', 'support_answered', 'support_closed', 'premium_ending'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/**
 * Ch.144: Premium does not renew by itself, so the account is told this many days before its last period ends
 * (a team choice, no source). The notice is added when the bell asks, not by a scheduled job.
 */
export const PREMIUM_ENDING_NOTICE_DAYS = 7;

/** One notice per Premium period: the id comes from the period, so asking twice cannot add two. */
export function premiumEndingNoticeId(subscriptionId: string): string {
  const hex = createHash('sha256').update(`premium_ending:${subscriptionId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A5: an announcement is shown for 1 to this many days (a team choice, no source). */
export const MAX_ANNOUNCEMENT_DAYS = 30;
/** At most this many announcements shown at once, so the list stays short (no source). */
export const MAX_ACTIVE_ANNOUNCEMENTS = 5;

export const ANNOUNCEMENT_PUBLISHED_EVENT = 'admin.announcement_published';
export const ANNOUNCEMENT_WITHDRAWN_EVENT = 'admin.announcement_withdrawn';

/**
 * Adds notices inside the caller's transaction, so a notice exists exactly when
 * the change it tells about was written. Rows without an account (guests) are skipped.
 */
export async function notifyInTx(
  tx: Prisma.TransactionClient,
  kind: NotificationKind,
  targets: Array<{ userId: string | null; refId: string }>,
  now: Date,
): Promise<number> {
  const data = targets
    .filter((target): target is { userId: string; refId: string } => target.userId !== null)
    .map((target) => ({ id: randomUUID(), userId: target.userId, kind, refId: target.refId, createdAt: now }));
  if (data.length === 0) return 0;
  await tx.notification.createMany({ data });
  return data.length;
}

/** Active = not withdrawn and not expired at `now`. */
export const activeAnnouncement = (now: Date) => ({ withdrawnAt: null, expiresAt: { gt: now } });
