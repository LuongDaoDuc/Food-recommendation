import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Subscription } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';
import { VnpayClient } from '../payments/vnpay-client.service';
import { MySubscriptionDto, PlansOverviewDto, SubscriptionDto } from './dto/subscription.dto';
import {
  FREE_MAX_PLAN_DAYS, FREE_MONTHLY_PLANS, FREE_PLANS_AVOIDED, PREMIUM_MAX_PLAN_DAYS, PREMIUM_PLANS_AVOIDED,
  SUBSCRIPTION_CANCELLED_EVENT, ServicePlanCode, activeSubscription, monthOf,
} from './subscriptions';

/** Gives back a reserved meal plan when making it failed. */
export type ReleasePlan = () => Promise<void>;

/** Chapter 136 (U11): an account's tier and its monthly meal plans on Free. */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly vnpay: VnpayClient,
  ) {}

  /** What is on sale, for everyone (the Guest / account / Premium table, ch.134 G3). */
  async plans(): Promise<PlansOverviewDto> {
    const rows = await withDatabase(() => this.prisma.servicePlan.findMany({
      where: { active: true }, orderBy: { months: 'asc' }, select: { code: true, months: true, priceVnd: true },
    }));
    return {
      freeMonthlyPlans: FREE_MONTHLY_PLANS,
      freeMaxPlanDays: FREE_MAX_PLAN_DAYS,
      premiumMaxPlanDays: PREMIUM_MAX_PLAN_DAYS,
      freePlansAvoided: FREE_PLANS_AVOIDED,
      premiumPlansAvoided: PREMIUM_PLANS_AVOIDED,
      plans: rows.map((row) => ({ ...row, code: row.code as ServicePlanCode })),
      paymentsOpen: this.vnpay.open,
    };
  }

  async mine(userId: string, now = new Date()): Promise<MySubscriptionDto> {
    const { month, next } = this.month(now);
    const [overview, history, usage] = await Promise.all([
      this.plans(),
      withDatabase(() => this.prisma.subscription.findMany({ where: { userId }, orderBy: [{ startsAt: 'desc' }, { id: 'asc' }] })),
      withDatabase(() => this.prisma.planUsage.findUnique({
        where: { userId_month: { userId, month: new Date(`${month}T00:00:00.000Z`) } }, select: { used: true },
      })),
    ]);
    const current = history.find((row) => row.startsAt <= now && row.endsAt > now && !row.refundedAt) ?? null;
    const used = usage?.used ?? 0;
    return {
      ...overview,
      tier: current ? 'premium' : 'free',
      current: current ? toDto(current) : null,
      usedThisMonth: used,
      remaining: current ? null : Math.max(0, FREE_MONTHLY_PLANS - used),
      resetsOn: next,
      history: history.map(toDto),
    };
  }

  async isPremium(userId: string, now = new Date()): Promise<boolean> {
    const count = await withDatabase(() => this.prisma.subscription.count({ where: { userId, ...activeSubscription(now) } }));
    return count > 0;
  }

  /**
   * Counts one meal plan for this month before it is made. On Free, refuses the fifth (ch.145; the ninth before) (plan_limit_reached): one
   * conditional statement, so two requests at once cannot both take the last plan. Premium is counted with no limit.
   * The caller gives the plan back with the returned function when making it failed.
   */
  async reservePlan(userId: string, now = new Date()): Promise<ReleasePlan> {
    const { month, next } = this.month(now);
    const premium = await this.isPremium(userId, now);
    const limit = premium ? 2_147_483_647 : FREE_MONTHLY_PLANS;
    const rows = await withDatabase(() => this.prisma.$queryRaw<{ used: number }[]>`
      INSERT INTO "app"."plan_usage" ("user_id", "month", "used") VALUES (${userId}::uuid, ${month}::date, 1)
      ON CONFLICT ("user_id", "month") DO UPDATE SET "used" = "app"."plan_usage"."used" + 1
      WHERE "app"."plan_usage"."used" < ${limit}
      RETURNING "used"`);
    if (rows.length === 0) {
      throw new ForbiddenException({
        code: 'plan_limit_reached',
        message: `Free accounts can make ${FREE_MONTHLY_PLANS} meal plans a month; the count starts again on ${next}.`,
        details: { limit: FREE_MONTHLY_PLANS, resetsOn: next },
      });
    }
    return async () => {
      await withDatabase(() => this.prisma.$executeRaw`
        UPDATE "app"."plan_usage" SET "used" = "used" - 1
        WHERE "user_id" = ${userId}::uuid AND "month" = ${month}::date AND "used" > 0`);
    };
  }

  /** Stops renewal; Premium stays until the end of the period. */
  async cancel(userId: string, now = new Date()): Promise<MySubscriptionDto> {
    await withDatabase(() => this.prisma.$transaction(async (tx) => {
      const current = await tx.subscription.findFirst({
        where: { userId, ...activeSubscription(now) }, orderBy: { endsAt: 'desc' }, select: { id: true, cancelledAt: true },
      });
      if (!current) {
        throw new ConflictException({ code: 'subscription_not_active', message: 'You have no Premium period in force.' });
      }
      if (current.cancelledAt) {
        throw new ConflictException({ code: 'subscription_already_cancelled', message: 'Renewal is already stopped.' });
      }
      await tx.subscription.update({ where: { id: current.id }, data: { cancelledAt: now } });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: userId, targetUserId: userId, occurredAt: now,
          eventType: SUBSCRIPTION_CANCELLED_EVENT, outcome: 'success', metadata: { subscriptionId: current.id },
        },
      });
    }));
    return this.mine(userId, now);
  }

  private month(now: Date) {
    return monthOf(todayInTimeZone(this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE), now));
  }
}

function toDto(row: Subscription): SubscriptionDto {
  return {
    id: row.id, planCode: row.planCode as ServicePlanCode, priceVnd: row.priceVnd,
    startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(),
    cancelledAt: row.cancelledAt?.toISOString() ?? null, refundedAt: row.refundedAt?.toISOString() ?? null,
  };
}
