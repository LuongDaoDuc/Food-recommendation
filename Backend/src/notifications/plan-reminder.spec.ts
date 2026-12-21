import { renderPlanReminder } from '../auth/email/email-templates';
import { localDateAndHour, nextDay, planLastDay, planToRemind, reminderExpiry } from './plan-reminder';
import { PlanReminderService } from './plan-reminder.service';

const TZ = 'Asia/Ho_Chi_Minh';
// 01:30 UTC = 08:30 in Vietnam on 21 Dec.
const AT_0830 = new Date('2026-12-21T01:30:00Z');
const AT_0730 = new Date('2026-12-21T00:30:00Z');
const plan = (start: string, days: number, reminderSentAt: Date | null = null) => ({
  id: `plan-${start}-${days}`, startDate: new Date(`${start}T00:00:00Z`), days, reminderSentAt,
});

describe('meal plan reminder rules (ch.151)', () => {
  it('finds the last day and the local hour', () => {
    expect(planLastDay(new Date('2026-12-15T00:00:00Z'), 7)).toBe('2026-12-21');
    expect(localDateAndHour(TZ, AT_0830)).toEqual({ date: '2026-12-21', hour: 8 });
    expect(localDateAndHour(TZ, new Date('2026-12-20T20:00:00Z'))).toEqual({ date: '2026-12-21', hour: 3 });
  });

  it('is due on the last day from 08:00 local, once', () => {
    const one = (p: ReturnType<typeof plan>) => planToRemind([p], TZ, AT_0830);
    expect(one(plan('2026-12-15', 7))?.id).toBe('plan-2026-12-15-7');
    expect(planToRemind([plan('2026-12-15', 7)], TZ, AT_0730)).toBeNull();
    expect(one(plan('2026-12-15', 8))).toBeNull();
    expect(one(plan('2026-12-14', 7))).toBeNull();
    expect(one(plan('2026-12-15', 7, AT_0730))).toBeNull();
  });

  it('ch.158: a plan made ahead does not hide the one ending today; a plan for tomorrow means no reminder', () => {
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    // Newer plan for next week (starts 28th): today's plan is still reminded.
    expect(planToRemind([plan('2026-12-28', 7), plan('2026-12-15', 7)], TZ, AT_0830)?.id).toBe('plan-2026-12-15-7');
    // The next plan starts tomorrow, or an overlapping plan covers tomorrow: nothing to remind.
    expect(planToRemind([plan('2026-12-22', 7), plan('2026-12-15', 7)], TZ, AT_0830)).toBeNull();
    expect(planToRemind([plan('2026-12-19', 7), plan('2026-12-15', 7)], TZ, AT_0830)).toBeNull();
  });

  it('drops an unsent reminder at the end of the local day', () => {
    expect(reminderExpiry(TZ, AT_0830).toISOString()).toBe('2026-12-21T17:30:00.000Z');
  });
});

describe('reminder e-mail (ch.151)', () => {
  it('names only the plan start and two links, in English and Vietnamese', () => {
    const en = renderPlanReminder({ publicUrl: 'https://app.example/', planStart: '2026-12-15' });
    expect(en.subject).toContain('Your meal plan ends today');
    expect(en.text).toContain('15 December 2026');
    expect(en.text).toContain('https://app.example/meal-plans');
    expect(en.text).toContain('https://app.example/account');
    const vi = renderPlanReminder({ publicUrl: 'https://app.example', planStart: '2026-12-15', language: 'vi' });
    expect(vi.subject).toContain('Hôm nay là ngày cuối của thực đơn');
    expect(vi.html).toContain('lang="vi"');
  });
});

describe('PlanReminderService (ch.151)', () => {
  function setup(plans: ReturnType<typeof plan>[], claimed = 1, canMakePlan = true) {
    const enqueue = jest.fn(async () => undefined);
    const tx = { mealPlan: { updateMany: jest.fn(async () => ({ count: claimed })) } };
    const findMany = jest.fn(async (_args: unknown) => plans.map((p, i) => ({
      language: i === 0 ? 'vi' : 'en',
      user: { id: `u${i}`, emailDisplay: `demo.user.${i}@example.com`, emailNormalized: `demo.user.${i}@example.com`, mealPlans: [p] },
    })));
    const prisma = {
      emailPreference: { findMany, findUnique: jest.fn(async () => null), upsert: jest.fn(async (args: { create: object }) => args.create) },
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const config = { get: (_key: string, fallback?: string) => (_key === 'APP_TIME_ZONE' ? TZ : fallback) };
    const subscriptions = { canMakePlan: jest.fn(async () => canMakePlan) };
    const service = new PlanReminderService(prisma as never, config as never, { enqueuePlanReminder: enqueue } as never, subscriptions as never);
    return { service, enqueue, tx, findMany, prisma, subscriptions };
  }

  it('asks only for accounts that turned it on, active, verified, role user, with plans from 15 days back (ch.158)', async () => {
    const { service, findMany } = setup([]);
    await service.runOnce(AT_0830);
    const args = findMany.mock.calls[0][0] as { where: Record<string, unknown>; select: { user: { select: { mealPlans: { where: unknown } } } } };
    expect(args.where).toEqual({ planReminder: true, user: { isActive: true, role: 'user', emailVerifiedAt: { not: null } } });
    expect(args.select.user.select.mealPlans.where).toEqual({ startDate: { gte: new Date('2026-11-22T00:00:00.000Z') } });
  });

  it('ch.158: no reminder to a Free account that cannot make a plan in tomorrow\'s month', async () => {
    const { service, enqueue, subscriptions } = setup([plan('2026-12-15', 7)], 1, false);
    expect(await service.runOnce(AT_0830)).toBe(0);
    expect(subscriptions.canMakePlan).toHaveBeenCalledWith('u0', '2026-12-22', AT_0830);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('queues a due plan once, with no dish or health detail', async () => {
    const { service, enqueue, tx } = setup([plan('2026-12-15', 7), plan('2026-12-20', 3)]);
    expect(await service.runOnce(AT_0830)).toBe(1);
    expect(tx.mealPlan.updateMany).toHaveBeenCalledWith({ where: { id: 'plan-2026-12-15-7', reminderSentAt: null }, data: { reminderSentAt: AT_0830 } });
    const message = (enqueue.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(Object.keys(message).sort()).toEqual(['expiresAt', 'id', 'language', 'planStart', 'recipient', 'userId']);
    expect(message).toMatchObject({ planStart: '2026-12-15', language: 'vi', userId: 'u0' });
  });

  it('does not queue when another run claimed the plan first', async () => {
    const { service, enqueue } = setup([plan('2026-12-15', 7)], 0);
    expect(await service.runOnce(AT_0830)).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('is off by default and saves the choice with its language', async () => {
    const { service, prisma } = setup([]);
    expect(await service.get('u1')).toEqual({ planReminder: false, language: 'en' });
    expect(await service.set('u1', { planReminder: true, language: 'vi' })).toEqual({ planReminder: true, language: 'vi' });
    expect(prisma.emailPreference.upsert).toHaveBeenCalled();
  });
});
