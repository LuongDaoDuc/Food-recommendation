import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { AdminPaymentsService } from '../payments/admin-payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { ServicePlanCode } from '../subscriptions/subscriptions';
import {
  RevenueCampaignDto, RevenueOverviewDayDto, RevenueOverviewDto, RevenueTransactionDto,
} from './dto/admin-revenue.dto';

const DAY_MS = 24 * 60 * 60_000;
export const MAX_REVENUE_TRANSACTIONS = 5000;

/**
 * Chapter 143: one revenue page for administrators. Premium comes from GET /admin/revenue (ch.137, VNPay sandbox);
 * the sponsor commission is the estimate of ch.138 (clicks x the campaign rate it has now), per day.
 */
@Injectable()
export class AdminRevenueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: AdminPaymentsService,
    private readonly config: ConfigService,
  ) {}

  async overview(days = 30, now = new Date()): Promise<RevenueOverviewDto> {
    const timeZone = this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE);
    const premium = await this.payments.revenue(days, now);
    const dayKeys = new Set(premium.days.map((d) => d.day));
    const since = new Date(now.getTime() - (days + 1) * DAY_MS);
    const [stats, payments] = await withDatabase(() => Promise.all([
      this.prisma.sponsorDailyStat.findMany({
        where: { day: { gte: new Date(`${premium.from}T00:00:00.000Z`), lte: new Date(`${premium.to}T00:00:00.000Z`) } },
        select: {
          campaignId: true, day: true, views: true, clicks: true,
          campaign: { select: { name: true, clickRateVnd: true, sponsor: { select: { name: true } } } },
        },
      }),
      this.prisma.payment.findMany({
        where: { OR: [{ paidAt: { gte: since } }, { refundedAt: { gte: since } }] },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
        select: {
          txnRef: true, planCode: true, status: true, listPriceVnd: true, discountPercent: true, amountVnd: true, refundAmountVnd: true,
          paidAt: true, refundedAt: true, discountCode: { select: { code: true } },
        },
      }),
    ]));

    const perDay = new Map<string, RevenueOverviewDayDto>(premium.days.map((d) => [d.day, {
      day: d.day, premiumPaidVnd: d.paidVnd, premiumRefundedVnd: d.refundedVnd, premiumNetVnd: d.paidVnd - d.refundedVnd,
      payments: d.payments, sponsorClicks: 0, commissionVnd: 0, totalVnd: 0,
    }]));
    const perCampaign = new Map<string, RevenueCampaignDto>();
    let sponsorViews = 0;
    for (const row of stats) {
      const day = perDay.get(row.day.toISOString().slice(0, 10));
      if (!day) continue;
      const commission = row.clicks * row.campaign.clickRateVnd;
      day.sponsorClicks += row.clicks;
      day.commissionVnd += commission;
      sponsorViews += row.views;
      const campaign = perCampaign.get(row.campaignId) ?? {
        campaignId: row.campaignId, campaignName: row.campaign.name, sponsorName: row.campaign.sponsor.name,
        clickRateVnd: row.campaign.clickRateVnd, views: 0, clicks: 0, commissionVnd: 0,
      };
      campaign.views += row.views;
      campaign.clicks += row.clicks;
      campaign.commissionVnd += commission;
      perCampaign.set(row.campaignId, campaign);
    }
    const dayList = [...perDay.values()];
    for (const day of dayList) day.totalVnd = day.premiumNetVnd + day.commissionVnd;

    const inRange = (at: Date | null) => (at ? dayKeys.has(todayInTimeZone(timeZone, at)) : false);
    const kept = payments.filter((p) => inRange(p.paidAt) || (p.status === 'refunded' && inRange(p.refundedAt)));
    const transactions = kept.slice(0, MAX_REVENUE_TRANSACTIONS).map((p): RevenueTransactionDto => ({
      txnRef: p.txnRef, planCode: p.planCode as ServicePlanCode, status: p.status, listPriceVnd: p.listPriceVnd,
      discountPercent: p.discountPercent, discountCode: p.discountCode?.code ?? null, amountVnd: p.amountVnd,
      paidAt: p.paidAt?.toISOString() ?? null, refundedAt: p.refundedAt?.toISOString() ?? null,
      refundAmountVnd: p.status === 'refunded' ? p.refundAmountVnd ?? p.amountVnd : null,
    }));

    const sponsorClicks = dayList.reduce((n, d) => n + d.sponsorClicks, 0);
    const commissionVnd = dayList.reduce((n, d) => n + d.commissionVnd, 0);
    return {
      from: premium.from, to: premium.to, timeZone, premium,
      sponsorViews, sponsorClicks, commissionVnd, totalVnd: premium.netVnd + commissionVnd,
      days: dayList,
      campaigns: [...perCampaign.values()].sort((a, b) => b.commissionVnd - a.commissionVnd || b.clicks - a.clicks),
      transactions, transactionCount: kept.length,
    };
  }
}
