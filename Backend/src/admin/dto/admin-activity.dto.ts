import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export const ACTIVITY_MIN_DAYS = 7;
export const ACTIVITY_MAX_DAYS = 180;
export const ACTIVITY_DEFAULT_DAYS = 30;

export class ActivityQueryDto {
  @ApiPropertyOptional({ minimum: ACTIVITY_MIN_DAYS, maximum: ACTIVITY_MAX_DAYS, default: ACTIVITY_DEFAULT_DAYS })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(ACTIVITY_MIN_DAYS)
  @Max(ACTIVITY_MAX_DAYS)
  days?: number;
}

export class ActivityDayDto {
  @ApiProperty({ example: '2026-12-20' }) day!: string;
  @ApiProperty({ description: 'Accounts created that day (accounts deleted since are not counted).' }) registrations!: number;
  @ApiProperty({ description: 'Accounts created on an earlier day that signed in with a password that day.' })
  returningAccounts!: number;
  @ApiProperty({ description: 'Meal plans saved by accounts that day (plans deleted since are not counted).' }) accountPlans!: number;
  @ApiProperty({ description: 'New guest sessions that day (daily count, kept after the session is deleted).' }) guestSessions!: number;
  @ApiProperty({ description: 'Guest meal plans that day (daily count, kept after the session is deleted).' }) guestPlans!: number;
}

export class ActivityOverviewDto {
  @ApiProperty({ example: 'Asia/Ho_Chi_Minh', description: 'Days are counted in this time zone (APP_TIME_ZONE).' }) timeZone!: string;
  @ApiProperty({ example: '2026-11-21' }) from!: string;
  @ApiProperty({ example: '2026-12-20' }) to!: string;
  @ApiProperty({ nullable: true, type: String, description: 'First day with a guest count; guests are counted from then on.' })
  guestCountsSince!: string | null;
  @ApiProperty({ description: 'Sign-ins come from audit events, which are kept this many days.' }) loginHistoryDays!: number;
  @ApiProperty({ type: [ActivityDayDto], description: 'One row per day, oldest first, days without anything included.' })
  series!: ActivityDayDto[];
}
