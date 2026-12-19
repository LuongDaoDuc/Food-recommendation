import { Prisma } from '@prisma/client';

/**
 * Chapter 130: the text a person agrees to when they let administrators view
 * their health data (Frontend src/pages/PrivacySettings.tsx). Change the
 * version whenever the text changes in meaning: consents to an older text stop
 * counting, and the person is asked again.
 */
export const HEALTH_SHARING_TEXT_VERSION = '2026-12-19';

/** A consent in force: not withdrawn, and to the current text. */
export const ACTIVE_HEALTH_SHARING = {
  withdrawnAt: null,
  textVersion: HEALTH_SHARING_TEXT_VERSION,
} as const satisfies Prisma.HealthSharingConsentWhereInput;

/** Audit event of an administrator opening a person's health data; the person sees these. */
export const HEALTH_VIEWED_EVENT = 'admin.health_viewed';
