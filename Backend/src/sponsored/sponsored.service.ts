import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { MealPlansService } from '../meal-plans/meal-plans.service';
import { type EstimatedMicronutrient, ESTIMATED_MICRONUTRIENTS } from '../ml/ml.types';
import { healthConditions, type HealthCondition } from '../nutrition/health-conditions';
import {
  MICRONUTRIENT_INTAKES, MICRONUTRIENT_UPPER_LIMITS, micronutrientAgeGroup,
} from '../nutrition/micronutrients';
import { parsePlanPreferences } from '../profiles/preference-filters';
import { SharedRateLimiter } from '../common/rate-limit';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import {
  SponsoredEventDto, SponsoredItemDto, SponsoredOffersDto, SponsoredPlanDto, SponsoredSettingsDto,
} from './dto/sponsored.dto';
import {
  type Audience, type Match, type MatchContext, MAX_SHOWN_IN_PLAN, matchProducts, type ProductRow,
  SPONSORED_OPT_IN_EVENT, SPONSORED_OPT_OUT_EVENT,
} from './sponsored';

const UNITS: Record<EstimatedMicronutrient, 'mg' | 'µg'> = {
  vitaminA: 'µg', vitaminC: 'mg', vitaminD: 'µg', vitaminE: 'mg', vitaminB6: 'mg', folate: 'µg',
  vitaminB12: 'µg', calcium: 'mg', iron: 'mg', magnesium: 'mg', zinc: 'mg', potassium: 'mg',
};

const DAY_MS = 24 * 60 * 60_000;

interface Offer extends ProductRow {
  campaignId: string;
  sponsorName: string;
  description: string | null;
  sample: boolean;
  sponsorUrl: string | null;
  sponsorDescription: string | null;
  sponsorLogoId: string | null;
  imageId: string | null;
  productUrl: string | null;
  priceVnd: number | null;
  headline: string | null;
  body: string | null;
  couponCode: string | null;
  couponText: string | null;
  endsOn: string;
}

interface Person {
  dietary: string[];
  excludedIngredients: string[];
  conditions: HealthCondition[];
  needs: Partial<Record<EstimatedMicronutrient, number>>;
  upperLimits: Partial<Record<EstimatedMicronutrient, number>>;
}

/** Chapter 138 (U10): sponsored suggestions for accounts. Rules: sponsored.ts. */
@Injectable()
export class SponsoredService {
  private readonly logger = new Logger(SponsoredService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
    private readonly mealPlans: MealPlansService,
    @Optional() private readonly config?: ConfigService,
    /** Ch.158: remembers (hashed, for one day) that an account's view or click was counted. */
    @Optional() private readonly once?: SharedRateLimiter,
  ) {}

  private get timeZone(): string {
    return this.config?.get<string>('APP_TIME_ZONE') ?? DEFAULT_TIME_ZONE;
  }

  async settings(userId: string, now = new Date()): Promise<SponsoredSettingsDto> {
    const [row, premium] = await Promise.all([
      withDatabase(() => this.prisma.sponsoredOptOut.findUnique({ where: { userId } })),
      this.subscriptions.isPremium(userId, now),
    ]);
    // Ch.157: on by default; a row means the account turned the suggestions off.
    return { enabled: row === null, disabledAt: row?.disabledAt.toISOString() ?? null, tier: premium ? 'premium' : 'free' };
  }

