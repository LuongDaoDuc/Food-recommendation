import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, SponsorCampaign } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { SIDE_FOODS } from '../meal-plans/side-foods.data';
import { sideFoodByKey } from '../meal-plans/side-foods';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdminCampaignDto, AdminCampaignListDto, AdminSponsorDto, AdminSponsoredProductDto, AdminSponsoredProductListDto,
  AdminSponsorListDto, CampaignStatsDto, CreateCampaignDto, CreateSponsorDto, CreateSponsoredProductDto, SponsorStatsDto,
  UpdateCampaignDto, UpdateSponsorDto, UpdateSponsoredProductDto,
} from './dto/sponsored.dto';
import {
  type CampaignCoupons, imageTypeOf, MAX_IMAGE_BYTES, SPONSOR_CAMPAIGN_CREATED_EVENT, SPONSOR_CAMPAIGN_DISABLED_EVENT, SPONSOR_CAMPAIGN_IMAGE_EVENT,
  SPONSOR_CAMPAIGN_UPDATED_EVENT, SPONSOR_CREATED_EVENT, SPONSOR_LOGO_EVENT, SPONSOR_UPDATED_EVENT, SPONSORED_PRODUCT_CREATED_EVENT, SPONSORED_PRODUCT_IMAGE_EVENT,
  SPONSORED_PRODUCT_UPDATED_EVENT, SUPPLEMENT_NUTRIENTS, supplementAmounts,
} from './sponsored';

/** An uploaded file as multer hands it over (memory storage). */
export interface UploadedImage { buffer: Buffer; size: number; mimetype: string }

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const DAY_MS = 24 * 60 * 60_000;
/** A dose above this is refused as a typing mistake (a team choice; the upper limits do the real check). */
const MAX_AMOUNT = 5000;

