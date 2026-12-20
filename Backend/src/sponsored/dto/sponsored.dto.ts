import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID,
  Length, Matches, Max, Min,
} from 'class-validator';
import { DIETARY_FLAGS } from '../../ml/ml.types';
import {
  AUDIENCES, type Audience, EVENT_KINDS, type EventKind, MAX_CLICK_RATE_VND, MAX_PRODUCTS_PER_CAMPAIGN, PLACEMENTS, type Placement,
  PRODUCT_KINDS, type ProductKind,
} from '../sponsored';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ------------------------------------------------------------------ people

export class SponsoredSettingsDto {
  @ApiProperty({ description: 'Sponsored suggestions turned on (off by default).' }) enabled!: boolean;
  @ApiProperty({ nullable: true, type: String }) enabledAt!: string | null;
  @ApiProperty({ enum: AUDIENCES, description: 'Free: a block under meal plans when on. Premium: the Offers page only.' })
  tier!: Audience;
}

export class UpdateSponsoredSettingsDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
}

export class SponsoredReasonDto {
  @ApiProperty({ example: 'calcium' }) nutrient!: string;
  @ApiProperty({ description: 'In one portion.' }) amount!: number;
  @ApiProperty({ enum: ['mg', 'µg'] }) unit!: 'mg' | 'µg';
  @ApiProperty({ description: 'Share of the daily need in one portion, %.' }) percentOfNeed!: number;
  @ApiProperty({ description: "The plan's estimate is below the need on at least one day (meal plan block only)." })
  planBelowNeed!: boolean;
  @ApiProperty({ description: 'A ticked health condition prefers this nutrient.' }) forCondition!: boolean;
}

export class SponsoredItemDto {
  @ApiProperty() productId!: string;
  @ApiProperty() campaignId!: string;
  @ApiProperty() sponsorName!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: PRODUCT_KINDS }) kind!: ProductKind;
  @ApiProperty({ example: '1 cup' }) portion!: string;
  @ApiProperty({ description: 'Energy of one portion (0 for supplements).' }) calories!: number;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ description: 'Sample data made for the project.' }) sample!: boolean;
  @ApiProperty({ type: [SponsoredReasonDto] }) reasons!: SponsoredReasonDto[];
}

export class SponsoredPlanDto {
  @ApiProperty({
    enum: ['shown', 'off', 'premium', 'none', 'unavailable'],
    description: 'off: not turned on; premium: never shown in plans; none: no product fits; unavailable: the plan\'s estimates could not be read.',
  })
  status!: 'shown' | 'off' | 'premium' | 'none' | 'unavailable';
  @ApiProperty({ type: [SponsoredItemDto] }) items!: SponsoredItemDto[];
}

export class SponsoredOffersDto {
  @ApiProperty({ enum: ['shown', 'free', 'no_health_profile'] }) status!: 'shown' | 'free' | 'no_health_profile';
  @ApiProperty({ type: [SponsoredItemDto] }) items!: SponsoredItemDto[];
  @ApiProperty({ description: 'Products left out by the allergy, health condition and upper limit checks.' }) leftOut!: number;
}

export class SponsoredEventDto {
  @ApiProperty() @IsUUID() productId!: string;
  @ApiProperty() @IsUUID() campaignId!: string;
  @ApiProperty({ enum: PLACEMENTS }) @IsIn(PLACEMENTS) placement!: Placement;
  @ApiProperty({ enum: EVENT_KINDS }) @IsIn(EVENT_KINDS) kind!: EventKind;
}

// ------------------------------------------------------------------ administrators

export class AdminSponsorDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() sample!: boolean;
  @ApiProperty() active!: boolean;
  @ApiProperty() products!: number;
  @ApiProperty() createdAt!: string;
}

export class AdminSponsorListDto {
  @ApiProperty({ type: [AdminSponsorDto] }) items!: AdminSponsorDto[];
}

export class CreateSponsorDto {
  @ApiProperty({ minLength: 2, maxLength: 80 }) @Transform(trim) @IsString() @Length(2, 80) name!: string;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class UpdateActiveDto {
  @ApiProperty() @IsBoolean() active!: boolean;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class AdminSponsoredProductDto {
  @ApiProperty() id!: string;
  @ApiProperty() sponsorId!: string;
  @ApiProperty() sponsorName!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: PRODUCT_KINDS }) kind!: ProductKind;
  @ApiProperty({ nullable: true, type: String }) sideFoodKey!: string | null;
  @ApiProperty() portion!: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' }, description: 'Per portion.' })
  amounts!: Record<string, number>;
  @ApiProperty({ type: [String] }) dietary!: string[];
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty() sample!: boolean;
  @ApiProperty() active!: boolean;
}

export class SideFoodOptionDto {
  @ApiProperty() key!: string;
  @ApiProperty() name!: string;
  @ApiProperty() portion!: string;
}

