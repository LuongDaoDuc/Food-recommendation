import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EMAIL_VERIFICATION_OUTBOX, EmailVerificationOutbox } from '../auth/email-verification-outbox';
import { emailLanguage } from '../auth/email/email-templates';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';
import { EmailPreferencesDto, SetEmailPreferencesDto } from './dto/email-preferences.dto';
import { REMINDER_INTERVAL_MS, reminderDue, reminderExpiry } from './plan-reminder';

/**
 * Chapter 151 (U9, user decision 2026-12-21): an e-mail on the last day of an account's newest meal
 * plan, for Free and Premium accounts that turned it on (off by default); never for Guests or Admins.
 * Looks every hour; a plan's reminder is queued at most once (meal_plans.reminder_sent_at).
 */
@Injectable()
export class PlanReminderService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('PlanReminder');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(EMAIL_VERIFICATION_OUTBOX) private readonly outbox: EmailVerificationOutbox,
  ) {}

  private get timeZone(): string {
    return this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE);
  }

  onApplicationBootstrap(): void {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), REMINDER_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async get(userId: string): Promise<EmailPreferencesDto> {
    const row = await withDatabase(() => this.prisma.emailPreference.findUnique({
      where: { userId }, select: { planReminder: true, language: true },
    }));
    return { planReminder: row?.planReminder ?? false, language: emailLanguage(row?.language) };
  }

  async set(userId: string, input: SetEmailPreferencesDto): Promise<EmailPreferencesDto> {
    const data = { planReminder: input.planReminder, language: emailLanguage(input.language) };
    const row = await withDatabase(() => this.prisma.emailPreference.upsert({
      where: { userId }, create: { userId, ...data }, update: data, select: { planReminder: true, language: true },
    }));
    return { planReminder: row.planReminder, language: emailLanguage(row.language) };
  }

  /** Queues the reminders due now; returns how many. A failed run is logged and tried again next hour. */
  async runOnce(now: Date = new Date()): Promise<number> {
    try {
      const timeZone = this.timeZone;
      const accounts = await this.prisma.emailPreference.findMany({
        where: { planReminder: true, user: { isActive: true, role: 'user', emailVerifiedAt: { not: null } } },
        select: {
          language: true,
          user: {
            select: {
              id: true, emailDisplay: true, emailNormalized: true,
              mealPlans: {
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
                select: { id: true, startDate: true, days: true, reminderSentAt: true },
              },
            },
          },
        },
      });
      let queued = 0;
      for (const account of accounts) {
        const plan = account.user.mealPlans[0];
        if (!plan || !reminderDue(plan, timeZone, now)) continue;
        const sent = await this.prisma.$transaction(async (tx) => {
          // Claimed first: two servers (or two runs) never queue the same plan twice.
          const claimed = await tx.mealPlan.updateMany({ where: { id: plan.id, reminderSentAt: null }, data: { reminderSentAt: now } });
          if (claimed.count === 0) return false;
          await this.outbox.enqueuePlanReminder(tx, {
            id: randomUUID(),
            userId: account.user.id,
            recipient: account.user.emailDisplay ?? account.user.emailNormalized,
            language: emailLanguage(account.language),
            planStart: plan.startDate.toISOString().slice(0, 10),
            expiresAt: reminderExpiry(timeZone, now),
          });
          return true;
        });
        if (sent) queued += 1;
      }
      if (queued > 0) this.logger.log(`Queued ${queued} meal plan reminder(s).`);
      return queued;
    } catch {
      this.logger.warn('Meal plan reminders failed; will retry on the next run.');
      return 0;
    }
  }
}
