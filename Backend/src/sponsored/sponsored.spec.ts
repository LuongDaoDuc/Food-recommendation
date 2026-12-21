import { ConfigService } from '@nestjs/config';
import { MICRONUTRIENT_INTAKES, MICRONUTRIENT_UPPER_LIMITS } from '../nutrition/micronutrients';
import { ESTIMATED_MICRONUTRIENTS, type EstimatedMicronutrient } from '../ml/ml.types';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AdminSponsoredService, checkCoupon, checkCouponPercents, checkedImage, productData } from './admin-sponsored.service';
import { CreateSponsorDto } from './dto/sponsored.dto';
import { couponFor, imageTypeOf, type MatchContext, matchProducts, MAX_IMAGE_BYTES, type ProductRow, resolveProduct } from './sponsored';
import { SponsoredService } from './sponsored.service';

/** The sample products of migration 20261222090000_sponsorship. */
const food = (id: string, name: string, sideFoodKey: string): ProductRow => ({
  id, name, kind: 'food', sideFoodKey, portion: null, amounts: null, dietary: [], words: [],
});
const supplement = (id: string, name: string, amounts: Record<string, number>, dietary: string[], words: string[]): ProductRow => ({
  id, name, kind: 'supplement', sideFoodKey: null, portion: '1 tablet', amounts, dietary, words,
});
const ALL_FLAGS = ['vegetarian', 'vegan', 'gluten_free', 'dairy_free', 'nut_free'];
const ROWS: ProductRow[] = [
  food('p1', 'Calcium-added skim milk', 'skim_milk_calcium_added'),
  food('p2', 'Yogurt with vitamin D', 'yogurt_d'),
  food('p3', 'Orange juice with vitamin D', 'orange_juice_d'),
  food('p4', 'Fortified soy milk', 'soy_milk_enhanced'),
  food('p5', 'Tofu made with nigari', 'tofu_nigari'),
  food('p6', 'Canned pink salmon with bones', 'canned_pink_salmon_with_bones'),
  food('p7', 'UV-exposed mushrooms', 'uv_mushrooms'),
  supplement('p8', 'Calcium and vitamin D tablet', { calcium: 500, vitaminD: 10 },
    ['vegetarian', 'gluten_free', 'dairy_free', 'nut_free'], ['calcium carbonate', 'lanolin']),
  supplement('p9', 'Iron tablet', { iron: 18 }, ALL_FLAGS, ['ferrous fumarate']),
  supplement('p10', 'Potassium capsule', { potassium: 99 }, ALL_FLAGS, ['potassium gluconate']),
];

const needs = (): MatchContext['needs'] => {
  const row = MICRONUTRIENT_INTAKES['31-50'].female;
  return Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((n) => [n, row[n]])) as MatchContext['needs'];
};
const limits = (): MatchContext['upperLimits'] => {
  const row = MICRONUTRIENT_UPPER_LIMITS['31-50'];
  return Object.fromEntries(ESTIMATED_MICRONUTRIENTS.filter((n) => typeof row[n] === 'number').map((n) => [n, row[n]])) as MatchContext['upperLimits'];
};
/** A plan whose days are at half of every need (estimates are lower bounds). */
const halfDays = (count = 3): MatchContext['days'] =>
  Array.from({ length: count }, () => Object.fromEntries(Object.entries(needs()).map(([n, v]) => [n, v! / 2])) as Partial<Record<EstimatedMicronutrient, number>>);
const context = (over: Partial<MatchContext> = {}): MatchContext => ({
  dietary: [], excludedIngredients: [], conditions: [], days: halfDays(), needs: needs(), upperLimits: limits(), ...over,
});
const ids = (result: ReturnType<typeof matchProducts>) => result.shown.map((m) => m.product.id);
const reasonOf = (result: ReturnType<typeof matchProducts>, id: string) => result.excluded.find((e) => e.productId === id)?.reason;

