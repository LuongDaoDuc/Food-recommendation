import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID,
  Length, Matches, Max, Min, ValidateIf,
} from 'class-validator';
import { DIETARY_FLAGS } from '../../ml/ml.types';
import {
  AUDIENCES, type Audience, EVENT_KINDS, type EventKind, MAX_CLICK_RATE_VND, MAX_COUPON_PERCENT, MAX_PRODUCTS_PER_CAMPAIGN, PLACEMENTS, type Placement,
  PRODUCT_KINDS, type ProductKind,
} from '../sponsored';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ------------------------------------------------------------------ people

export class SponsoredSettingsDto {
  @ApiProperty({ enum: AUDIENCES, description: 'Free: a block under meal plans, always on (Ch.163). Premium: the Offers page only.' })
  tier!: Audience;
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
  @ApiProperty({ nullable: true, type: String, description: "The sponsor's website (ch.142)." }) sponsorUrl!: string | null;
  @ApiProperty({ nullable: true, type: String }) sponsorDescription!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'GET /sponsored/images/{id}.' }) sponsorLogoId!: string | null;
  @ApiProperty({ nullable: true, type: String, description: "The product's page at the sponsor." }) productUrl!: string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Reference price stated by the sponsor; the app sells nothing.' })
  priceVnd!: number | null;
  @ApiProperty({ nullable: true, type: String }) headline!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Text of the campaign.' }) body!: string | null;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '10 % off' }) couponText!: string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Percent off (ch.164).' }) couponPercent!: number | null;
  @ApiProperty({ description: 'This is the deeper coupon of the 12-month plan (ch.164).' }) couponForYear!: boolean;
  @ApiProperty({ description: 'Monthly Premium: the campaign has a deeper coupon for the 12-month plan (its code is not sent).' })
  yearCouponExists!: boolean;
  @ApiProperty({ nullable: true, type: Number, description: 'Premium: the reference price with the coupon; the app sells nothing.' })
  priceWithCouponVnd!: number | null;
  @ApiProperty({ description: 'Last day of the campaign: the coupon is valid until then.' }) endsOn!: string;
  @ApiProperty({ nullable: true, type: String, description: 'GET /sponsored/images/{imageId}: the product picture, else the campaign one.' })
  imageId!: string | null;
  @ApiProperty({ type: [SponsoredReasonDto] }) reasons!: SponsoredReasonDto[];
}

export class SponsoredPlanDto {
  @ApiProperty({
    enum: ['shown', 'premium', 'none', 'unavailable'],
    description: 'off: not turned on; premium: never shown in plans; none: no product fits; unavailable: the plan\'s estimates could not be read.',
  })
  status!: 'shown' | 'premium' | 'none' | 'unavailable';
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
  @ApiProperty({ nullable: true, type: String }) websiteUrl!: string | null;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'GET /sponsored/images/{id}.' }) logoImageId!: string | null;
  @ApiProperty({ nullable: true, type: String }) contactName!: string | null;
  @ApiProperty({ nullable: true, type: String }) contactEmail!: string | null;
  @ApiProperty({ nullable: true, type: String }) contactPhone!: string | null;
  @ApiProperty({ nullable: true, type: String }) notes!: string | null;
  @ApiProperty() sample!: boolean;
  @ApiProperty() active!: boolean;
  @ApiProperty() products!: number;
  @ApiProperty() createdAt!: string;
}

export class AdminSponsorListDto {
  @ApiProperty({ type: [AdminSponsorDto] }) items!: AdminSponsorDto[];
  @ApiPropertyOptional({ description: 'Id of the sponsor just added (ch.142: its logo is uploaded next).' }) createdId?: string;
}

/** http(s) with a host; javascript:, data: and the like are refused (ch.142). */
export const WEBSITE_URL = /^https?:\/\/[^\s/$.?#][^\s]*$/i;
export const PHONE = /^[+0-9 ().-]{6,20}$/;
export const COUPON_CODE = /^[A-Za-z0-9_-]{3,30}$/;
export const MAX_PRICE_VND = 100_000_000;
/** Ch.142: an empty string clears a field (null); a field left out keeps its value. */
const emptyToNull = ({ value }: { value: unknown }) => {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' ? null : v;
};
/** Validate only when a value is given (null clears). */
const given = ValidateIf((_o, v) => v !== undefined && v !== null);

/** Ch.142: what people see about a sponsor, and its contact for administrators only. */
class SponsorFieldsDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 300, example: 'https://example.com' })
  @Transform(emptyToNull) @given @IsString() @Length(10, 300) @Matches(WEBSITE_URL) websiteUrl?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 300 }) @Transform(emptyToNull) @given @IsString() @Length(1, 300) description?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 80, description: 'Administrators only.' })
  @Transform(emptyToNull) @given @IsString() @Length(1, 80) contactName?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 254, description: 'Administrators only.' })
  @Transform(emptyToNull) @given @IsEmail() @Length(3, 254) contactEmail?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 20, description: 'Administrators only.' })
  @Transform(emptyToNull) @given @Matches(PHONE) contactPhone?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 500, description: 'Administrators only.' })
  @Transform(emptyToNull) @given @IsString() @Length(1, 500) notes?: string | null;
}