/** Chapter 138 (A7): sponsors, products, campaigns and their views and clicks. */
@Injectable()
export class AdminSponsoredService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly config?: ConfigService) {}

  private get timeZone(): string {
    return this.config?.get<string>('APP_TIME_ZONE') ?? DEFAULT_TIME_ZONE;
  }

  // -------------------------------------------------------------- sponsors
  async sponsors(): Promise<AdminSponsorListDto> {
    const rows = await withDatabase(() => this.prisma.sponsor.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { _count: { select: { products: true } } },
    }));
    return {
      items: rows.map((row): AdminSponsorDto => ({
        id: row.id, name: row.name, websiteUrl: row.websiteUrl, description: row.description, logoImageId: row.logoImageId,
        contactName: row.contactName, contactEmail: row.contactEmail, contactPhone: row.contactPhone, notes: row.notes,
        sample: row.sample, active: row.active, products: row._count.products,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async createSponsor(actorId: string, input: CreateSponsorDto, now = new Date()): Promise<AdminSponsorListDto> {
    const id = randomUUID();
    await this.serializable(async (tx) => {
      // Added by an administrator: not sample data of the project.
      const fields = picked(input, SPONSOR_FIELDS);
      await tx.sponsor.create({ data: { id, name: input.name, ...fields, sample: false, createdBy: actorId, createdAt: now, updatedAt: now } });
      // The contact is personal data of someone at the sponsor: the audit names the fields, not their values.
      await audit(tx, actorId, now, SPONSOR_CREATED_EVENT, {
        reason: input.reason, sponsorId: id, name: input.name, fields: Object.keys(fields),
      });
    });
    return { ...(await this.sponsors()), createdId: id };
  }

  /** On/off and/or the website (ch.142); a field left out keeps its value. */
  async updateSponsor(actorId: string, id: string, input: UpdateSponsorDto, now = new Date()): Promise<AdminSponsorListDto> {
    await this.serializable(async (tx) => {
      const row = await tx.sponsor.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsor_not_found', message: 'Sponsor not found.' });
      const data = changed(row, input, ['active', 'name', ...SPONSOR_FIELDS]);
      if (Object.keys(data).length === 0) throw noChange();
      await tx.sponsor.update({ where: { id }, data: { ...data, updatedAt: now } });
      await audit(tx, actorId, now, SPONSOR_UPDATED_EVENT, {
        reason: input.reason, sponsorId: id, fields: Object.keys(data), ...('active' in data ? { active: data.active as boolean } : {}),
      });
    });
    return this.sponsors();
  }

  // -------------------------------------------------------------- products
  async products(): Promise<AdminSponsoredProductListDto> {
    const rows = await withDatabase(() => this.prisma.sponsoredProduct.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { sponsor: { select: { name: true } } },
    }));
    return {
      items: rows.map((row): AdminSponsoredProductDto => {
        const side = row.sideFoodKey ? sideFoodByKey(row.sideFoodKey) : undefined;
        const amounts = row.kind === 'food'
          ? Object.fromEntries(Object.entries(side?.micronutrients ?? {}).filter(([, v]) => typeof v === 'number' && v > 0)) as Record<string, number>
          : supplementAmounts(row.amounts) as Record<string, number>;
        return {
          id: row.id, sponsorId: row.sponsorId, sponsorName: row.sponsor.name, name: row.name,
          kind: row.kind as 'food' | 'supplement', sideFoodKey: row.sideFoodKey,
          portion: row.kind === 'food' ? side?.portion ?? '' : row.portion ?? '',
          amounts, dietary: row.kind === 'food' && side ? Object.entries(side.dietary).filter(([, v]) => v).map(([k]) => k) : row.dietary,
          description: row.description, sample: row.sample, active: row.active, imageId: row.imageId,
        productUrl: row.productUrl, priceVnd: row.priceVnd,
        };
      }),
      sideFoods: SIDE_FOODS.map((food) => ({ key: food.key, name: food.name, portion: food.portion })),
      supplementNutrients: [...SUPPLEMENT_NUTRIENTS],
    };
  }

  async createProduct(actorId: string, input: CreateSponsoredProductDto, now = new Date()): Promise<AdminSponsoredProductListDto> {
    const data = productData(input);
    const id = randomUUID();
    await this.serializable(async (tx) => {
      const sponsor = await tx.sponsor.findUnique({ where: { id: input.sponsorId } });
      if (!sponsor) throw new NotFoundException({ code: 'sponsor_not_found', message: 'Sponsor not found.' });
      await tx.sponsoredProduct.create({
        data: { id, sponsorId: input.sponsorId, ...data, sample: false, createdBy: actorId, createdAt: now, updatedAt: now },
      });
      await audit(tx, actorId, now, SPONSORED_PRODUCT_CREATED_EVENT, {
        reason: input.reason, productId: id, sponsorId: input.sponsorId, name: data.name, kind: data.kind,
      });
    });
    return { ...(await this.products()), createdId: id };
  }

  /** On/off and what people see (ch.142); the kind and amounts never change. */
  async updateProduct(actorId: string, id: string, input: UpdateSponsoredProductDto, now = new Date()): Promise<AdminSponsoredProductListDto> {
    await this.serializable(async (tx) => {
      const row = await tx.sponsoredProduct.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsored_product_not_found', message: 'Product not found.' });
      const data = changed(row, input, ['active', 'name', 'description', 'productUrl', 'priceVnd']);
      if (Object.keys(data).length === 0) throw noChange();
      await tx.sponsoredProduct.update({ where: { id }, data: { ...data, updatedAt: now } });
      await audit(tx, actorId, now, SPONSORED_PRODUCT_UPDATED_EVENT, { reason: input.reason, productId: id, ...(data as Prisma.InputJsonObject) });
    });
    return this.products();
  }

  // -------------------------------------------------------------- campaigns
  async campaigns(now = new Date()): Promise<AdminCampaignListDto> {
    const rows = await withDatabase(() => this.prisma.sponsorCampaign.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], include: { sponsor: { select: { name: true } } },
    }));
    const today = todayInTimeZone(this.timeZone, now);
    return { items: rows.map((row) => campaignDto(row, row.sponsor.name, today)) };
  }

  async createCampaign(actorId: string, input: CreateCampaignDto, now = new Date()): Promise<AdminCampaignListDto> {
    if (!validDate(input.startsOn) || !validDate(input.endsOn) || input.endsOn < input.startsOn) {
      throw new BadRequestException({ code: 'sponsor_campaign_dates_invalid', message: 'The campaign must end on or after its first day.' });
    }
    const id = randomUUID();
    await this.serializable(async (tx) => {
      const sponsor = await tx.sponsor.findUnique({ where: { id: input.sponsorId } });
      if (!sponsor) throw new NotFoundException({ code: 'sponsor_not_found', message: 'Sponsor not found.' });
      const products = await tx.sponsoredProduct.findMany({ where: { id: { in: input.productIds } }, select: { id: true, sponsorId: true } });
      if (products.length !== input.productIds.length || products.some((p) => p.sponsorId !== input.sponsorId)) {
        throw new BadRequestException({
          code: 'sponsor_campaign_products_invalid', message: 'Every product must exist and belong to the sponsor.',
        });
      }
      const advert = picked(input, CAMPAIGN_FIELDS);
      checkCoupon(advert.couponCode ?? null, advert.couponText ?? null);
      checkCouponPercents(advert);
      await tx.sponsorCampaign.create({
        data: {
          ...advert, id, sponsorId: input.sponsorId, name: input.name, startsOn: new Date(`${input.startsOn}T00:00:00.000Z`),
          endsOn: new Date(`${input.endsOn}T00:00:00.000Z`), clickRateVnd: input.clickRateVnd, productIds: input.productIds,
          createdBy: actorId, createdAt: now,
        },
      });
      await audit(tx, actorId, now, SPONSOR_CAMPAIGN_CREATED_EVENT, {
        reason: input.reason, campaignId: id, sponsorId: input.sponsorId, name: input.name, startsOn: input.startsOn,
        endsOn: input.endsOn, clickRateVnd: input.clickRateVnd, products: input.productIds.length,
      });
    });
    return { ...(await this.campaigns(now)), createdId: id };
  }

  /** Name, headline, text and coupon (ch.142); dates, products and rate stay as created. */
  async updateCampaign(actorId: string, id: string, input: UpdateCampaignDto, now = new Date()): Promise<AdminCampaignListDto> {
    await this.serializable(async (tx) => {
      const row = await tx.sponsorCampaign.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsor_campaign_not_found', message: 'Campaign not found.' });
      const data = changed(row, input, ['name', ...CAMPAIGN_FIELDS]);
      if (Object.keys(data).length === 0) throw noChange();
      const next = { ...row, ...data };
      checkCoupon(next.couponCode, next.couponText);
      checkCouponPercents(next);
      await tx.sponsorCampaign.update({ where: { id }, data });
      await audit(tx, actorId, now, SPONSOR_CAMPAIGN_UPDATED_EVENT, { reason: input.reason, campaignId: id, ...(data as Prisma.InputJsonObject) });
    });
    return this.campaigns(now);
  }

  async disableCampaign(actorId: string, id: string, reason: string, now = new Date()): Promise<AdminCampaignListDto> {
    await this.serializable(async (tx) => {
      const row = await tx.sponsorCampaign.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsor_campaign_not_found', message: 'Campaign not found.' });
      if (row.disabledAt) throw new ConflictException({ code: 'sponsor_campaign_already_disabled', message: 'This campaign is already stopped.' });
      await tx.sponsorCampaign.update({ where: { id }, data: { disabledAt: now } });
      await audit(tx, actorId, now, SPONSOR_CAMPAIGN_DISABLED_EVENT, { reason, campaignId: id });
    });
    return this.campaigns(now);
  }

  // -------------------------------------------------------------- pictures (ch.142)
  async setSponsorLogo(actorId: string, id: string, file: UploadedImage | undefined, reason: string, now = new Date()) {
    const image = checkedImage(file);
    await this.serializable(async (tx) => {
      const row = await tx.sponsor.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsor_not_found', message: 'Sponsor not found.' });
      const imageId = await storeImage(tx, actorId, now, image);
      await tx.sponsor.update({ where: { id }, data: { logoImageId: imageId, updatedAt: now } });
      await audit(tx, actorId, now, SPONSOR_LOGO_EVENT, {
        reason, sponsorId: id, imageId, previousImageId: row.logoImageId, contentType: image.contentType, bytes: image.bytes.length,
      });
    });
    return this.sponsors();
  }

  async setProductImage(actorId: string, id: string, file: UploadedImage | undefined, reason: string, now = new Date()) {
    const image = checkedImage(file);
    await this.serializable(async (tx) => {
      const row = await tx.sponsoredProduct.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsored_product_not_found', message: 'Product not found.' });
      const imageId = await storeImage(tx, actorId, now, image);
      await tx.sponsoredProduct.update({ where: { id }, data: { imageId, updatedAt: now } });
      await audit(tx, actorId, now, SPONSORED_PRODUCT_IMAGE_EVENT, {
        reason, productId: id, imageId, previousImageId: row.imageId, contentType: image.contentType, bytes: image.bytes.length,
      });
    });
    return this.products();
  }

  async setCampaignImage(actorId: string, id: string, file: UploadedImage | undefined, reason: string, now = new Date()) {
    const image = checkedImage(file);
    await this.serializable(async (tx) => {
      const row = await tx.sponsorCampaign.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'sponsor_campaign_not_found', message: 'Campaign not found.' });
      const imageId = await storeImage(tx, actorId, now, image);
      await tx.sponsorCampaign.update({ where: { id }, data: { imageId } });
      await audit(tx, actorId, now, SPONSOR_CAMPAIGN_IMAGE_EVENT, {
        reason, campaignId: id, imageId, previousImageId: row.imageId, contentType: image.contentType, bytes: image.bytes.length,
      });
    });
    return this.campaigns(now);
  }

  // -------------------------------------------------------------- statistics
  async stats(days: number, now = new Date()): Promise<SponsorStatsDto> {
    const to = todayInTimeZone(this.timeZone, now);
    const from = new Date(new Date(`${to}T00:00:00.000Z`).getTime() - (days - 1) * DAY_MS).toISOString().slice(0, 10);
    const [rows, campaigns, products] = await withDatabase(() => Promise.all([
      this.prisma.sponsorDailyStat.findMany({
        where: { day: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
      }),
      this.prisma.sponsorCampaign.findMany({ include: { sponsor: { select: { name: true } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.sponsoredProduct.findMany({ select: { id: true, name: true } }),
    ]));
    const names = new Map(products.map((p) => [p.id, p.name]));
    const out: CampaignStatsDto[] = [];
    for (const campaign of campaigns) {
      const mine = rows.filter((row) => row.campaignId === campaign.id);
      if (mine.length === 0 && campaign.disabledAt) continue;
      const sum = (list: typeof mine) => ({
        views: list.reduce((n, r) => n + r.views, 0), clicks: list.reduce((n, r) => n + r.clicks, 0),
      });
      const total = sum(mine);
      const productIds = [...new Set([...campaign.productIds, ...mine.map((r) => r.productId)])];
      out.push({
        campaignId: campaign.id, campaignName: campaign.name, sponsorName: campaign.sponsor.name, clickRateVnd: campaign.clickRateVnd,
        ...total, estimatedCommissionVnd: total.clicks * campaign.clickRateVnd,
        free: sum(mine.filter((r) => r.audience === 'free')), premium: sum(mine.filter((r) => r.audience === 'premium')),
        products: productIds.map((productId) => ({
          productId, name: names.get(productId) ?? productId, ...sum(mine.filter((r) => r.productId === productId)),
        })),
      });
    }
    return {
      days, from, to, timeZone: this.timeZone,
      views: out.reduce((n, c) => n + c.views, 0), clicks: out.reduce((n, c) => n + c.clicks, 0),
      estimatedCommissionVnd: out.reduce((n, c) => n + c.estimatedCommissionVnd, 0), campaigns: out,
    };
  }

  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }
}

/** The stored columns of a new product, checked. */
export function productData(input: CreateSponsoredProductDto) {
  if (input.kind === 'food') {
    if (!input.sideFoodKey || !sideFoodByKey(input.sideFoodKey)) {
      throw new BadRequestException({ code: 'sponsored_product_food_unknown', message: 'Choose one of the USDA side foods.' });
    }
    return {
      name: input.name, kind: 'food', sideFoodKey: input.sideFoodKey, portion: null, amounts: Prisma.DbNull,
      dietary: [], words: [], description: input.description || null, productUrl: input.productUrl ?? null, priceVnd: input.priceVnd ?? null,
    };
  }
  const raw = input.amounts ?? {};
  const unknown = Object.keys(raw).filter((key) => !(SUPPLEMENT_NUTRIENTS as readonly string[]).includes(key));
  const amounts = supplementAmounts(raw);
  const values = Object.values(amounts);
  if (!input.portion || unknown.length > 0 || values.length === 0 || values.some((v) => v > MAX_AMOUNT)
    || Object.values(raw).some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
    throw new BadRequestException({
      code: 'sponsored_product_amounts_invalid',
      message: 'A supplement needs a dose and at least one amount of a listed nutrient (vitamin K is not accepted).',
      details: { unknown },
    });
  }
  return {
    name: input.name, kind: 'supplement', sideFoodKey: null, portion: input.portion, amounts,
    dietary: input.dietary ?? [], words: (input.words ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean),
    description: input.description || null, productUrl: input.productUrl ?? null, priceVnd: input.priceVnd ?? null,
  };
}

function campaignDto(row: SponsorCampaign, sponsorName: string, today: string): AdminCampaignDto {
  const startsOn = row.startsOn.toISOString().slice(0, 10);
  const endsOn = row.endsOn.toISOString().slice(0, 10);
  const state = row.disabledAt ? 'disabled' : today < startsOn ? 'scheduled' : today > endsOn ? 'ended' : 'running';
  return {
    id: row.id, sponsorId: row.sponsorId, sponsorName, name: row.name, startsOn, endsOn, clickRateVnd: row.clickRateVnd,
    productIds: row.productIds, disabledAt: row.disabledAt?.toISOString() ?? null, state, imageId: row.imageId,
    headline: row.headline, body: row.body, couponCode: row.couponCode, couponText: row.couponText,
    couponPercent: row.couponPercent, yearCouponCode: row.yearCouponCode, yearCouponText: row.yearCouponText,
    yearCouponPercent: row.yearCouponPercent,
  };
}

function validDate(day: string): boolean {
  const date = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

async function audit(tx: Prisma.TransactionClient, actorId: string, now: Date, eventType: string, metadata: Prisma.InputJsonObject) {
  await tx.auditEvent.create({
    data: { id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now, eventType, outcome: 'success', metadata },
  });
}

const SPONSOR_FIELDS = ['websiteUrl', 'description', 'contactName', 'contactEmail', 'contactPhone', 'notes'] as const;
const CAMPAIGN_FIELDS = [
  'headline', 'body', 'couponCode', 'couponText', 'couponPercent', 'yearCouponCode', 'yearCouponText', 'yearCouponPercent',
] as const;

/** The given fields (null clears; undefined is left out). */
function picked<T extends object, K extends keyof T & string>(input: T, keys: readonly K[]): { [P in K]?: Exclude<T[P], undefined> } {
  const out: { [P in K]?: Exclude<T[P], undefined> } = {};
  for (const key of keys) if (input[key] !== undefined) out[key] = (input[key] ?? null) as Exclude<T[K], undefined>;
  return out;
}

/** The given fields whose value differs from the row. */
function changed<R extends object, T extends object>(row: R, input: T, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if ((value ?? null) !== ((row as Record<string, unknown>)[key] ?? null)) out[key] = value ?? null;
  }
  return out;
}

/** A coupon is a code with the text of the offer; one without the other is refused. */
export function checkCoupon(code: string | null, text: string | null): void {
  if ((code === null) !== (text === null)) {
    throw new BadRequestException({
      code: 'sponsor_coupon_incomplete', message: 'A coupon needs both its code and the text of the offer.',
    });
  }
}

/**
 * Ch.164, the same rules as the database checks: a percentage needs its coupon; the 12-month coupon has code, text and
 * percentage; next to an ordinary coupon it has another code and a higher percentage (so the ordinary one is stated).
 */
export function checkCouponPercents(c: Partial<CampaignCoupons>): void {
  const code = c.couponCode ?? null;
  const percent = c.couponPercent ?? null;
  const year = [c.yearCouponCode ?? null, c.yearCouponText ?? null, c.yearCouponPercent ?? null];
  const given = year.filter((value) => value !== null).length;
  if ((percent !== null && code === null) || (given !== 0 && given !== 3)) {
    throw new BadRequestException({
      code: 'sponsor_coupon_incomplete',
      message: 'A percentage needs its coupon, and the 12-month coupon needs its code, text and percentage.',
    });
  }
  if (given === 3 && code !== null
    && (percent === null || c.yearCouponPercent! <= percent || c.yearCouponCode!.toUpperCase() === code.toUpperCase())) {
    throw new BadRequestException({
      code: 'sponsor_year_coupon_not_deeper',
      message: 'The 12-month coupon needs a higher percentage than the ordinary coupon and a code of its own.',
    });
  }
}

/** JPEG, PNG or WebP by its first bytes, at most MAX_IMAGE_BYTES. */
export function checkedImage(file: UploadedImage | undefined): { contentType: string; bytes: Buffer } {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new BadRequestException({ code: 'sponsor_image_missing', message: 'Choose a picture file.' });
  }
  if (file.buffer.length > MAX_IMAGE_BYTES) {
    throw new BadRequestException({
      code: 'sponsor_image_too_large', message: 'The picture is larger than 512 KB.', details: { maxBytes: MAX_IMAGE_BYTES },
    });
  }
  const contentType = imageTypeOf(file.buffer);
  if (!contentType) {
    throw new BadRequestException({ code: 'sponsor_image_type_invalid', message: 'The picture must be a JPEG, PNG or WebP file.' });
  }
  return { contentType, bytes: file.buffer };
}

async function storeImage(tx: Prisma.TransactionClient, actorId: string, now: Date, image: { contentType: string; bytes: Buffer }) {
  const id = randomUUID();
  await tx.sponsorImage.create({
    data: {
      id, contentType: image.contentType, bytes: new Uint8Array(image.bytes), createdBy: actorId, createdAt: now,
      sha256: createHash('sha256').update(image.bytes).digest('hex'),
    },
  });
  return id;
}

function noChange() {
  return new BadRequestException({ code: 'sponsored_no_change', message: 'It already has this state.' });
}