describe('chapter 138: products', () => {
  it('a food takes the USDA amounts of its side food; an unknown side food is never shown', () => {
    const milk = resolveProduct(ROWS[0])!;
    expect(milk.productKind).toBe('food');
    expect(milk.micronutrients.calcium).toBeGreaterThan(0);
    expect(milk.words).toContain('dairy');
    const result = matchProducts([food('x', 'Ghost', 'no_such_food')], context());
    expect(reasonOf(result, 'x')).toBe('unknown_food');
  });

  it('a supplement keeps only the listed nutrients, as stated per dose', () => {
    const tablet = resolveProduct(supplement('s', 'S', { calcium: 500, vitaminK: 90, iron: -1 }, [], []))!;
    expect(tablet.micronutrients.calcium).toBe(500);
    expect(tablet.micronutrients.iron).toBe(0);
    expect(Object.keys(tablet.micronutrients)).not.toContain('vitaminK');
  });
});

describe('chapter 138: safety filters come first', () => {
  it('dietary flags, excluded ingredients and lactose intolerance remove products', () => {
    const vegan = matchProducts(ROWS, context({ dietary: ['vegan'] }));
    for (const id of ['p1', 'p2', 'p6', 'p8']) expect(reasonOf(vegan, id)).toBe('dietary_or_excluded');
    const soy = matchProducts(ROWS, context({ excludedIngredients: ['soy'] }));
    expect(reasonOf(soy, 'p4')).toBe('dietary_or_excluded');
    expect(reasonOf(soy, 'p5')).toBe('dietary_or_excluded');
    const lactose = matchProducts(ROWS, context({ conditions: ['lactose_intolerance'] }));
    expect(reasonOf(lactose, 'p1')).toBe('dietary_or_excluded');
    expect(reasonOf(lactose, 'p2')).toBe('dietary_or_excluded');
    const fish = matchProducts(ROWS, context({ excludedIngredients: ['fish'] }));
    expect(reasonOf(fish, 'p6')).toBe('dietary_or_excluded');
  });

  it('potassium supplements are never shown with kidney disease, high blood pressure or heart disease', () => {
    for (const condition of ['chronic_kidney_disease', 'hypertension', 'cardiovascular'] as const) {
      expect(reasonOf(matchProducts(ROWS, context({ conditions: [condition] })), 'p10')).toBe('potassium_medicines');
    }
  });

  it('iron supplements only with iron deficiency ticked', () => {
    expect(reasonOf(matchProducts(ROWS, context()), 'p9')).toBe('iron_without_deficiency');
    const anaemia = matchProducts(ROWS, context({ conditions: ['iron_deficiency'] }));
    expect(reasonOf(anaemia, 'p9')).toBeUndefined();
    expect(anaemia.shown.find((m) => m.product.id === 'p9')!.reasons[0]).toMatchObject({ nutrient: 'iron', forCondition: true });
  });

  it('the highest day of the plan plus one portion stays within the upper limit', () => {
    const ul = limits().calcium!;
    const days = [...halfDays()!];
    days[1] = { ...days[1], calcium: ul - 100 };
    const result = matchProducts(ROWS, context({ days }));
    expect(reasonOf(result, 'p8')).toBe('upper_limit');
    expect(reasonOf(result, 'p1')).toBe('upper_limit');
  });

  it('kidney disease with a potassium limit leaves out high-potassium foods (as for side foods)', () => {
    const result = matchProducts(ROWS, context({ conditions: ['chronic_kidney_disease', 'ckd_limit_potassium'] }));
    const removed = result.excluded.filter((e) => e.reason === 'condition_food').map((e) => e.productId);
    const kept = ids(matchProducts(ROWS, context()));
    for (const id of removed) expect(kept).toContain(id);
    for (const match of result.shown) expect(match.product.micronutrients.potassium ?? 0).toBeLessThanOrEqual(200);
  });
});