export class CreateSponsorDto extends SponsorFieldsDto {
  @ApiProperty({ minLength: 2, maxLength: 80 }) @Transform(trim) @IsString() @Length(2, 80) name!: string;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

/** Ch.142: turn a sponsor on or off and/or change its details; a field left out keeps its value. */
export class UpdateSponsorDto extends SponsorFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional({ minLength: 2, maxLength: 80 }) @IsOptional() @Transform(trim) @IsString() @Length(2, 80) name?: string;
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
  @ApiProperty({ nullable: true, type: String, description: 'GET /sponsored/images/{imageId} (ch.142).' }) imageId!: string | null;
  @ApiProperty({ nullable: true, type: String }) productUrl!: string | null;
  @ApiProperty({ nullable: true, type: Number }) priceVnd!: number | null;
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
  @ApiPropertyOptional({ description: 'Id of the product just added (ch.142: its picture is uploaded next).' }) createdId?: string;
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
  @ApiPropertyOptional({ nullable: true, maxLength: 300, description: "The product's page at the sponsor (ch.142)." })
  @Transform(emptyToNull) @given @IsString() @Length(10, 300) @Matches(WEBSITE_URL) productUrl?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: MAX_PRICE_VND, description: 'Reference price (ch.142).' })
  @given @IsInt() @Min(0) @Max(MAX_PRICE_VND) priceVnd?: number | null;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

/** Ch.142: what people see about a product; its kind and amounts never change (add a new product instead). */
export class UpdateSponsoredProductDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional({ minLength: 2, maxLength: 120 }) @IsOptional() @Transform(trim) @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional({ nullable: true, maxLength: 300 }) @Transform(emptyToNull) @given @IsString() @Length(1, 300) description?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  @Transform(emptyToNull) @given @IsString() @Length(10, 300) @Matches(WEBSITE_URL) productUrl?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: MAX_PRICE_VND })
  @given @IsInt() @Min(0) @Max(MAX_PRICE_VND) priceVnd?: number | null;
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
  @ApiProperty({ nullable: true, type: String, description: 'GET /sponsored/images/{imageId} (ch.142).' }) imageId!: string | null;
  @ApiProperty({ nullable: true, type: String }) headline!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) couponText!: string | null;
  @ApiProperty({ nullable: true, type: Number }) couponPercent!: number | null;
  @ApiProperty({ nullable: true, type: String, description: '12-month Premium only (ch.164).' }) yearCouponCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) yearCouponText!: string | null;
  @ApiProperty({ nullable: true, type: Number }) yearCouponPercent!: number | null;
}

export class AdminCampaignListDto {
  @ApiProperty({ type: [AdminCampaignDto] }) items!: AdminCampaignDto[];
  @ApiPropertyOptional({ description: 'Id of the campaign just added (ch.142: its picture is uploaded next).' }) createdId?: string;
}

export class CreateCampaignDto {
  @ApiProperty() @IsUUID() sponsorId!: string;
  @ApiPropertyOptional({ nullable: true, maxLength: 100 }) @Transform(emptyToNull) @given @IsString() @Length(3, 100) headline?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 300 }) @Transform(emptyToNull) @given @IsString() @Length(1, 300) body?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'MILK10' }) @Transform(emptyToNull) @given @Matches(COUPON_CODE) couponCode?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 120 }) @Transform(emptyToNull) @given @IsString() @Length(3, 120) couponText?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: MAX_COUPON_PERCENT, description: 'Percent off, for the price with the code (ch.164).' })
  @given @IsInt() @Min(1) @Max(MAX_COUPON_PERCENT) couponPercent?: number | null;
  @ApiPropertyOptional({ nullable: true, example: 'MILKYEAR20', description: 'Deeper coupon, 12-month Premium only (ch.164).' })
  @Transform(emptyToNull) @given @Matches(COUPON_CODE) yearCouponCode?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 120 }) @Transform(emptyToNull) @given @IsString() @Length(3, 120) yearCouponText?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: MAX_COUPON_PERCENT })
  @given @IsInt() @Min(1) @Max(MAX_COUPON_PERCENT) yearCouponPercent?: number | null;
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

/** Ch.142: the advert of a campaign; the coupon is valid while the campaign runs (code and text go together). */
class CampaignAdvertDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 100 }) @Transform(emptyToNull) @given @IsString() @Length(3, 100) headline?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 300 }) @Transform(emptyToNull) @given @IsString() @Length(1, 300) body?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'MILK10' }) @Transform(emptyToNull) @given @Matches(COUPON_CODE) couponCode?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 120, example: '10 % off the first order' })
  @Transform(emptyToNull) @given @IsString() @Length(3, 120) couponText?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: MAX_COUPON_PERCENT, description: 'Percent off, for the price with the code (ch.164).' })
  @given @IsInt() @Min(1) @Max(MAX_COUPON_PERCENT) couponPercent?: number | null;
  @ApiPropertyOptional({ nullable: true, example: 'MILKYEAR20', description: 'Deeper coupon, 12-month Premium only (ch.164).' })
  @Transform(emptyToNull) @given @Matches(COUPON_CODE) yearCouponCode?: string | null;
  @ApiPropertyOptional({ nullable: true, maxLength: 120 }) @Transform(emptyToNull) @given @IsString() @Length(3, 120) yearCouponText?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: MAX_COUPON_PERCENT })
  @given @IsInt() @Min(1) @Max(MAX_COUPON_PERCENT) yearCouponPercent?: number | null;
}

export class UpdateCampaignDto extends CampaignAdvertDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 80 }) @IsOptional() @Transform(trim) @IsString() @Length(2, 80) name?: string;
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
