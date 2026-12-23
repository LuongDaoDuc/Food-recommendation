import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { PageQueryDto } from '../../recipe-reports/dto/recipe-report.dto';
import { DISCOUNT_CODE_PATTERN, SERVICE_PLAN_CODES, ServicePlanCode } from '../../subscriptions/subscriptions';
import { PAYMENT_STATUSES, PaymentStatus, REFUND_SETTLE_OUTCOMES, RefundSettleOutcome, ShownPaymentStatus } from '../payments';

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? (value.trim() === '' ? undefined : value.trim().toUpperCase()) : value;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class QuoteDto {
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) @IsIn(SERVICE_PLAN_CODES) planCode!: ServicePlanCode;

  @ApiPropertyOptional({ pattern: DISCOUNT_CODE_PATTERN.source, description: 'Upper-cased; empty means no code.' })
  @IsOptional() @Transform(upper) @IsString() @Matches(DISCOUNT_CODE_PATTERN)
  discountCode?: string;
}

export class CreatePaymentDto extends QuoteDto {
  @ApiPropertyOptional({ enum: ['en', 'vi'], default: 'en', description: 'Language of the VNPay page.' })
  @IsOptional() @IsIn(['en', 'vi'])
  language?: 'en' | 'vi';
}

export class QuoteResultDto {
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) planCode!: ServicePlanCode;
  @ApiProperty() months!: number;
  @ApiProperty() listPriceVnd!: number;
  @ApiProperty({ nullable: true, type: String }) discountCode!: string | null;
  @ApiProperty() discountPercent!: number;
  @ApiProperty() amountVnd!: number;
}

export class PaymentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) planCode!: ServicePlanCode;
  @ApiProperty() months!: number;
  @ApiProperty() listPriceVnd!: number;
  @ApiProperty() discountPercent!: number;
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ enum: [...PAYMENT_STATUSES, 'expired'] }) status!: ShownPaymentStatus;
  @ApiProperty({ description: 'Order number at VNPay (vnp_TxnRef).' }) txnRef!: string;
  @ApiProperty({ nullable: true, type: String }) bankCode!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() expiresAt!: string;
  @ApiProperty({ nullable: true, type: String }) paidAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) refundedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'End of the Premium period this payment bought.' })
  premiumUntil!: string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Ch.170: what is refunded or being refunded; null otherwise.' })
  refundAmountVnd!: number | null;
}

export class CreatedPaymentDto extends PaymentDto {
  @ApiProperty({ description: 'Send the browser here to pay (VNPay sandbox).' }) paymentUrl!: string;
}

export class PaymentListDto {
  @ApiProperty({ type: [PaymentDto] }) items!: PaymentDto[];
}

export class VnpayReturnDto {
  @ApiProperty({ description: 'The query parameters VNPay added to the return URL, unchanged.', type: Object })
  @IsObject()
  params!: Record<string, string>;
}

// ------------------------------------------------------------------- administrators
export class AdminPaymentQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: PAYMENT_STATUSES }) @IsOptional() @IsIn(PAYMENT_STATUSES) status?: PaymentStatus;
}

/** Ch.170: the part of the period not used yet, shown before a refund. */
export class RefundQuoteDto {
  @ApiProperty({ description: 'Whole days of the Premium period this payment bought.' }) periodDays!: number;
  @ApiProperty({ description: 'Days used; a day that has started counts as used.' }) usedDays!: number;
  @ApiProperty({ description: 'amountVnd × unused days / periodDays, rounded down; the default amount of a refund.' })
  suggestedVnd!: number;
}

export class AdminPaymentDto extends PaymentDto {
  @ApiProperty({ nullable: true, type: String, description: 'Null when the account was deleted.' }) email!: string | null;
  @ApiProperty({ nullable: true, type: String }) discountCode!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Transaction number at VNPay.' }) gatewayTxnNo!: string | null;
  @ApiProperty({ nullable: true, type: String }) responseCode!: string | null;
  @ApiProperty({ nullable: true, type: RefundQuoteDto, description: 'Ch.170: only for a paid payment whose period is known.' })
  refundQuote!: RefundQuoteDto | null;
}

export class AdminPaymentListDto {
  @ApiProperty({ type: [AdminPaymentDto] }) items!: AdminPaymentDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty() paymentsOpen!: boolean;
}

export class RefundPaymentDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
  /** Ch.170: checked against the payment (refund_amount_invalid); left out, refundQuote.suggestedVnd. */
  @ApiPropertyOptional({ minimum: 1, description: 'Amount to refund, at most what was paid; default: the unused part of the period.' })
  @IsOptional() @IsInt() @Min(1)
  amountVnd?: number;
}

/** Ch.159: what VNPay did with a payment left "refunding", as the administrator read it in the merchant portal. */
export class SettleRefundDto {
  @ApiProperty({ enum: REFUND_SETTLE_OUTCOMES }) @IsIn(REFUND_SETTLE_OUTCOMES) outcome!: RefundSettleOutcome;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
  @ApiPropertyOptional({ maxLength: 32, description: 'VNPay refund transaction number, when the portal shows one' })
  @IsOptional() @Transform(trim) @IsString() @Matches(/^[A-Za-z0-9_-]{1,32}$/) refundTxnNo?: string;
}

export class RevenueQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 366, default: 30 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(366)
  days?: number;
}

export class RevenueDayDto {
  @ApiProperty({ description: 'YYYY-MM-DD in APP_TIME_ZONE.' }) day!: string;
  @ApiProperty() paidVnd!: number;
  @ApiProperty() refundedVnd!: number;
  @ApiProperty() payments!: number;
}

export class RevenuePlanDto {
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) planCode!: ServicePlanCode;
  @ApiProperty() payments!: number;
  @ApiProperty() paidVnd!: number;
}

export class RevenueDto {
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty({ description: 'Paid in the period, refunded ones included.' }) paidVnd!: number;
  @ApiProperty({ description: 'Refunded in the period.' }) refundedVnd!: number;
  @ApiProperty() netVnd!: number;
  @ApiProperty({ description: 'List price minus amount paid, over payments paid in the period.' }) discountVnd!: number;
  @ApiProperty() paidCount!: number;
  @ApiProperty() refundedCount!: number;
  @ApiProperty({ description: 'Payments started in the period that failed.' }) failedCount!: number;
  @ApiProperty({ description: 'Payments started in the period still pending or expired.' }) pendingCount!: number;
  @ApiProperty({ type: [RevenuePlanDto] }) byPlan!: RevenuePlanDto[];
  @ApiProperty({ type: [RevenueDayDto] }) days!: RevenueDayDto[];
  @ApiProperty({ description: 'Always true here: the gateway is the VNPay sandbox, no real money.' }) sandbox!: boolean;
}