describe('chapter 138: order', () => {
  it('foods come before supplements; the plan block shows at most three with one supplement', () => {
    const all = matchProducts(ROWS, context({ conditions: ['iron_deficiency', 'osteoporosis'] }));
    const kinds = all.shown.map((m) => m.product.productKind);
    expect(kinds.indexOf('supplement')).toBeGreaterThan(kinds.lastIndexOf('food'));
    const block = matchProducts(ROWS, context({ conditions: ['iron_deficiency', 'osteoporosis'] }), 3);
    expect(block.shown.length).toBeLessThanOrEqual(3);
    expect(block.shown.filter((m) => m.product.productKind === 'supplement').length).toBeLessThanOrEqual(1);
  });

  it('a condition that prefers a nutrient ranks products with it higher', () => {
    const plain = matchProducts(ROWS, context());
    const bones = matchProducts(ROWS, context({ conditions: ['osteoporosis'] }));
    const score = (r: typeof plain, id: string) => r.shown.find((m) => m.product.id === id)?.score ?? 0;
    expect(score(bones, 'p1')).toBeGreaterThan(score(plain, 'p1'));
  });

  it('nothing is shown when the plan already meets the needs (no reason, no suggestion)', () => {
    const full = Array.from({ length: 2 }, () => needs() as Partial<Record<EstimatedMicronutrient, number>>);
    const result = matchProducts(ROWS.filter((r) => r.kind === 'food'), context({ days: full }));
    expect(result.shown).toHaveLength(0);
    expect(result.excluded.every((e) => e.reason === 'too_little')).toBe(true);
  });

  it('the order does not depend on the order of the rows (no money, no position)', () => {
    const a = ids(matchProducts(ROWS, context()));
    const b = ids(matchProducts([...ROWS].reverse(), context()));
    expect(b).toEqual(a);
  });

  it('Offers page (no plan): shares of the need, the portion alone against the upper limit', () => {
    const result = matchProducts(ROWS, context({ days: null }));
    expect(result.shown.length).toBeGreaterThan(0);
    for (const match of result.shown) for (const reason of match.reasons) expect(reason.planBelowNeed).toBe(false);
  });
});

// ---------------------------------------------------------------- services

const USER = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const PLAN = '33333333-3333-4333-8333-333333333333';
const CAMPAIGN = '5c000000-0000-4000-8000-000000000001';
const PRODUCT = '5b000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-20T10:00:00.000Z');
const config = { get: (_key: string, fallback?: string) => fallback } as unknown as ConfigService;

function userSetup(opts: { premium?: boolean; year?: boolean; photosFail?: boolean; health?: boolean; dietary?: string[] } = {}) {
  const prisma: Record<string, unknown> = {
    mealPlan: { findFirst: jest.fn(async () => ({ preferenceFilters: { dietary: [], excludedIngredients: [], conditions: [] } })) },
    userProfile: { findUnique: jest.fn(async () => ({ dietaryFlags: opts.dietary ?? [], excludedIngredients: [] })) },
    healthProfile: { findUnique: jest.fn(async () => (opts.health === false ? null : { gender: 'female', age: 40, conditions: [] })) },
    sponsorCampaign: {
      findMany: jest.fn(async () => [{
        id: CAMPAIGN, sponsorId: 's1', productIds: [PRODUCT], sponsor: { name: 'Sample Dairy Co.', websiteUrl: 'https://example.com/d' },
        endsOn: new Date('2027-12-31T00:00:00.000Z'), couponCode: 'MILK10', couponText: '10 % off', imageId: 'campaign-picture',
        couponPercent: 10, yearCouponCode: 'MILKYEAR30', yearCouponText: '30 % off', yearCouponPercent: 30,
      }]),
    },
    sponsoredProduct: {
      findMany: jest.fn(async () => [{
        id: PRODUCT, sponsorId: 's1', name: 'Calcium-added skim milk', kind: 'food', sideFoodKey: 'skim_milk_calcium_added',
        portion: null, amounts: null, dietary: [], words: [], description: null, sample: true, priceVnd: 25_555,
      }]),
    },
    auditEvent: { create: jest.fn() },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown): Promise<unknown> => fn(prisma)),
  };
  const subscriptions = { isPremium: jest.fn(async () => opts.premium === true), hasYearPlan: jest.fn(async () => opts.year === true) };
  const mealPlans = {
    photos: jest.fn(async () => {
      if (opts.photosFail) throw new Error('ML down');
      return { micronutrients: [{ estimatedFromDishesWithEstimate: { calcium: 300 } }] };
    }),
  };
  // Ch.158: a one-day memory of counted events, like the shared rate-limit table.
  const seen = new Set<string>();
  const once = { hit: jest.fn(async (name: string, key: string) => {
    const fresh = !seen.has(`${name}:${key}`);
    seen.add(`${name}:${key}`);
    return { allowed: fresh, retryAfterSeconds: 1 };
  }) };
  return {
    prisma: prisma as any, mealPlans, once,
    service: new SponsoredService(prisma as never, subscriptions as never, mealPlans as never, config, once as never),
  };
}

