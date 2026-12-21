import { Injectable, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';

/** Goes up when the layout of the file changes. */
export const DATA_EXPORT_FORMAT = 1;

/**
 * Where each table that belongs to a person goes in the file. privacy.spec
 * compares both lists with the Prisma schema, so a new table cannot be left out
 * of the file without someone deciding it.
 */
export const EXPORTED_MODELS = {
  UserProfile: 'foodPreferences',
  HealthProfile: 'healthProfile',
  HealthSharingConsent: 'healthSharingConsents',
  MealPlan: 'mealPlans',
  PlanFeedback: 'planFeedback',
  PlanShare: 'sharedPlanLinks',
  EmailPreference: 'emailPreferences',
  Subscription: 'subscriptions',
  PlanUsage: 'planUsage',
  Payment: 'payments',
  SponsoredOptOut: 'sponsoredSuggestions',
  RecipeRating: 'recipeRatings',
  UserRecipeMark: 'savedAndBlockedRecipes',
  UserRecipeNote: 'recipeNotes',
  RecipeReport: 'recipeReports',
  SupportTicket: 'supportQuestions',
  Notification: 'notifications',
  AnnouncementRead: 'announcementsRead',
  Session: 'devices',
  AuditEvent: 'accountActivity',
} as const;
/** Secrets and delivery records of the app; they tell the person nothing about themselves. */
export const NOT_EXPORTED_MODELS = ['EmailVerificationToken', 'PasswordResetToken', 'EmailOutbox'] as const;

const OWN = { omit: { userId: true } } as const;

/** Chapter 130 (U8): everything stored about one account, as one JSON document. */
@Injectable()
export class DataExportService {
  constructor(private readonly prisma: PrismaService) {}

  async export(userId: string, now = new Date()): Promise<Record<string, unknown>> {
    const where = { userId };
    // One transaction: the parts of the file belong to the same moment.
    const [account, foodPreferences, healthProfile, healthSharingConsents, mealPlans, planFeedback, sharedPlanLinks, recipeRatings,
      savedAndBlockedRecipes, recipeNotes, recipeReports, supportQuestions, notifications, announcementsRead, devices, events, subscriptions, planUsage, payments, sponsoredSuggestions, emailPreferences] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.user.findUnique({
          where: { id: userId },
          // Never the password hash, the lock counter or the session version.
          select: {
            id: true, emailDisplay: true, emailNormalized: true, role: true, createdAt: true,
            emailVerifiedAt: true, lastLoginAt: true, passwordChangedAt: true,
          },
        }),
        this.prisma.userProfile.findUnique({ where, ...OWN }),
        this.prisma.healthProfile.findUnique({ where, ...OWN }),
        this.prisma.healthSharingConsent.findMany({ where, ...OWN, orderBy: { grantedAt: 'asc' } }),
        this.prisma.mealPlan.findMany({
          where,
          omit: { userId: true, guestSessionId: true },
          include: { items: { omit: { mealPlanId: true }, orderBy: [{ dayIndex: 'asc' }, { position: 'asc' }] } },
          orderBy: { createdAt: 'asc' },
        }),
        // Ch.134: feedback on the plans above (mealPlanId links them).
        this.prisma.planFeedback.findMany({ where, ...OWN, orderBy: { createdAt: 'asc' } }),
        // Ch.150: which plans have a share link and until when (never the token's hash).
        this.prisma.planShare.findMany({ where, omit: { userId: true, tokenHash: true }, orderBy: { createdAt: 'asc' } }),
        this.prisma.recipeRating.findMany({ where, ...OWN, orderBy: { createdAt: 'asc' } }),
        this.prisma.userRecipeMark.findMany({ where, ...OWN, orderBy: { createdAt: 'asc' } }),
        this.prisma.userRecipeNote.findMany({ where, ...OWN, orderBy: { updatedAt: 'asc' } }),
        // Ch.131: never which administrator closed it.
        this.prisma.recipeReport.findMany({
          where, omit: { userId: true, guestSessionId: true, resolvedBy: true }, orderBy: { createdAt: 'asc' },
        }),
        // Ch.132: never which administrator answered or closed.
        this.prisma.supportTicket.findMany({
          where,
          omit: { userId: true, guestSessionId: true, contactEmail: true },
          include: { messages: { select: { author: true, body: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
          orderBy: { createdAt: 'asc' },
        }),
        // Ch.133: notices and which announcements were read (the announcement text, not who wrote it).
        this.prisma.notification.findMany({ where, ...OWN, orderBy: { createdAt: 'asc' } }),
        this.prisma.announcementRead.findMany({
          where,
          select: { readAt: true, announcement: { select: { titleEn: true, titleVi: true, createdAt: true } } },
          orderBy: { readAt: 'asc' },
        }),
        this.prisma.session.findMany({
          where,
          select: { deviceLabel: true, createdAt: true, lastUsedAt: true, absoluteExpiresAt: true, revokedAt: true, revokeReason: true },
          orderBy: { createdAt: 'asc' },
        }),
        // Events about this person. What an administrator did to other people is not their data.
        this.prisma.auditEvent.findMany({
          where: { OR: [{ targetUserId: userId }, { actorUserId: userId, targetUserId: null }] },
          select: { occurredAt: true, eventType: true, outcome: true, actorUserId: true, metadata: true },
          orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        }),
        // Ch.136: Premium periods and meal plans counted per month.
        this.prisma.subscription.findMany({ where, ...OWN, orderBy: { startsAt: 'asc' } }),
        this.prisma.planUsage.findMany({ where, ...OWN, orderBy: { month: 'asc' } }),
        this.prisma.payment.findMany({ where, omit: { userId: true, refundedBy: true }, orderBy: { createdAt: 'asc' } }),
        // Ch.138/157: whether sponsored suggestions are on (on unless turned off; views and clicks are counted without the person).
        this.prisma.sponsoredOptOut.findUnique({ where, ...OWN }),
        // Ch.151: whether the meal plan reminder e-mail is on, and its language.
        this.prisma.emailPreference.findUnique({ where, ...OWN }),
      ]),
    );
    if (!account) {
      throw new UnauthorizedException({ code: 'session_invalid', message: 'Session is no longer valid; sign in again.' });
    }
    await withDatabase(() => this.prisma.auditEvent.create({
      data: {
        id: randomUUID(), actorUserId: userId, targetUserId: userId,
        eventType: 'privacy.data_exported', outcome: 'success', metadata: {},
      },
    }));
    const { emailDisplay, emailNormalized, ...rest } = account;
    return {
      format: DATA_EXPORT_FORMAT,
      exportedAt: now.toISOString(),
      account: { ...rest, email: emailDisplay ?? emailNormalized },
      foodPreferences,
      healthProfile,
      healthSharingConsents,
      mealPlans,
      planFeedback,
      sharedPlanLinks,
      recipeRatings,
      savedAndBlockedRecipes,
      recipeNotes,
      recipeReports,
      supportQuestions,
      notifications,
      announcementsRead,
      devices,
      subscriptions,
      planUsage,
      payments,
      sponsoredSuggestions: { enabled: sponsoredSuggestions === null, disabledAt: sponsoredSuggestions?.disabledAt ?? null },
      emailPreferences: emailPreferences ?? { planReminder: false, language: 'en', updatedAt: null },
      accountActivity: events.map(({ actorUserId, ...event }) => ({
        ...event, by: actorUserId === null ? 'unknown' : actorUserId === userId ? 'you' : 'administrator',
      })),
    };
  }
}
