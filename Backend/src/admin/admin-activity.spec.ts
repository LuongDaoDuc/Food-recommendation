import { ConfigService } from '@nestjs/config';
import { addDailyCount } from '../common/daily-counts';
import { PrismaService } from '../prisma/prisma.service';
import { activityDays, activitySeries, AdminActivityService } from './admin-activity.service';

describe('ch.135 activity per day (A6)', () => {
  it('lists the days that end today, oldest first, across a month end', () => {
    expect(activityDays('2026-12-02', 7)).toEqual([
      '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02',
    ]);
    expect(activityDays('2026-12-20', 30)).toHaveLength(30);
  });

  it('fills days without anything with 0 and drops rows outside the days', () => {
    const series = activitySeries(['2026-12-19', '2026-12-20'], {
      registrations: [{ day: '2026-12-20', n: 2 }, { day: '2026-12-10', n: 9 }],
      returningAccounts: [{ day: '2026-12-19', n: 1 }],
      accountPlans: [],
      guestSessions: [{ day: '2026-12-20', n: 4 }],
      guestPlans: [{ day: '2026-12-20', n: 3 }],
    });
    expect(series).toEqual([
      { day: '2026-12-19', registrations: 0, returningAccounts: 1, accountPlans: 0, guestSessions: 0, guestPlans: 0 },
      { day: '2026-12-20', registrations: 2, returningAccounts: 0, accountPlans: 0, guestSessions: 4, guestPlans: 3 },
    ]);
  });

  it('counts days in APP_TIME_ZONE and reads guests from the daily counts only', async () => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce([{ day: '2026-12-21', n: 1 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ day: '2026-12-15', n: 2 }]);
    const prisma = {
      $queryRaw: queryRaw,
      dailyCount: {
        findMany: jest.fn(async () => [
          { day: new Date('2026-12-21T00:00:00Z'), metric: 'guest_sessions', count: 5 },
          { day: new Date('2026-12-21T00:00:00Z'), metric: 'guest_plans', count: 2 },
        ]),
        findFirst: jest.fn(async () => ({ day: new Date('2026-12-20T00:00:00Z') })),
      },
    } as unknown as PrismaService;
    const config = { get: (key: string, fallback: unknown) => (key === 'APP_TIME_ZONE' ? 'Asia/Ho_Chi_Minh' : fallback) };
    // 18:30 UTC on the 20th is already the 21st in Hanoi.
    const result = await new AdminActivityService(prisma, config as unknown as ConfigService)
      .overview(7, new Date('2026-12-20T18:30:00Z'));
    expect(result).toMatchObject({ timeZone: 'Asia/Ho_Chi_Minh', from: '2026-12-15', to: '2026-12-21', guestCountsSince: '2026-12-20', loginHistoryDays: 180 });
    expect(result.series.at(-1)).toEqual({
      day: '2026-12-21', registrations: 1, returningAccounts: 0, accountPlans: 0, guestSessions: 5, guestPlans: 2,
    });
    expect(result.series[0].accountPlans).toBe(2);
    // The time zone goes in as a bound value, never into the SQL text.
    const sql = (queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).not.toContain('Asia/Ho_Chi_Minh');
    expect(queryRaw.mock.calls[0]).toContain('Asia/Ho_Chi_Minh');
    // Sign-ins of the day an account was made are not "returning".
    expect((queryRaw.mock.calls[1][0] as string[]).join('?')).toMatch(/::date > \(u\."created_at"/);
  });
});

describe('ch.135 daily counts', () => {
  it('adds one to the count of the day in the given time zone, with only day and metric', async () => {
    const executeRaw = jest.fn(async () => 1);
    await addDailyCount({ $executeRaw: executeRaw } as unknown as PrismaService, 'guest_plans', 'Asia/Ho_Chi_Minh', new Date('2026-12-20T18:30:00Z'));
    const call = executeRaw.mock.calls[0] as unknown[];
    expect(call.slice(1)).toEqual(['2026-12-21', 'guest_plans']);
    expect((call[0] as string[]).join('?')).toMatch(/ON CONFLICT \("day", "metric"\) DO UPDATE SET "count" = "app"\."daily_counts"\."count" \+ 1/);
  });

  it('never fails the request that is counted', async () => {
    const executeRaw = jest.fn(async () => { throw new Error('relation "app.daily_counts" does not exist'); });
    await expect(addDailyCount({ $executeRaw: executeRaw } as unknown as PrismaService, 'guest_sessions', 'UTC')).resolves.toBeUndefined();
  });
});
