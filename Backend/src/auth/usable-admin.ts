import { Prisma } from '@prisma/client';

/**
 * Admins who can sign in. An unverified account cannot, so it does not count
 * when checking that another admin remains (chapter 77). A lock after wrong
 * passwords ends by itself after 15 minutes, so a locked admin still counts.
 */
export const USABLE_ADMIN = {
  role: 'admin',
  isActive: true,
  emailVerifiedAt: { not: null },
} satisfies Prisma.UserWhereInput;
