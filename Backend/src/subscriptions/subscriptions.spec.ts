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
  function setup(opts: { premium?: boolean; rows?: { used: number }[]; history?: unknown[]; used?: number } = {}) {
    const prisma = {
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

  it('counts Premium plans with no limit', async () => {
    const { prisma, service } = setup({ premium: true });
    await service.reservePlan(USER, NOW);
    expect(prisma.$queryRaw.mock.calls[0]).not.toContain(FREE_MONTHLY_PLANS);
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

  it('cancel stops renewal once, with an audit event, and refuses without Premium', async () => {
    const tx = {
      subscription: {
        findFirst: jest.fn(async (): Promise<{ id: string; cancelledAt: Date | null } | null> => ({ id: 'sub', cancelledAt: null })),
        update: jest.fn(async (_args: unknown) => ({})),
      },
      auditEvent: { create: jest.fn(async (_args: unknown) => ({})) },
    };
    const { prisma, service } = setup({ history: [period({ cancelledAt: NOW })] });
    prisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => Promise<void>) => fn(tx));
    const result = await service.cancel(USER, NOW);
    expect(tx.subscription.update).toHaveBeenCalledWith({ where: { id: 'sub' }, data: { cancelledAt: NOW } });
    expect(tx.auditEvent.create.mock.calls[0][0]).toMatchObject({ data: { eventType: 'subscription.cancelled' } });
    expect(result.current?.cancelledAt).toBe(NOW.toISOString());

    tx.subscription.findFirst.mockResolvedValueOnce({ id: 'sub', cancelledAt: NOW });
    await expect(service.cancel(USER, NOW)).rejects.toMatchObject({ response: { code: 'subscription_already_cancelled' } });
    tx.subscription.findFirst.mockResolvedValueOnce(null);
    await expect(service.cancel(USER, NOW)).rejects.toMatchObject({ response: { code: 'subscription_not_active' } });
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