describe('chapter 138: SponsoredService', () => {
  it('ch.163: the settings only say the tier; there is no switch (no table, no update)', async () => {
    expect(await userSetup().service.settings(USER, NOW)).toEqual({ tier: 'free' });
    expect(await userSetup({ premium: true }).service.settings(USER, NOW)).toEqual({ tier: 'premium' });
    expect((userSetup().service as unknown as Record<string, unknown>).updateSettings).toBeUndefined();
  });

  it('the plan block: never for Premium, products for every Free account (ch.163)', async () => {
    const premium = userSetup({ premium: true });
    expect((await premium.service.forPlan(USER, PLAN, NOW)).status).toBe('premium');
    expect(premium.mealPlans.photos).not.toHaveBeenCalled();
    const on = await userSetup().service.forPlan(USER, PLAN, NOW);
    expect(on.status).toBe('shown');
    expect(on.items[0]).toMatchObject({ productId: PRODUCT, campaignId: CAMPAIGN, sample: true, kind: 'food' });
    expect(on.items[0].reasons[0]).toMatchObject({ nutrient: 'calcium', unit: 'mg', planBelowNeed: true });
  });

  it('shows nothing when the plan estimates cannot be read (no upper limit check possible)', async () => {
    expect(await userSetup({ photosFail: true }).service.forPlan(USER, PLAN, NOW)).toEqual({ status: 'unavailable', items: [] });
  });

  it('the Offers page is for Premium and needs a health profile', async () => {
    expect((await userSetup().service.offersPage(USER, NOW)).status).toBe('free');
    expect((await userSetup({ premium: true, health: false }).service.offersPage(USER, NOW)).status).toBe('no_health_profile');
    const page = await userSetup({ premium: true }).service.offersPage(USER, NOW);
    expect(page.status).toBe('shown');
    expect(page.items.map((i) => i.productId)).toEqual([PRODUCT]);
  });

  it('counts views and clicks without the person; placements must match the tier', async () => {
    const free = userSetup();
    await free.service.record(USER, { productId: PRODUCT, campaignId: CAMPAIGN, placement: 'plan', kind: 'click' }, NOW);
    const sql = (free.prisma.$executeRaw.mock.calls[0] as unknown[]).slice(1);
    expect(sql).toEqual([CAMPAIGN, PRODUCT, '2026-12-20', 'free', 'plan', 0, 1]);
    expect(sql).not.toContain(USER);
    await expect(userSetup({ premium: true }).service.record(USER, { productId: PRODUCT, campaignId: CAMPAIGN, placement: 'plan', kind: 'view' }, NOW))
      .rejects.toMatchObject({ response: { code: 'sponsored_placement_not_allowed' } });
    await expect(userSetup().service.record(USER, { productId: PRODUCT, campaignId: PLAN, placement: 'plan', kind: 'view' }, NOW))
      .rejects.toMatchObject({ response: { code: 'sponsored_offer_not_running' } });
  });
});

