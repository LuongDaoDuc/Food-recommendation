import { ConfigService } from '@nestjs/config';
import { AdminPlansService, codeDto } from './admin-plans.service';
import { SubscriptionsService } from './subscriptions.service';
import { FREE_MONTHLY_PLANS, monthOf } from './subscriptions';

const USER = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
// 2026-12-31 18:00 UTC is already 2027-01-01 in Asia/Ho_Chi_Minh.
const NEW_YEAR_VN = new Date('2026-12-31T18:00:00.000Z');
const NOW = new Date('2026-12-20T10:00:00.000Z');
const config = { get: (_key: string, fallback?: string) => fallback } as unknown as ConfigService;

const period = (over: Record<string, unknown> = {}) => ({
  id: '33333333-3333-4333-8333-333333333333', userId: USER, planCode: 'premium_month', priceVnd: 49000,
  startsAt: new Date('2026-12-01T00:00:00.000Z'), endsAt: new Date('2027-01-01T00:00:00.000Z'),
  cancelledAt: null, refundedAt: null, createdAt: new Date('2026-12-01T00:00:00.000Z'), ...over,
});

describe('chapter 136: months of the Free count', () => {
  it('gives the first day of the month and of the next, across a year end', () => {
    expect(monthOf('2026-12-20')).toEqual({ month: '2026-12-01', next: '2027-01-01' });
    expect(monthOf('2027-01-31')).toEqual({ month: '2027-01-01', next: '2027-02-01' });
  });
});

