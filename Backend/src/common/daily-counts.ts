import { Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { todayInTimeZone } from './time-zone';

/**
 * Chapter 135 (A6): counts per day of what guests do, kept after the guest's session and plans are deleted. A row is
 * only (day, metric, count): no session id, token or anything else that could link it to a guest or an account.
 */
export const DAILY_METRICS = ['guest_sessions', 'guest_plans'] as const;
export type DailyMetric = (typeof DAILY_METRICS)[number];

const logger = new Logger('DailyCounts');

/**
 * Adds one to today's count (the day in APP_TIME_ZONE). One atomic statement, so two requests at once both count.
 * A failure is logged and never fails the guest's own request: the count is a statistic, the trial is the service.
 */
export async function addDailyCount(prisma: PrismaService, metric: DailyMetric, timeZone: string, now = new Date()): Promise<void> {
  const day = todayInTimeZone(timeZone, now);
  try {
    await prisma.$executeRaw`
      INSERT INTO "app"."daily_counts" ("day", "metric", "count")
      VALUES (${day}::date, ${metric}, 1)
      ON CONFLICT ("day", "metric") DO UPDATE SET "count" = "app"."daily_counts"."count" + 1`;
  } catch (error) {
    logger.warn(`daily count ${metric} not added: ${error instanceof Error ? error.message : String(error)}`);
  }
}
