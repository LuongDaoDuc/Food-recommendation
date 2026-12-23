import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RevenueDto, RevenueQueryDto } from '../../payments/dto/payment.dto';
import { SERVICE_PLAN_CODES, ServicePlanCode } from '../../subscriptions/subscriptions';

/** Ch.143: same period as GET /admin/revenue (1 to 366 days). */
export class RevenueOverviewQueryDto extends RevenueQueryDto {}

export class RevenueOverviewDayDto {
  @ApiProperty({ example: '2026-12-20', description: 'YYYY-MM-DD in APP_TIME_ZONE.' }) day!: string;
  @ApiProperty({ description: 'Premium paid that day (refunded ones included).' }) premiumPaidVnd!: number;
  @ApiProperty({ description: 'Premium refunded that day.' }) premiumRefundedVnd!: number;
  @ApiProperty({ description: 'premiumPaidVnd - premiumRefundedVnd' }) premiumNetVnd!: number;
  @ApiProperty() payments!: number;
  @ApiProperty({ description: 'Clicks on sponsored products that day.' }) sponsorClicks!: number;
  @ApiProperty({ description: 'Clicks x the campaign rate; an estimate, no money moves.' }) commissionVnd!: number;
  @ApiProperty({ description: 'premiumNetVnd + commissionVnd' }) totalVnd!: number;
}

export class RevenueCampaignDto {
  @ApiProperty() campaignId!: string;
  @ApiProperty() campaignName!: string;
  @ApiProperty() sponsorName!: string;
  @ApiProperty({ description: 'The rate the campaign has now.' }) clickRateVnd!: number;
  @ApiProperty() views!: number;
  @ApiProperty() clicks!: number;
  @ApiProperty() commissionVnd!: number;
}

/** A payment paid or refunded in the period, without the account (the export is aggregate). */
export class RevenueTransactionDto {
  @ApiProperty() txnRef!: string;
  @ApiProperty({ enum: SERVICE_PLAN_CODES }) planCode!: ServicePlanCode;
  @ApiProperty() status!: string;
  @ApiProperty() listPriceVnd!: number;
  @ApiProperty() discountPercent!: number;
  @ApiPropertyOptional({ type: String, nullable: true }) discountCode!: string | null;
  @ApiProperty() amountVnd!: number;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'ISO time.' }) paidAt!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'ISO time.' }) refundedAt!: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Ch.170: what went back, for a refunded payment.' })
  refundAmountVnd!: number | null;
}

export class RevenueOverviewDto {
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty({ example: 'Asia/Ho_Chi_Minh' }) timeZone!: string;
  @ApiProperty({ type: RevenueDto, description: 'What GET /admin/revenue returns for the same period.' }) premium!: RevenueDto;
  @ApiProperty() sponsorViews!: number;
  @ApiProperty() sponsorClicks!: number;
  @ApiProperty({ description: 'Estimated commission over the period; no money moves.' }) commissionVnd!: number;
  @ApiProperty({ description: 'premium.netVnd + commissionVnd' }) totalVnd!: number;
  @ApiProperty({ type: [RevenueOverviewDayDto] }) days!: RevenueOverviewDayDto[];
  @ApiProperty({ type: [RevenueCampaignDto], description: 'Campaigns with views or clicks in the period, highest commission first.' })
  campaigns!: RevenueCampaignDto[];
  @ApiProperty({ type: [RevenueTransactionDto], description: 'Oldest first, at most 5000.' }) transactions!: RevenueTransactionDto[];
  @ApiProperty({ description: 'How many payments were paid or refunded in the period (may exceed transactions.length).' })
  transactionCount!: number;
}
