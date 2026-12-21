import { renderPlanReminder } from '../auth/email/email-templates';
import { localDateAndHour, planLastDay, reminderDue, reminderExpiry } from './plan-reminder';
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
    expect(reminderDue(plan('2026-12-15', 7), TZ, AT_0830)).toBe(true);
    expect(reminderDue(plan('2026-12-15', 7), TZ, AT_0730)).toBe(false);
    expect(reminderDue(plan('2026-12-15', 8), TZ, AT_0830)).toBe(false);
    expect(reminderDue(plan('2026-12-14', 7), TZ, AT_0830)).toBe(false);
    expect(reminderDue(plan('2026-12-15', 7, AT_0730), TZ, AT_0830)).toBe(false);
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
  function setup(plans: ReturnType<typeof plan>[], claimed = 1) {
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
    const service = new PlanReminderService(prisma as never, config as never, { enqueuePlanReminder: enqueue } as never);
    return { service, enqueue, tx, findMany, prisma };
  }

  it('asks only for accounts that turned it on, active, verified, role user, with their newest plan', async () => {
    const { service, findMany } = setup([]);
    await service.runOnce(AT_0830);
    const args = findMany.mock.calls[0][0] as { where: Record<string, unknown>; select: { user: { select: { mealPlans: { take: number } } } } };
    expect(args.where).toEqual({ planReminder: true, user: { isActive: true, role: 'user', emailVerifiedAt: { not: null } } });
    expect(args.select.user.select.mealPlans.take).toBe(1);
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
