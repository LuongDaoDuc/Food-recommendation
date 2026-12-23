import { ConfigService } from '@nestjs/config';
import { AdminPaymentsService } from '../payments/admin-payments.service';
import { RevenueDto } from '../payments/dto/payment.dto';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRevenueService, MAX_REVENUE_TRANSACTIONS } from './admin-revenue.service';

const NOW = new Date('2026-12-20T10:00:00.000Z');
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

function premium(): RevenueDto {
  const days = ['2026-12-18', '2026-12-19', '2026-12-20'].map((d) => ({ day: d, paidVnd: 0, refundedVnd: 0, payments: 0 }));
  days[1] = { day: '2026-12-19', paidVnd: 490000, refundedVnd: 0, payments: 1 };
  days[2] = { day: '2026-12-20', paidVnd: 49000, refundedVnd: 490000, payments: 1 };
  return {
    from: '2026-12-18', to: '2026-12-20', paidVnd: 539000, refundedVnd: 490000, netVnd: 49000, discountVnd: 0,
    paidCount: 2, refundedCount: 1, failedCount: 0, pendingCount: 0, byPlan: [], days, sandbox: true,
  };
}

const campaign = (name: string, rate: number) => ({ name, clickRateVnd: rate, sponsor: { name: 'Sample Dairy Co.' } });

function setup(payments: unknown[], stats: unknown[]) {
  const prisma = {
    sponsorDailyStat: { findMany: jest.fn().mockResolvedValue(stats) },
    payment: { findMany: jest.fn().mockResolvedValue(payments) },
  };
  const adminPayments = { revenue: jest.fn().mockResolvedValue(premium()) };
  const config = { get: (_key: string, fallback: string) => fallback };
  const service = new AdminRevenueService(
    prisma as unknown as PrismaService, adminPayments as unknown as AdminPaymentsService, config as unknown as ConfigService,
  );
  return { service, prisma, adminPayments };
}

const payment = (txnRef: string, extra: Record<string, unknown>) => ({
  txnRef, planCode: 'premium_year', status: 'paid', listPriceVnd: 490000, discountPercent: 0, amountVnd: 490000,
  paidAt: null, refundedAt: null, discountCode: null, ...extra,
});

describe('chapter 143: revenue overview (administrators)', () => {
  it('adds the estimated sponsor commission to the Premium net, per day and per campaign', async () => {
    const { service, adminPayments } = setup([], [
      { campaignId: 'c1', day: day('2026-12-19'), views: 10, clicks: 3, campaign: campaign('Dairy', 1000) },
      { campaignId: 'c1', day: day('2026-12-20'), views: 5, clicks: 1, campaign: campaign('Dairy', 1000) },
      { campaignId: 'c2', day: day('2026-12-20'), views: 7, clicks: 2, campaign: campaign('Oats', 2500) },
      { campaignId: 'c2', day: day('2026-12-10'), views: 99, clicks: 99, campaign: campaign('Oats', 2500) },
    ]);
    const result = await service.overview(3, NOW);
    expect(adminPayments.revenue).toHaveBeenCalledWith(3, NOW);
    expect(result).toMatchObject({
      from: '2026-12-18', to: '2026-12-20', timeZone: 'Asia/Ho_Chi_Minh',
      sponsorViews: 22, sponsorClicks: 6, commissionVnd: 9000, totalVnd: 49000 + 9000,
    });
    expect(result.days).toEqual([
      { day: '2026-12-18', premiumPaidVnd: 0, premiumRefundedVnd: 0, premiumNetVnd: 0, payments: 0, sponsorClicks: 0, commissionVnd: 0, totalVnd: 0 },
      { day: '2026-12-19', premiumPaidVnd: 490000, premiumRefundedVnd: 0, premiumNetVnd: 490000, payments: 1, sponsorClicks: 3, commissionVnd: 3000, totalVnd: 493000 },
      { day: '2026-12-20', premiumPaidVnd: 49000, premiumRefundedVnd: 490000, premiumNetVnd: -441000, payments: 1, sponsorClicks: 3, commissionVnd: 6000, totalVnd: -435000 },
    ]);
    expect(result.campaigns.map((c) => [c.campaignName, c.clicks, c.commissionVnd])).toEqual([['Oats', 2, 5000], ['Dairy', 4, 4000]]);
  });

  it('lists the payments paid or refunded in the period, without the account', async () => {
    const { service } = setup([
      payment('OLD', { paidAt: new Date('2026-11-01T03:00:00.000Z') }),
      payment('A', { paidAt: new Date('2026-12-19T03:00:00.000Z') }),
      payment('B', { status: 'refunded', paidAt: new Date('2026-12-01T03:00:00.000Z'), refundedAt: new Date('2026-12-20T03:00:00.000Z') }),
      payment('C', { planCode: 'premium_month', listPriceVnd: 49000, discountPercent: 15, amountVnd: 41650, discountCode: { code: 'SAVE15' }, paidAt: new Date('2026-12-20T03:00:00.000Z') }),
    ], []);
    const result = await service.overview(3, NOW);
    expect(result.transactions.map((t) => t.txnRef)).toEqual(['A', 'B', 'C']);
    expect(result.transactionCount).toBe(3);
    expect(result.transactions[2]).toEqual({
      txnRef: 'C', planCode: 'premium_month', status: 'paid', listPriceVnd: 49000, discountPercent: 15, discountCode: 'SAVE15',
      amountVnd: 41650, paidAt: '2026-12-20T03:00:00.000Z', refundedAt: null, refundAmountVnd: null,
    });
    expect(Object.keys(result.transactions[0])).not.toContain('email');
  });

  it('keeps at most MAX_REVENUE_TRANSACTIONS payments and reports how many there were', async () => {
    const many = Array.from({ length: MAX_REVENUE_TRANSACTIONS + 2 }, (_, i) => payment(`T${i}`, { paidAt: new Date('2026-12-20T03:00:00.000Z') }));
    const { service } = setup(many, []);
    const result = await service.overview(3, NOW);
    expect(result.transactions).toHaveLength(MAX_REVENUE_TRANSACTIONS);
    expect(result.transactionCount).toBe(MAX_REVENUE_TRANSACTIONS + 2);
  });
});
