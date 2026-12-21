import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Subscription } from '@prisma/client';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';
import { VnpayClient } from '../payments/vnpay-client.service';
import { MySubscriptionDto, PlansOverviewDto, SubscriptionDto } from './dto/subscription.dto';
import {
  FREE_MAX_PLAN_DAYS, FREE_MONTHLY_PLANS, FREE_PLANS_AVOIDED, PREMIUM_MAX_PLAN_DAYS, PREMIUM_PLANS_AVOIDED, YEAR_MAX_PLAN_DAYS,
  ServicePlanCode, activeSubscription, monthOf,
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
  async plans(now = new Date()): Promise<PlansOverviewDto> {
    const [rows, offers] = await Promise.all([
      withDatabase(() => this.prisma.servicePlan.findMany({
        where: { active: true }, orderBy: { months: 'asc' }, select: { code: true, months: true, priceVnd: true },
      })),
      this.offerPercents(now),
    ]);
    return {
      freeMonthlyPlans: FREE_MONTHLY_PLANS,
      freeMaxPlanDays: FREE_MAX_PLAN_DAYS,
      premiumMaxPlanDays: PREMIUM_MAX_PLAN_DAYS,
      yearMaxPlanDays: YEAR_MAX_PLAN_DAYS,
      freePlansAvoided: FREE_PLANS_AVOIDED,
      premiumPlansAvoided: PREMIUM_PLANS_AVOIDED,
      plans: rows.map((row) => ({ ...row, code: row.code as ServicePlanCode })),
      paymentsOpen: this.vnpay.open,
      ...offers,
    };
  }

  /**
   * Ch.164: the highest percentages sponsors give now, so the pages never promise more than a running campaign has:
   * campaigns not stopped, inside their days, of an active sponsor, with at least one active product.
   */
  private async offerPercents(now: Date): Promise<Pick<PlansOverviewDto, 'monthOfferPercent' | 'yearOfferPercent'>> {
    const today = new Date(`${todayInTimeZone(this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE), now)}T00:00:00.000Z`);
    const campaigns = await withDatabase(() => this.prisma.sponsorCampaign.findMany({
      where: {
        disabledAt: null, startsOn: { lte: today }, endsOn: { gte: today }, sponsor: { active: true },
        OR: [{ couponPercent: { not: null } }, { yearCouponPercent: { not: null } }],
      },
      select: { productIds: true, couponPercent: true, yearCouponPercent: true },
    }));
    if (campaigns.length === 0) return { monthOfferPercent: null, yearOfferPercent: null };
    const active = new Set((await withDatabase(() => this.prisma.sponsoredProduct.findMany({
      where: { id: { in: campaigns.flatMap((c) => c.productIds) }, active: true }, select: { id: true },
    }))).map((row) => row.id));
    const shown = campaigns.filter((c) => c.productIds.some((id) => active.has(id)));
    const highest = (values: Array<number | null>) => values.reduce<number | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null);
    return {
      monthOfferPercent: highest(shown.map((c) => c.couponPercent)),
      yearOfferPercent: highest(shown.flatMap((c) => [c.couponPercent, c.yearCouponPercent])),
    };
  }

  async mine(userId: string, now = new Date()): Promise<MySubscriptionDto> {
    const { month, next } = this.month(now);
    const [overview, history, usage] = await Promise.all([
      this.plans(now),
      withDatabase(() => this.prisma.subscription.findMany({ where: { userId }, orderBy: [{ startsAt: 'desc' }, { id: 'asc' }] })),
      withDatabase(() => this.prisma.planUsage.findUnique({
        where: { userId_month: { userId, month: new Date(`${month}T00:00:00.000Z`) } }, select: { used: true },
      })),
    ]);
    const current = history.find((row) => row.startsAt <= now && row.endsAt > now && !row.refundedAt) ?? null;
    const used = usage?.used ?? 0;
    // Same rule as hasYearPlan.
    const year = history.some((row) => row.planCode === 'premium_year' && row.endsAt > now && !row.refundedAt);
    return {
      ...overview,
      tier: current ? 'premium' : 'free',
      myOfferPercent: !current ? null : year ? overview.yearOfferPercent : overview.monthOfferPercent,
      maxPlanDays: !current ? FREE_MAX_PLAN_DAYS : year ? YEAR_MAX_PLAN_DAYS : PREMIUM_MAX_PLAN_DAYS,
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
   * Ch.164: whether the 12-month plan's sponsor coupons are for this account: Premium in force, and a 12-month period
   * that is paid, not refunded and not over. A 12-month period bought during a monthly one starts later but counts now.
   */
  async hasYearPlan(userId: string, now = new Date()): Promise<boolean> {
    if (!(await this.isPremium(userId, now))) return false;
    const count = await withDatabase(() => this.prisma.subscription.count({
      where: { userId, planCode: 'premium_year', endsAt: { gt: now }, refundedAt: null },
    }));
    return count > 0;
  }

  /** Ch.166: most days of one new plan of this account: Free 7, Premium 14, the 12-month plan 28. */
  async maxPlanDays(userId: string, now = new Date()): Promise<number> {
    if (await this.hasYearPlan(userId, now)) return YEAR_MAX_PLAN_DAYS;
    return (await this.isPremium(userId, now)) ? PREMIUM_MAX_PLAN_DAYS : FREE_MAX_PLAN_DAYS;
  }

  /** Ch.158: whether the account can make a plan in the month of `day` ("YYYY-MM-DD"), counted as reservePlan does. */
  async canMakePlan(userId: string, day: string, now = new Date()): Promise<boolean> {
    if (await this.isPremium(userId, now)) return true;
    const { month } = monthOf(day);
    const usage = await withDatabase(() => this.prisma.planUsage.findUnique({
      where: { userId_month: { userId, month: new Date(`${month}T00:00:00.000Z`) } }, select: { used: true },
    }));
    return (usage?.used ?? 0) < FREE_MONTHLY_PLANS;
  }

  /**
   * Counts one meal plan for this month before it is made. On Free, refuses the fifth (ch.145; the ninth before) (plan_limit_reached): one
   * conditional statement, so two requests at once cannot both take the last plan. The caller gives the plan back with
   * the returned function when making it failed.
   * Ch.158: a plan made while Premium is in force is not counted, so a Premium period that ends in the middle of a
   * month leaves the Free plans of that month as they were (before, 12 plans on Premium left 0 on Free).
   */
  async reservePlan(userId: string, now = new Date()): Promise<ReleasePlan> {
    if (await this.isPremium(userId, now)) return async () => undefined;
    const { month, next } = this.month(now);
    const rows = await withDatabase(() => this.prisma.$queryRaw<{ used: number }[]>`
      INSERT INTO "app"."plan_usage" ("user_id", "month", "used") VALUES (${userId}::uuid, ${month}::date, 1)
      ON CONFLICT ("user_id", "month") DO UPDATE SET "used" = "app"."plan_usage"."used" + 1
      WHERE "app"."plan_usage"."used" < ${FREE_MONTHLY_PLANS}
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