  async updateSettings(userId: string, enabled: boolean, now = new Date()): Promise<SponsoredSettingsDto> {
    await withDatabase(() => this.prisma.$transaction(async (tx) => {
      const row = await tx.sponsoredOptOut.findUnique({ where: { userId } });
      if (enabled === (row === null)) return;
      if (enabled) await tx.sponsoredOptOut.delete({ where: { userId } });
      else await tx.sponsoredOptOut.create({ data: { userId, disabledAt: now } });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: userId, targetUserId: userId, occurredAt: now,
          eventType: enabled ? SPONSORED_OPT_IN_EVENT : SPONSORED_OPT_OUT_EVENT, outcome: 'success', metadata: {},
        },
      });
    }));
    return this.settings(userId, now);
  }

  /** The block under a meal plan: Free accounts, unless they turned it off (Ch.157: on by default). */
  async forPlan(userId: string, planId: string, now = new Date()): Promise<SponsoredPlanDto> {
    const plan = await withDatabase(() => this.prisma.mealPlan.findFirst({
      where: { id: planId, userId }, select: { preferenceFilters: true },
    }));
    if (!plan) throw new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
    const settings = await this.settings(userId, now);
    if (settings.tier === 'premium') return { status: 'premium', items: [] };
    if (!settings.enabled) return { status: 'off', items: [] };
    const person = await this.person(userId);
    if (!person) return { status: 'none', items: [] };
    const filters = parsePlanPreferences(plan.preferenceFilters);
    let days: MatchContext['days'];
    try {
      const photos = await this.mealPlans.photos({ kind: 'user', userId, role: 'user' }, planId);
      days = photos.micronutrients.map((day) => day.estimatedFromDishesWithEstimate as Partial<Record<EstimatedMicronutrient, number>>);
    } catch (error) {
      // Without the plan's estimates no upper limit can be checked: nothing is shown.
      this.logger.warn(`sponsored: plan estimates unavailable (${(error as Error).message})`);
      return { status: 'unavailable', items: [] };
    }
    const offers = await this.offers(now);
    const result = matchProducts(offers, {
      dietary: union(filters?.dietary, person.dietary),
      excludedIngredients: union(filters?.excludedIngredients, person.excludedIngredients),
      conditions: union(filters?.conditions, person.conditions) as HealthCondition[],
      days, needs: person.needs, upperLimits: person.upperLimits,
    }, MAX_SHOWN_IN_PLAN);
    const items = result.shown.map((match) => itemDto(match, offers));
    return { status: items.length > 0 ? 'shown' : 'none', items };
  }

  /** The Offers page: Premium accounts, no meal plan, filtered by the current profile. */
  async offersPage(userId: string, now = new Date()): Promise<SponsoredOffersDto> {
    if (!(await this.subscriptions.isPremium(userId, now))) return { status: 'free', items: [], leftOut: 0 };
    const person = await this.person(userId);
    if (!person) return { status: 'no_health_profile', items: [], leftOut: 0 };
    const offers = await this.offers(now);
    const result = matchProducts(offers, { ...person, days: null });
    return { status: 'shown', items: result.shown.map((match) => itemDto(match, offers)), leftOut: result.excluded.length };
  }

  /**
   * Counts a view or a click; nothing about the person is stored in the counts.
   * Ch.158: the commission is clicks x the campaign rate, so a count must mean one person who was shown the product:
   *   - the product has to be one the account's current profile is shown (same matching as the Offers page; a plan
   *     block only shows products that also pass it), otherwise the event is not counted;
   *   - each account counts at most one view and one click per product, placement and day (APP_TIME_ZONE). Only a
   *     hash of account, product and day is kept, in the rate-limit table, and it expires after a day.
   * An event that is not counted still answers 204: the page has nothing to do about it.
   */
  async record(userId: string, input: SponsoredEventDto, now = new Date()): Promise<boolean> {
    const premium = await this.subscriptions.isPremium(userId, now);
    const audience: Audience = premium ? 'premium' : 'free';
    if ((input.placement === 'plan') !== (audience === 'free')) {
      throw new ForbiddenException({ code: 'sponsored_placement_not_allowed', message: 'This placement is not shown on your plan.' });
    }
    if (input.placement === 'plan') {
      const optOut = await withDatabase(() => this.prisma.sponsoredOptOut.findUnique({ where: { userId } }));
      if (optOut) throw new ForbiddenException({ code: 'sponsored_not_enabled', message: 'Sponsored suggestions are turned off.' });
    }
    const offers = await this.offers(now);
    const offer = offers.find((row) => row.id === input.productId && row.campaignId === input.campaignId);
    if (!offer) {
      throw new ConflictException({ code: 'sponsored_offer_not_running', message: 'This product is not in a running campaign.' });
    }
    const person = await this.person(userId);
    if (!person || !matchProducts([offer], { ...person, days: null }).shown.some((match) => match.product.id === offer.id)) {
      return false;
    }
    const day = todayInTimeZone(this.timeZone, now);
    if (this.once) {
      const first = await this.once.hit(
        'sponsored.counted', `${userId}:${input.productId}:${input.placement}:${input.kind}:${day}`, 1, DAY_MS,
      );
      if (!first.allowed) return false;
    }
    const views = input.kind === 'view' ? 1 : 0;
    const clicks = input.kind === 'click' ? 1 : 0;
    await withDatabase(() => this.prisma.$executeRaw`
      INSERT INTO "app"."sponsor_daily_stats" ("campaign_id", "product_id", "day", "audience", "placement", "views", "clicks")
      VALUES (${input.campaignId}::uuid, ${input.productId}::uuid, ${day}::date, ${audience}, ${input.placement}, ${views}, ${clicks})
      ON CONFLICT ("campaign_id", "product_id", "day", "audience", "placement") DO UPDATE SET
        "views" = "app"."sponsor_daily_stats"."views" + EXCLUDED."views",
        "clicks" = "app"."sponsor_daily_stats"."clicks" + EXCLUDED."clicks"`);
    return true;
  }

  /** Ch.142: one stored picture (bytes and type). */
  async image(id: string): Promise<{ contentType: string; bytes: Uint8Array }> {
    const row = await withDatabase(() => this.prisma.sponsorImage.findUnique({ where: { id }, select: { contentType: true, bytes: true } }));
    if (!row) throw new NotFoundException({ code: 'sponsor_image_not_found', message: 'Picture not found.' });
    return { contentType: row.contentType, bytes: row.bytes };
  }

  /** Active products in running campaigns of active sponsors; a product in two campaigns counts for the older one. */
  async offers(now = new Date()): Promise<Offer[]> {
    const today = new Date(`${todayInTimeZone(this.timeZone, now)}T00:00:00.000Z`);
    const campaigns = await withDatabase(() => this.prisma.sponsorCampaign.findMany({
      where: { disabledAt: null, startsOn: { lte: today }, endsOn: { gte: today }, sponsor: { active: true } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { sponsor: { select: { name: true, websiteUrl: true, description: true, logoImageId: true } } },
    }));
    const ids = [...new Set(campaigns.flatMap((campaign) => campaign.productIds))];
    if (ids.length === 0) return [];
    const products = await withDatabase(() => this.prisma.sponsoredProduct.findMany({
      where: { id: { in: ids }, active: true, sponsor: { active: true } },
    }));
    const byId = new Map(products.map((product) => [product.id, product]));
    const out: Offer[] = [];
    const seen = new Set<string>();
    for (const campaign of campaigns) {
      for (const id of campaign.productIds) {
        const product = byId.get(id);
        if (!product || seen.has(id) || product.sponsorId !== campaign.sponsorId) continue;
        seen.add(id);
        out.push({
          id, name: product.name, kind: product.kind, sideFoodKey: product.sideFoodKey, portion: product.portion,
          amounts: product.amounts, dietary: product.dietary, words: product.words,
          campaignId: campaign.id, sponsorName: campaign.sponsor.name, description: product.description, sample: product.sample,
          // Ch.142: the advert. The product's picture, else the campaign's; the contact of the sponsor is never sent.
          sponsorUrl: campaign.sponsor.websiteUrl, sponsorDescription: campaign.sponsor.description,
          sponsorLogoId: campaign.sponsor.logoImageId, imageId: product.imageId ?? campaign.imageId ?? null,
          productUrl: product.productUrl, priceVnd: product.priceVnd, headline: campaign.headline, body: campaign.body,
          couponCode: campaign.couponCode, couponText: campaign.couponText, endsOn: campaign.endsOn.toISOString().slice(0, 10),
        });
      }
    }
    return out;
  }

  /** Current restrictions, needs and upper limits; null without a health profile. */
  private async person(userId: string): Promise<Person | null> {
    const [profile, health] = await withDatabase(() => Promise.all([
      this.prisma.userProfile.findUnique({ where: { userId }, select: { dietaryFlags: true, excludedIngredients: true } }),
      this.prisma.healthProfile.findUnique({ where: { userId }, select: { gender: true, age: true, conditions: true } }),
    ]));
    if (!health || (health.gender !== 'male' && health.gender !== 'female')) return null;
    const group = micronutrientAgeGroup(health.age);
    const intake = MICRONUTRIENT_INTAKES[group][health.gender];
    const limits = MICRONUTRIENT_UPPER_LIMITS[group];
    const needs: Person['needs'] = {};
    const upperLimits: Person['upperLimits'] = {};
    for (const nutrient of ESTIMATED_MICRONUTRIENTS) {
      needs[nutrient] = intake[nutrient];
      const limit = limits[nutrient];
      if (typeof limit === 'number') upperLimits[nutrient] = limit;
    }
    return {
      dietary: profile?.dietaryFlags ?? [], excludedIngredients: profile?.excludedIngredients ?? [],
      conditions: healthConditions(health.conditions), needs, upperLimits,
    };
  }
}

const union = (a: readonly string[] = [], b: readonly string[] = []) => [...new Set([...a, ...b])];

function itemDto(match: Match, offers: readonly Offer[]): SponsoredItemDto {
  const offer = offers.find((row) => row.id === match.product.id)!;
  return {
    productId: offer.id, campaignId: offer.campaignId, sponsorName: offer.sponsorName, name: offer.name,
    kind: match.product.productKind, portion: match.product.portion,
    calories: Math.round(match.product.nutrition.calories), description: offer.description, sample: offer.sample,
    sponsorUrl: offer.sponsorUrl, sponsorDescription: offer.sponsorDescription, sponsorLogoId: offer.sponsorLogoId,
    imageId: offer.imageId, productUrl: offer.productUrl, priceVnd: offer.priceVnd, headline: offer.headline, body: offer.body,
    couponCode: offer.couponCode, couponText: offer.couponText, endsOn: offer.endsOn,
    reasons: match.reasons.map((reason) => ({ ...reason, unit: UNITS[reason.nutrient] })),
  };
}