describe('chapter 164: the coupon each plan gets', () => {
  const offersOf = async (year: boolean) => (await userSetup({ premium: true, year }).service.offersPage(USER, NOW)).items;

  it('monthly: the ordinary coupon and price; only told that a deeper one exists, never its code', async () => {
    const items = await offersOf(false);
    expect(items[0]).toMatchObject({
      couponCode: 'MILK10', couponPercent: 10, couponForYear: false, yearCouponExists: true, priceWithCouponVnd: 23_000,
    });
    expect(JSON.stringify(items)).not.toMatch(/MILKYEAR30|30 % off/);
  });

  it('12 months: the deeper coupon and its price; the same products in the same order', async () => {
    const items = await offersOf(true);
    expect(items[0]).toMatchObject({
      couponCode: 'MILKYEAR30', couponPercent: 30, couponForYear: true, yearCouponExists: false, priceWithCouponVnd: 17_889,
    });
    expect(items.map((i) => i.productId)).toEqual((await offersOf(false)).map((i) => i.productId));
  });

  it('Free: the ordinary coupon under the plan, no worked-out price, nothing about the 12-month one', async () => {
    const { items } = await userSetup().service.forPlan(USER, PLAN, NOW);
    expect(items[0]).toMatchObject({ couponCode: 'MILK10', yearCouponExists: false, priceWithCouponVnd: null });
    expect(JSON.stringify(items)).not.toContain('MILKYEAR30');
  });

  it('without a 12-month coupon or a price, the ordinary coupon stays and no price is made up', () => {
    const coupons = {
      couponCode: 'A10', couponText: 'ten', couponPercent: 10, yearCouponCode: null, yearCouponText: null, yearCouponPercent: null,
    };
    expect(couponFor(coupons, null, 'year')).toMatchObject({ couponCode: 'A10', couponForYear: false, priceWithCouponVnd: null });
    expect(couponFor({ ...coupons, couponPercent: null }, 1000, 'month').priceWithCouponVnd).toBeNull();
  });

  it('an administrator cannot save a 12-month coupon that is incomplete or not deeper', () => {
    const code = (c: object) => { try { checkCouponPercents(c); return null; } catch (e) { return (e as { response: { code: string } }).response.code; } };
    const year = { yearCouponCode: 'Y20', yearCouponText: 'twenty', yearCouponPercent: 20 };
    expect(code({})).toBeNull();
    expect(code(year)).toBeNull();
    expect(code({ couponCode: 'M5', couponPercent: 5, ...year })).toBeNull();
    expect(code({ couponPercent: 5 })).toBe('sponsor_coupon_incomplete');
    expect(code({ ...year, yearCouponPercent: null })).toBe('sponsor_coupon_incomplete');
    expect(code({ couponCode: 'M5', ...year })).toBe('sponsor_year_coupon_not_deeper');
    expect(code({ couponCode: 'M5', couponPercent: 20, ...year })).toBe('sponsor_year_coupon_not_deeper');
    expect(code({ couponCode: 'y20', couponPercent: 5, ...year })).toBe('sponsor_year_coupon_not_deeper');
  });
});