export class AdminSponsoredProductListDto {
  @ApiProperty({ type: [AdminSponsoredProductDto] }) items!: AdminSponsoredProductDto[];
  @ApiProperty({ type: [SideFoodOptionDto], description: 'USDA side foods a food product can take its amounts from.' })
  sideFoods!: SideFoodOptionDto[];
  @ApiProperty({ type: [String], description: 'Nutrients a supplement may state (no vitamin K).' })
  supplementNutrients!: string[];
}

export class CreateSponsoredProductDto {
  @ApiProperty() @IsUUID() sponsorId!: string;
  @ApiProperty({ minLength: 2, maxLength: 120 }) @Transform(trim) @IsString() @Length(2, 120) name!: string;
  @ApiProperty({ enum: PRODUCT_KINDS }) @IsIn(PRODUCT_KINDS) kind!: ProductKind;

  @ApiPropertyOptional({ description: 'Food: a USDA side food key.' })
  @IsOptional() @IsString() @Length(1, 48) sideFoodKey?: string;

  @ApiPropertyOptional({ description: 'Supplement: one dose, e.g. "1 tablet".' })
  @IsOptional() @Transform(trim) @IsString() @Length(1, 60) portion?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'number' }, description: 'Supplement: amounts per dose.' })
  @IsOptional() @IsObject() amounts?: Record<string, number>;

  @ApiPropertyOptional({ enum: DIETARY_FLAGS, isArray: true, description: 'Supplement: dietary flags it meets.' })
  @IsOptional() @IsArray() @ArrayUnique() @IsIn(DIETARY_FLAGS, { each: true }) dietary?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Supplement: its ingredients, matched against excluded ingredients.' })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 60, { each: true }) words?: string[];

  @ApiPropertyOptional({ maxLength: 300 }) @IsOptional() @Transform(trim) @IsString() @Length(0, 300) description?: string;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class AdminCampaignDto {
  @ApiProperty() id!: string;
  @ApiProperty() sponsorId!: string;
  @ApiProperty() sponsorName!: string;
  @ApiProperty() name!: string;
  @ApiProperty() startsOn!: string;
  @ApiProperty() endsOn!: string;
  @ApiProperty() clickRateVnd!: number;
  @ApiProperty({ type: [String] }) productIds!: string[];
  @ApiProperty({ nullable: true, type: String }) disabledAt!: string | null;
  @ApiProperty({ enum: ['scheduled', 'running', 'ended', 'disabled'] }) state!: 'scheduled' | 'running' | 'ended' | 'disabled';
}

export class AdminCampaignListDto {
  @ApiProperty({ type: [AdminCampaignDto] }) items!: AdminCampaignDto[];
}

export class CreateCampaignDto {
  @ApiProperty() @IsUUID() sponsorId!: string;
  @ApiProperty({ minLength: 2, maxLength: 80 }) @Transform(trim) @IsString() @Length(2, 80) name!: string;
  @ApiProperty({ example: '2027-01-01' }) @Matches(DATE) startsOn!: string;
  @ApiProperty({ example: '2027-03-31' }) @Matches(DATE) endsOn!: string;
  @ApiProperty({ minimum: 0, maximum: MAX_CLICK_RATE_VND, description: 'Estimated commission per click (dong).' })
  @IsInt() @Min(0) @Max(MAX_CLICK_RATE_VND) clickRateVnd!: number;
  @ApiProperty({ type: [String] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_PRODUCTS_PER_CAMPAIGN) @ArrayUnique() @IsUUID('all', { each: true })
  productIds!: string[];
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class ReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class SponsorStatsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, default: 30 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days?: number;
}

export class ViewsClicksDto {
  @ApiProperty() views!: number;
  @ApiProperty() clicks!: number;
}

export class ProductStatsDto {
  @ApiProperty() productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() views!: number;
  @ApiProperty() clicks!: number;
}

export class CampaignStatsDto {
  @ApiProperty() campaignId!: string;
  @ApiProperty() campaignName!: string;
  @ApiProperty() sponsorName!: string;
  @ApiProperty() clickRateVnd!: number;
  @ApiProperty() views!: number;
  @ApiProperty() clicks!: number;
  @ApiProperty({ description: 'clicks x clickRateVnd; an estimate, no money moves.' }) estimatedCommissionVnd!: number;
  @ApiProperty({ type: ViewsClicksDto }) free!: ViewsClicksDto;
  @ApiProperty({ type: ViewsClicksDto }) premium!: ViewsClicksDto;
  @ApiProperty({ type: [ProductStatsDto] }) products!: ProductStatsDto[];
}

export class SponsorStatsDto {
  @ApiProperty() days!: number;
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty() timeZone!: string;
  @ApiProperty() views!: number;
  @ApiProperty() clicks!: number;
  @ApiProperty() estimatedCommissionVnd!: number;
  @ApiProperty({ type: [CampaignStatsDto] }) campaigns!: CampaignStatsDto[];
}
