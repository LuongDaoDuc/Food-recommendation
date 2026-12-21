import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import {
  DISCOUNT_CODE_PATTERN, MAX_DISCOUNT_DAYS, MAX_DISCOUNT_PERCENT, MAX_PRICE_VND, MIN_PRICE_VND, SERVICE_PLAN_CODES,
  ServicePlanCode,
} from '../subscriptions';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

export class ServicePlanDto {
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) code!: ServicePlanCode;
  @ApiProperty({ enum: [1, 12] }) months!: number;
  @ApiProperty({ description: 'Price in Vietnamese dong (illustrative).' }) priceVnd!: number;
}

export class PlansOverviewDto {
  @ApiProperty({ description: 'Meal plans an account can make each month on Free.' }) freeMonthlyPlans!: number;
  @ApiProperty({ description: 'Most days of one meal plan on Free (ch.145).' }) freeMaxPlanDays!: number;
  @ApiProperty({ description: 'Most days of one meal plan on Premium (ch.145).' }) premiumMaxPlanDays!: number;
  @ApiProperty({ description: 'Most days of one meal plan on the 12-month plan (ch.166).' }) yearMaxPlanDays!: number;
  @ApiProperty({ description: 'A new Free plan avoids the dishes of this many latest plans (ch.107).' }) freePlansAvoided!: number;
  @ApiProperty({ description: 'A new Premium plan avoids the dishes of this many latest plans (ch.145).' }) premiumPlansAvoided!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Highest percent off a sponsor gives the 1-month plan now; null when none (ch.164).' })
  monthOfferPercent!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'The same for the 12-month plan, which has deeper coupons (ch.164).' })
  yearOfferPercent!: number | null;
  @ApiProperty({ type: [ServicePlanDto], description: 'Premium plans on sale.' }) plans!: ServicePlanDto[];
  @ApiProperty({ description: 'True when the VNPay settings are present on the server (ch.137).' }) paymentsOpen!: boolean;
}

export class SubscriptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) planCode!: ServicePlanCode;
  @ApiProperty() priceVnd!: number;
  @ApiProperty() startsAt!: string;
  @ApiProperty() endsAt!: string;
  @ApiProperty({ nullable: true, type: String }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) refundedAt!: string | null;
}

export class MySubscriptionDto extends PlansOverviewDto {
  @ApiProperty({ enum: ['free', 'premium'] }) tier!: 'free' | 'premium';
  @ApiProperty({ nullable: true, type: Number, description: 'Highest percent off for this account now; null on Free or when none (ch.164).' })
  myOfferPercent!: number | null;
  @ApiProperty({ description: 'Most days of one new meal plan of this account now (ch.166).' }) maxPlanDays!: number;
  @ApiProperty({ type: SubscriptionDto, nullable: true, description: 'The Premium period in force now.' })
  current!: SubscriptionDto | null;
  @ApiProperty({ description: 'Meal plans made this month (APP_TIME_ZONE) while on Free; ch.158: plans made on Premium are not counted.' }) usedThisMonth!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Plans left this month; null on Premium (no limit).' })
  remaining!: number | null;
  @ApiProperty({ description: 'First day of next month, when the count starts again (YYYY-MM-DD).' }) resetsOn!: string;
  @ApiProperty({ type: [SubscriptionDto], description: 'Every Premium period, newest first.' }) history!: SubscriptionDto[];
}

// ------------------------------------------------------------------- administrators
export class AdminServicePlanDto extends ServicePlanDto {
  @ApiProperty() active!: boolean;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ description: 'Accounts whose Premium period on this plan is in force now.' }) activeSubscribers!: number;
}

export class AdminServicePlanListDto {
  @ApiProperty({ type: [AdminServicePlanDto] }) items!: AdminServicePlanDto[];
  @ApiProperty() freeMonthlyPlans!: number;
  @ApiProperty() paymentsOpen!: boolean;
}

export class UpdateServicePlanDto {
  @ApiPropertyOptional({ minimum: MIN_PRICE_VND, maximum: MAX_PRICE_VND })
  @IsOptional() @IsInt() @Min(MIN_PRICE_VND) @Max(MAX_PRICE_VND)
  priceVnd?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;

  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class DiscountCodeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() percent!: number;
  @ApiProperty({ nullable: true, type: Number }) maxUses!: number | null;
  @ApiProperty() usedCount!: number;
  @ApiProperty({ nullable: true, type: String }) expiresAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) disabledAt!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ enum: ['active', 'expired', 'used_up', 'disabled'] }) state!: 'active' | 'expired' | 'used_up' | 'disabled';
}

export class DiscountCodeListDto {
  @ApiProperty({ type: [DiscountCodeDto] }) items!: DiscountCodeDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

export class CreateDiscountCodeDto {
  @ApiProperty({ pattern: DISCOUNT_CODE_PATTERN.source, description: 'Upper-cased before it is stored.' })
  @Transform(upper) @IsString() @Matches(DISCOUNT_CODE_PATTERN)
  code!: string;

  @ApiProperty({ minimum: 1, maximum: MAX_DISCOUNT_PERCENT }) @IsInt() @Min(1) @Max(MAX_DISCOUNT_PERCENT) percent!: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100000, description: 'Empty: no limit.' })
  @IsOptional() @IsInt() @Min(1) @Max(100000)
  maxUses?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_DISCOUNT_DAYS, description: 'Valid for this many days; empty: no end.' })
  @IsOptional() @IsInt() @Min(1) @Max(MAX_DISCOUNT_DAYS)
  days?: number;

  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class DisableDiscountCodeDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}