describe('chapter 158: sponsored counts cannot be inflated', () => {
  const click = { productId: PRODUCT, campaignId: CAMPAIGN, placement: 'plan' as const, kind: 'click' as const };

  it('counts one click per account, product and day; the next day counts again', async () => {
    const { service, prisma, once } = userSetup();
    expect(await service.record(USER, click, NOW)).toBe(true);
    expect(await service.record(USER, click, NOW)).toBe(false);
    expect(await service.record(USER, { ...click, kind: 'view' }, NOW)).toBe(true);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(await service.record(USER, click, new Date(NOW.getTime() + 86_400_000))).toBe(true);
    // The memory holds a key, not the counts: the counts table never names the person.
    expect(once.hit.mock.calls[0][1]).toContain(USER);
    expect((prisma.$executeRaw.mock.calls[0] as unknown[]).slice(1)).not.toContain(USER);
  });

  it('does not count a product the account is not shown (here: milk for a vegan profile)', async () => {
    const { service, prisma } = userSetup({ dietary: ['vegan'] });
    expect(await service.record(USER, click, NOW)).toBe(false);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('does not count without a health profile (nothing is shown then)', async () => {
    const { service, prisma } = userSetup({ health: false });
    expect(await service.record(USER, click, NOW)).toBe(false);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('chapter 138: AdminSponsoredService', () => {
  const base = { sponsorId: 's1', name: 'Thing', reason: 'sample data' };

  it('a food must name a USDA side food; a supplement needs a dose and listed nutrients (no vitamin K)', () => {
    expect(productData({ ...base, kind: 'food', sideFoodKey: 'tofu' })).toMatchObject({ kind: 'food', sideFoodKey: 'tofu' });
    expect(() => productData({ ...base, kind: 'food', sideFoodKey: 'nope' })).toThrow();
    expect(() => productData({ ...base, kind: 'supplement', portion: '1 tablet', amounts: { vitaminK: 90 } })).toThrow();
    expect(() => productData({ ...base, kind: 'supplement', amounts: { calcium: 500 } })).toThrow();
    expect(() => productData({ ...base, kind: 'supplement', portion: '1 tablet', amounts: { calcium: 50000 } })).toThrow();
    expect(productData({ ...base, kind: 'supplement', portion: '1 tablet', amounts: { calcium: 500 }, words: [' Calcium Carbonate '] }))
      .toMatchObject({ amounts: { calcium: 500 }, words: ['calcium carbonate'] });
  });

  it('a campaign must end on or after its first day and hold products of its sponsor', async () => {
    const tx = {
      sponsor: { findUnique: jest.fn(async () => ({ id: 's1' })) },
      sponsoredProduct: { findMany: jest.fn(async () => [{ id: PRODUCT, sponsorId: 'other' }]) },
      sponsorCampaign: { create: jest.fn(), findMany: jest.fn(async () => []) },
      auditEvent: { create: jest.fn() },
    };
    const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new AdminSponsoredService(prisma as never, config);
    const input = { sponsorId: 's1', name: 'C', startsOn: '2027-01-02', endsOn: '2027-01-01', clickRateVnd: 0, productIds: [PRODUCT], reason: 'test run' };
    await expect(service.createCampaign(ADMIN, input, NOW)).rejects.toMatchObject({ response: { code: 'sponsor_campaign_dates_invalid' } });
    await expect(service.createCampaign(ADMIN, { ...input, endsOn: '2027-02-01' }, NOW))
      .rejects.toMatchObject({ response: { code: 'sponsor_campaign_products_invalid' } });
    expect(tx.sponsorCampaign.create).not.toHaveBeenCalled();
  });

  it('statistics: totals per campaign, Free and Premium apart, commission = clicks x rate', async () => {
    const prisma = {
      sponsorDailyStat: {
        findMany: jest.fn(async () => [
          { campaignId: CAMPAIGN, productId: PRODUCT, audience: 'free', placement: 'plan', views: 10, clicks: 2 },
          { campaignId: CAMPAIGN, productId: PRODUCT, audience: 'premium', placement: 'offers', views: 4, clicks: 1 },
        ]),
      },
      sponsorCampaign: {
        findMany: jest.fn(async () => [{
          id: CAMPAIGN, name: 'Dairy', clickRateVnd: 1000, productIds: [PRODUCT], disabledAt: null, sponsor: { name: 'Sample Dairy Co.' },
        }]),
      },
      sponsoredProduct: { findMany: jest.fn(async () => [{ id: PRODUCT, name: 'Milk' }]) },
    };
    const stats = await new AdminSponsoredService(prisma as never, config).stats(30, NOW);
    expect(stats).toMatchObject({ from: '2026-11-21', to: '2026-12-20', views: 14, clicks: 3, estimatedCommissionVnd: 3000 });
    expect(stats.campaigns[0]).toMatchObject({ free: { views: 10, clicks: 2 }, premium: { views: 4, clicks: 1 } });
  });
});

describe('chapter 142: pictures and sponsor websites', () => {
  const file = (bytes: number[], pad = 0) => {
    const buffer = Buffer.concat([Buffer.from(bytes), Buffer.alloc(pad)]);
    return { buffer, size: buffer.length, mimetype: 'image/png' };
  };
  const JPEG = [0xff, 0xd8, 0xff, 0xe0];
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const WEBP = [0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50];

  it('the type comes from the first bytes, not from what the browser declared; SVG and others are refused', () => {
    expect(imageTypeOf(Buffer.from(JPEG))).toBe('image/jpeg');
    expect(imageTypeOf(Buffer.from(PNG))).toBe('image/png');
    expect(imageTypeOf(Buffer.from(WEBP))).toBe('image/webp');
    expect(imageTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBeNull();
    expect(imageTypeOf(Buffer.from('GIF89a'))).toBeNull();
    expect(checkedImage(file(JPEG))).toMatchObject({ contentType: 'image/jpeg' });
    const code = (f: unknown) => { try { checkedImage(f as never); return null; } catch (e) { return (e as { response: { code: string } }).response.code; } };
    expect(code(undefined)).toBe('sponsor_image_missing');
    expect(code(file([0x3c, 0x73, 0x76, 0x67]))).toBe('sponsor_image_type_invalid');
    expect(code(file(JPEG, MAX_IMAGE_BYTES - JPEG.length))).toBeNull();
    expect(code(file(JPEG, MAX_IMAGE_BYTES - JPEG.length + 1))).toBe('sponsor_image_too_large');
  });

  it('a website must be http or https with a host; empty means none', () => {
    const errors = (websiteUrl: unknown) =>
      validateSync(plainToInstance(CreateSponsorDto, { name: 'Sponsor', reason: 'test run', websiteUrl })).map((e) => e.property);
    expect(errors('https://example.com/sample')).toEqual([]);
    expect(errors('')).toEqual([]);
    expect(errors(undefined)).toEqual([]);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'https:// example.com', 'example.com']) {
      expect(errors(bad)).toEqual(['websiteUrl']);
    }
  });

  it('a product picture is stored, linked and audited with the reason; a missing product stores nothing', async () => {
    const tx = {
      sponsoredProduct: { findUnique: jest.fn(async () => ({ id: PRODUCT, imageId: null })), update: jest.fn(), findMany: jest.fn(async () => []) },
      sponsorImage: { create: jest.fn() },
      auditEvent: { create: jest.fn() },
    };
    const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new AdminSponsoredService(prisma as never, config);
    await service.setProductImage(ADMIN, PRODUCT, file(PNG, 100), 'new photo', NOW);
    const stored = (tx.sponsorImage.create.mock.calls[0] as unknown as [{ data: { id: string; contentType: string; sha256: string } }])[0].data;
    expect(stored).toMatchObject({ contentType: 'image/png', createdBy: ADMIN });
    expect(stored.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(tx.sponsoredProduct.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ imageId: stored.id }) }));
    expect(tx.auditEvent.create.mock.calls[0]).toMatchObject([{ data: {
      eventType: 'admin.sponsored_product_image_set', metadata: { reason: 'new photo', productId: PRODUCT, imageId: stored.id } } }]);
    tx.sponsoredProduct.findUnique.mockResolvedValueOnce(null as never);
    tx.sponsorImage.create.mockClear();
    await expect(service.setProductImage(ADMIN, PRODUCT, file(PNG), 'x photo', NOW)).rejects.toMatchObject({ response: { code: 'sponsored_product_not_found' } });
    expect(tx.sponsorImage.create).not.toHaveBeenCalled();
  });

  it('a coupon needs both its code and its text', () => {
    expect(() => checkCoupon('MILK10', null)).toThrow();
    expect(() => checkCoupon(null, '10 % off')).toThrow();
    expect(() => checkCoupon('MILK10', '10 % off')).not.toThrow();
    expect(() => checkCoupon(null, null)).not.toThrow();
  });

  it('the advert reaches people (website, coupon, campaign picture when the product has none), never the contact', async () => {
    const offers = await userSetup().service.offers(NOW);
    expect(offers[0]).toMatchObject({
      sponsorUrl: 'https://example.com/d', couponCode: 'MILK10', couponText: '10 % off', endsOn: '2027-12-31', imageId: 'campaign-picture',
    });
    expect(JSON.stringify(offers)).not.toMatch(/contact/i);
  });

  it('a sponsor update changes only what was sent; the same values are refused', async () => {
    const row = { id: 's1', active: true, websiteUrl: 'https://example.com/a' };
    const tx = {
      sponsor: { findUnique: jest.fn(async () => row), update: jest.fn(), findMany: jest.fn(async () => []) },
      auditEvent: { create: jest.fn() },
    };
    const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new AdminSponsoredService(prisma as never, config);
    await service.updateSponsor(ADMIN, 's1', { websiteUrl: null, reason: 'no site' }, NOW);
    expect(tx.sponsor.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { websiteUrl: null, updatedAt: NOW } });
    await expect(service.updateSponsor(ADMIN, 's1', { active: true, websiteUrl: 'https://example.com/a', reason: 'same' }, NOW))
      .rejects.toMatchObject({ response: { code: 'sponsored_no_change' } });
  });
});