describe('chapter 136: SubscriptionsService', () => {
  function setup(opts: { premium?: boolean; rows?: { used: number }[]; history?: unknown[]; used?: number; campaigns?: unknown[]; activeProducts?: string[] } = {}) {
    const prisma = {
      sponsorCampaign: { findMany: jest.fn(async () => opts.campaigns ?? []) },
      sponsoredProduct: { findMany: jest.fn(async () => (opts.activeProducts ?? []).map((id) => ({ id }))) },
      servicePlan: { findMany: jest.fn(async () => [{ code: 'premium_month', months: 1, priceVnd: 49000 }]) },
      subscription: {
        count: jest.fn(async () => (opts.premium ? 1 : 0)),
        findMany: jest.fn(async () => opts.history ?? []),
      },
      planUsage: { findUnique: jest.fn(async () => (opts.used === undefined ? null : { used: opts.used })) },
      $queryRaw: jest.fn(async () => opts.rows ?? [{ used: 1 }]),
      $executeRaw: jest.fn(async () => 1),
      $transaction: jest.fn(),
    };
    return { prisma, service: new SubscriptionsService(prisma as never, config, { open: false } as never) };
  }
  const sql = (call: unknown[]) => (call[0] as string[]).join('?');

  it('counts a plan in the month of the app time zone and limits Free to 4 (ch.145; 8 before)', async () => {
    const { prisma, service } = setup();
    const release = await service.reservePlan(USER, NEW_YEAR_VN);
    const call = prisma.$queryRaw.mock.calls[0] as unknown[];
    expect(sql(call)).toContain('ON CONFLICT');
    expect(call).toContain('2027-01-01');
    expect(call).toContain(FREE_MONTHLY_PLANS);
    await release();
    expect(prisma.$executeRaw.mock.calls[0]).toContain('2027-01-01');
  });

  it('refuses the fifth plan with plan_limit_reached and the day the count starts again', async () => {
    const { service } = setup({ rows: [] });
    const error = await service.reservePlan(USER, NOW).catch((e: { getStatus(): number; getResponse(): unknown }) => e);
    expect((error as { getStatus(): number }).getStatus()).toBe(403);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({
      code: 'plan_limit_reached', details: { limit: 4, resetsOn: '2027-01-01' },
    });
  });


  it('shows Free with plans left, and Premium with no limit', async () => {
    const free = await setup({ used: 3 }).service.mine(USER, NOW);
    expect(free).toMatchObject({ tier: 'free', current: null, usedThisMonth: 3, remaining: 1, resetsOn: '2027-01-01', paymentsOpen: false });
    const refunded = await setup({ used: 3, history: [period({ refundedAt: NOW })] }).service.mine(USER, NOW);
    expect(refunded.tier).toBe('free');
    const premium = await setup({ used: 12, history: [period()] }).service.mine(USER, NOW);
    expect(premium).toMatchObject({ tier: 'premium', remaining: null, usedThisMonth: 12 });
    expect(premium.current?.planCode).toBe('premium_month');
  });

  it('ch.164: the 12-month coupons need Premium in force and a 12-month period not refunded and not over', async () => {
    const free = setup();
    expect(await free.service.hasYearPlan(USER, NOW)).toBe(false);
    const { service, prisma } = setup({ premium: true });
    expect(await service.hasYearPlan(USER, NOW)).toBe(true);
    // No startsAt: a 12-month period bought during a monthly one counts before it starts.
    expect((prisma.subscription.count.mock.calls as unknown[][])[1][0]).toEqual({
      where: { userId: USER, planCode: 'premium_year', endsAt: { gt: NOW }, refundedAt: null },
    });
    prisma.subscription.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    expect(await service.hasYearPlan(USER, NOW)).toBe(false);
  });

  it('ch.166: plans have at most 7 days on Free, 14 on Premium by the month and 28 with the 12-month plan', async () => {
    const free = setup();
    expect(await free.service.maxPlanDays(USER, NOW)).toBe(7);
    expect((await free.service.mine(USER, NOW)).maxPlanDays).toBe(7);
    const month = setup({ premium: true, history: [period()] });
    month.prisma.subscription.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    expect(await month.service.maxPlanDays(USER, NOW)).toBe(14);
    expect(await month.service.mine(USER, NOW)).toMatchObject({ maxPlanDays: 14, premiumMaxPlanDays: 14, yearMaxPlanDays: 28 });
    const year = setup({ premium: true, history: [period({ planCode: 'premium_year' })] });
    expect(await year.service.maxPlanDays(USER, NOW)).toBe(28);
    expect((await year.service.mine(USER, NOW)).maxPlanDays).toBe(28);
    // A refunded 12-month period gives nothing.
    const refunded = setup({ history: [period(), period({ planCode: 'premium_year', refundedAt: NOW })] });
    expect((await refunded.service.mine(USER, NOW)).maxPlanDays).toBe(14);
  });

  it('ch.164: says the highest percent off now, per plan, from campaigns with an active product', async () => {
    const campaigns = [
      { productIds: ['a'], couponPercent: 5, yearCouponPercent: 20 },
      { productIds: ['b'], couponPercent: 8, yearCouponPercent: null },
      { productIds: ['off'], couponPercent: 50, yearCouponPercent: 90 },
    ];
    const sale = { campaigns, activeProducts: ['a', 'b'] };
    expect(await setup(sale).service.mine(USER, NOW)).toMatchObject({ monthOfferPercent: 8, yearOfferPercent: 20, myOfferPercent: null });
    expect((await setup({ ...sale, history: [period()] }).service.mine(USER, NOW)).myOfferPercent).toBe(8);
    const later = period({ planCode: 'premium_year', startsAt: new Date('2027-01-01T00:00:00.000Z'), endsAt: new Date('2028-01-01T00:00:00.000Z') });
    expect((await setup({ ...sale, history: [later, period()] }).service.mine(USER, NOW)).myOfferPercent).toBe(20);
    expect((await setup({ ...sale, history: [period(), { ...later, refundedAt: NOW }] }).service.mine(USER, NOW)).myOfferPercent).toBe(8);
    expect(await setup().service.plans(NOW)).toMatchObject({ monthOfferPercent: null, yearOfferPercent: null });
  });

  it('ch.158: canMakePlan reads the month of the given day; Premium always can', async () => {
    const full = setup({ used: 4 });
    expect(await full.service.canMakePlan(USER, '2026-12-22', NOW)).toBe(false);
    expect(full.prisma.planUsage.findUnique.mock.calls[0]).toEqual([expect.objectContaining({
      where: { userId_month: { userId: USER, month: new Date('2026-12-01T00:00:00.000Z') } },
    })]);
    expect(await setup({ used: 3 }).service.canMakePlan(USER, '2026-12-22', NOW)).toBe(true);
    expect(await setup({ used: 4, premium: true }).service.canMakePlan(USER, '2026-12-22', NOW)).toBe(true);
  });

  it('ch.158: a Premium plan is not counted, so the Free plans of the month stay as they were', async () => {
    const { prisma, service } = setup({ premium: true });
    const release = await service.reservePlan(USER, NOW);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    await release();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('chapter 136: AdminPlansService', () => {
  const plan = { code: 'premium_month', months: 1, priceVnd: 49000, active: true, updatedAt: NOW, updatedBy: null };
  function setup(found: Record<string, unknown> | null = plan, code: Record<string, unknown> | null = null) {
    const tx = {
      servicePlan: { findUnique: jest.fn(async () => found), update: jest.fn(async (_args: unknown) => ({})) },
      discountCode: { findUnique: jest.fn(async () => code), create: jest.fn(async () => ({})), update: jest.fn(async () => ({})) },
      auditEvent: { create: jest.fn(async (_args: unknown) => ({})) },
    };
    const prisma = {
      servicePlan: { findMany: jest.fn(() => Promise.resolve([plan])) },
      subscription: { groupBy: jest.fn(() => Promise.resolve([{ planCode: 'premium_month', _count: { _all: 2 } }])) },
      discountCode: { findUnique: jest.fn(async () => code) },
      $transaction: jest.fn(async (arg: unknown) => (typeof arg === 'function' ? (arg as (t: typeof tx) => unknown)(tx) : Promise.all(arg as Promise<unknown>[]))),
    };
    return { tx, service: new AdminPlansService(prisma as never, { open: false } as never) };
  }

  it('lists plans with active Premium accounts per plan', async () => {
    const result = await setup().service.plans(NOW);
    expect(result.items[0]).toMatchObject({ code: 'premium_month', priceVnd: 49000, activeSubscribers: 2 });
    expect(result.freeMonthlyPlans).toBe(4);
  });

  it('changes a price with the reason and both prices in the audit event', async () => {
    const { tx, service } = setup();
    await service.updatePlan(ADMIN, 'premium_month', { priceVnd: 59000, reason: 'new price' }, NOW);
    expect(tx.servicePlan.update).toHaveBeenCalledWith({
      where: { code: 'premium_month' }, data: { priceVnd: 59000, active: true, updatedAt: NOW, updatedBy: ADMIN },
    });
    expect(tx.auditEvent.create.mock.calls[0][0]).toMatchObject({
      data: {
        eventType: 'admin.service_plan_updated',
        metadata: { reason: 'new price', before: { priceVnd: 49000 }, after: { priceVnd: 59000 } },
      },
    });
  });

  it('refuses an unknown plan and a change that changes nothing', async () => {
    const { service } = setup();
    await expect(service.updatePlan(ADMIN, 'free', { priceVnd: 1000, reason: 'xxx' })).rejects.toMatchObject({ response: { code: 'service_plan_not_found' } });
    await expect(service.updatePlan(ADMIN, 'premium_month', { reason: 'xxx' })).rejects.toMatchObject({ response: { code: 'service_plan_no_change' } });
    await expect(service.updatePlan(ADMIN, 'premium_month', { priceVnd: 49000, active: true, reason: 'xxx' }))
      .rejects.toMatchObject({ response: { code: 'service_plan_no_change' } });
  });

  it('refuses a code that exists and stopping a code that is no longer active', async () => {
    const existing = { id: 'c', code: 'TET2027', percent: 20, maxUses: 1, usedCount: 1, expiresAt: null, disabledAt: null, createdBy: ADMIN, createdAt: NOW };
    const { service } = setup(plan, existing);
    await expect(service.createDiscountCode(ADMIN, { code: 'TET2027', percent: 20, reason: 'Tet' }))
      .rejects.toMatchObject({ response: { code: 'discount_code_exists' } });
    await expect(service.disableDiscountCode(ADMIN, 'c', 'stop', NOW)).rejects.toMatchObject({ response: { code: 'discount_code_not_active' } });
  });

  it('names the state of a code', () => {
    const base = { id: 'c', code: 'ABCD', percent: 10, maxUses: null, usedCount: 0, expiresAt: null, disabledAt: null, createdBy: ADMIN, createdAt: NOW };
    expect(codeDto(base, NOW).state).toBe('active');
    expect(codeDto({ ...base, expiresAt: NOW }, NOW).state).toBe('expired');
    expect(codeDto({ ...base, maxUses: 3, usedCount: 3 }, NOW).state).toBe('used_up');
    expect(codeDto({ ...base, disabledAt: NOW, expiresAt: NOW }, NOW).state).toBe('disabled');
  });
});
