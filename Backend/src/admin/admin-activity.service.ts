import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DEFAULT_AUDIT_RETENTION_DAYS } from '../auth/audit-cleanup.service';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';
import { ACTIVITY_DEFAULT_DAYS, ActivityDayDto, ActivityOverviewDto } from './dto/admin-activity.dto';

type Counted = Exclude<keyof ActivityDayDto, 'day'>;
export type DayCountRow = { day: string; n: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The `days` calendar days that end with `today` ("YYYY-MM-DD"), oldest first. */
export function activityDays(today: string, days: number): string[] {
  const end = Date.parse(`${today}T00:00:00.000Z`);
  return Array.from({ length: days }, (_, index) => new Date(end - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10));
}

/** One row per day with every count, 0 where nothing happened; rows outside the days are dropped. */
export function activitySeries(days: string[], counts: Record<Counted, DayCountRow[]>): ActivityDayDto[] {
  const byDay = new Map(days.map((day) => [day, {
    day, registrations: 0, returningAccounts: 0, accountPlans: 0, guestSessions: 0, guestPlans: 0,
  } satisfies ActivityDayDto]));
  for (const key of Object.keys(counts) as Counted[]) {
    for (const row of counts[key]) {
      const entry = byDay.get(row.day);
      if (entry) entry[key] += Number(row.n);
    }
  }
  return days.map((day) => byDay.get(day)!);
}

/**
 * Chapter 135 (A6): what happened per day, as counts for the administrators' charts and the downloadable table.
 * Accounts and their plans are counted from their own rows (so deleted ones drop out), sign-ins from the audit log,
 * guests from the daily-count table, which never holds a session id. Days are calendar days in APP_TIME_ZONE.
 */
@Injectable()
export class AdminActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async overview(days = ACTIVITY_DEFAULT_DAYS, now = new Date()): Promise<ActivityOverviewDto> {
    const timeZone = this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE);
    const list = activityDays(todayInTimeZone(timeZone, now), days);
    const from = list[0];
    const to = list[list.length - 1];
    // A coarse bound on the instant keeps the scans short; the day itself is compared in the time zone.
    const since = new Date(Date.parse(`${from}T00:00:00.000Z`) - 2 * DAY_MS);
    const [registrations, returningAccounts, accountPlans, guests, first] = await withDatabase(() => Promise.all([
      this.prisma.$queryRaw<DayCountRow[]>`
        SELECT to_char((u."created_at" AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS "day", count(*)::int AS "n"
        FROM "auth"."users" u
        WHERE u."created_at" >= ${since}
        GROUP BY 1`,
      this.prisma.$queryRaw<DayCountRow[]>`
        SELECT to_char((a."occurred_at" AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS "day",
               count(DISTINCT a."actor_user_id")::int AS "n"
        FROM "auth"."audit_events" a
        JOIN "auth"."users" u ON u."id" = a."actor_user_id"
        WHERE a."event_type" = 'auth.login' AND a."outcome" = 'success' AND a."occurred_at" >= ${since}
          AND (a."occurred_at" AT TIME ZONE ${timeZone})::date > (u."created_at" AT TIME ZONE ${timeZone})::date
        GROUP BY 1`,
      this.prisma.$queryRaw<DayCountRow[]>`
        SELECT to_char((p."created_at" AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS "day", count(*)::int AS "n"
        FROM "app"."meal_plans" p
        WHERE p."user_id" IS NOT NULL AND p."created_at" >= ${since}
        GROUP BY 1`,
      this.prisma.dailyCount.findMany({
        where: { day: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
        select: { day: true, metric: true, count: true },
      }),
      this.prisma.dailyCount.findFirst({ orderBy: { day: 'asc' }, select: { day: true } }),
    ]));
    const guestRows = (metric: string): DayCountRow[] => guests
      .filter((row) => row.metric === metric)
      .map((row) => ({ day: row.day.toISOString().slice(0, 10), n: row.count }));
    return {
      timeZone,
      from,
      to,
      guestCountsSince: first ? first.day.toISOString().slice(0, 10) : null,
      loginHistoryDays: Number(this.config.get('AUDIT_RETENTION_DAYS', DEFAULT_AUDIT_RETENTION_DAYS)),
      series: activitySeries(list, {
        registrations, returningAccounts, accountPlans,
        guestSessions: guestRows('guest_sessions'), guestPlans: guestRows('guest_plans'),
      }),
    };
  }
}
