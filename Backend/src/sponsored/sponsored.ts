/**
 * Chapter 138 (U10, A7): sponsored products.
 *
 * User decisions 2026-12-20: ordinary foods first, supplements second; sample sponsors and products only, shown as
 * illustrative; a Free account sees up to three products under a meal plan (Ch.157, 2026-12-21: on by default,
 * with a switch to turn them off); a Premium account never sees them in a plan, only on an "Offers from sponsors" page it opens
 * itself; guests see nothing; sponsors get views and clicks as totals.
 *
 * Money never changes the order: the click rate of a campaign is used only for the estimated commission.
 *
 * Steps (matchProducts), in this order:
 *   1. Safety filters, the same as for side foods: dietary flags, excluded ingredients (with the words health
 *      conditions add: dairy for lactose intolerance, ...), foods the conditions limit, potassium for kidney
 *      disease (allowedSideFoods, withConditionExclusions, sideFoodsForConditions).
 *   2. Supplements (sources: Report/nguon_tham_khao_calo_dinh_duong.txt, section 21):
 *        potassium  not with kidney disease, high blood pressure or heart disease: the medicines often used
 *                   for them (ACE inhibitors, potassium-sparing diuretics) can make blood potassium too high
 *                   (NIH ODS, Potassium). The app does not ask about medicines.
 *        iron       only when iron deficiency is ticked; more iron than needed harms (NIH ODS, Iron).
 *        vitamin K  never accepted (no field): it changes how warfarin works (NIH ODS, Vitamin K).
 *      Every supplement shows "not a medicine" (Decree 15/2018/ND-CP) and "ask your doctor".
 *   3. Upper limits: the plan's estimate on its highest day plus one portion stays within each UL that the side
 *      foods are checked against (total intake; vitamin A counted in full). For a supplement the ULs that cover
 *      only synthetic forms or supplements also apply, to the dose alone. On the Offers page there is no plan:
 *      the portion alone is checked.
 *   4. Order: how much of the gap between the plan's estimate and the need one portion fills (on the Offers page:
 *      of the need), counted twice for nutrients a health condition prefers (as in condition-points.ts). Foods
 *      before supplements (half the points, at most one shown). A product that fills less than 5 % is not shown:
 *      no reason, no suggestion.
 *
 * Wording: never "you lack"; the app knows the proposed plan, not what was eaten.
 */
import type { HealthCondition } from '../nutrition/health-conditions';
import { withConditionExclusions } from '../nutrition/health-conditions';
import { UL_SCOPE } from '../nutrition/micronutrients';
import { DIETARY_FLAGS, type DietaryFlag, ESTIMATED_MICRONUTRIENTS, type EstimatedMicronutrient } from '../ml/ml.types';
import { sideFoodsForConditions } from '../meal-plans/condition-foods';
import { allowedSideFoods, type SideFood, sideFoodByKey } from '../meal-plans/side-foods';

export const PRODUCT_KINDS = ['food', 'supplement'] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];
export const AUDIENCES = ['free', 'premium'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const PLACEMENTS = ['plan', 'offers'] as const;
export type Placement = (typeof PLACEMENTS)[number];
export const EVENT_KINDS = ['view', 'click'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Nutrients a supplement may state: the estimated ones (vitamin K is not among them on purpose). */
export const SUPPLEMENT_NUTRIENTS = ESTIMATED_MICRONUTRIENTS;

/** Team choices, no source. */
export const MAX_SHOWN_IN_PLAN = 3;
export const MAX_SUPPLEMENTS_SHOWN = 1;
export const SUPPLEMENT_WEIGHT = 0.5;
export const CONDITION_WEIGHT = 2;
export const MIN_SCORE = 0.05;
export const MAX_PRODUCTS_PER_CAMPAIGN = 20;
export const MAX_CLICK_RATE_VND = 100_000;
export const MAX_COUPON_PERCENT = 90;

/** Ch.164: who a coupon is worked out for. The matching above never sees this: it changes no product and no order. */
export type CouponTier = 'free' | 'month' | 'year';
export interface CampaignCoupons {
  couponCode: string | null;
  couponText: string | null;
  couponPercent: number | null;
  yearCouponCode: string | null;
  yearCouponText: string | null;
  yearCouponPercent: number | null;
}
export interface ShownCoupon {
  couponCode: string | null;
  couponText: string | null;
  couponPercent: number | null;
  couponForYear: boolean;
  /** Told to monthly accounts, without the code or its percentage. */
  yearCouponExists: boolean;
  /** Reference price less the percentage, whole dong; Premium only, null when the price or percentage is not known. */
  priceWithCouponVnd: number | null;
}

/** Ch.164: the one coupon this account gets. The 12-month code never leaves the Backend for anyone else. */
export function couponFor(offer: CampaignCoupons, priceVnd: number | null, tier: CouponTier): ShownCoupon {
  const year = tier === 'year' && offer.yearCouponCode !== null;
  const percent = year ? offer.yearCouponPercent : offer.couponPercent;
  return {
    couponCode: year ? offer.yearCouponCode : offer.couponCode,
    couponText: year ? offer.yearCouponText : offer.couponText,
    couponPercent: percent,
    couponForYear: year,
    yearCouponExists: tier === 'month' && offer.yearCouponCode !== null,
    priceWithCouponVnd: tier !== 'free' && priceVnd !== null && percent !== null
      ? Math.round((priceVnd * (100 - percent)) / 100) : null,
  };
}

export const SPONSOR_CREATED_EVENT = 'admin.sponsor_created';
export const SPONSOR_UPDATED_EVENT = 'admin.sponsor_updated';
export const SPONSORED_PRODUCT_CREATED_EVENT = 'admin.sponsored_product_created';
export const SPONSORED_PRODUCT_UPDATED_EVENT = 'admin.sponsored_product_updated';
export const SPONSOR_CAMPAIGN_CREATED_EVENT = 'admin.sponsor_campaign_created';
export const SPONSOR_CAMPAIGN_DISABLED_EVENT = 'admin.sponsor_campaign_disabled';
export const SPONSORED_PRODUCT_IMAGE_EVENT = 'admin.sponsored_product_image_set';
export const SPONSOR_CAMPAIGN_IMAGE_EVENT = 'admin.sponsor_campaign_image_set';
export const SPONSOR_LOGO_EVENT = 'admin.sponsor_logo_set';
export const SPONSOR_CAMPAIGN_UPDATED_EVENT = 'admin.sponsor_campaign_updated';

/** Ch.142: pictures. 512 KB is a team choice (enough for a 1200 px JPEG); SVG is never accepted (it can carry script). */
export const MAX_IMAGE_BYTES = 512 * 1024;
export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

/** The type the first bytes show, whatever the browser declared; null for anything else. */
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  const at = (i: number, ...values: number[]) => values.every((v, k) => bytes[i + k] === v);
  if (bytes.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

/** Nutrients each condition prefers (condition-points.ts; potassium not with kidney disease). */
export function preferredNutrients(conditions: readonly HealthCondition[]): Set<EstimatedMicronutrient> {
  const out = new Set<EstimatedMicronutrient>();
  if (conditions.includes('iron_deficiency')) { out.add('iron'); out.add('vitaminC'); }
  if (conditions.includes('osteoporosis')) { out.add('calcium'); out.add('vitaminD'); }
  if (conditions.includes('hypertension') && !hasKidneyDisease(conditions)) out.add('potassium');
  return out;
}

const KIDNEY: readonly HealthCondition[] = [
  'chronic_kidney_disease', 'ckd_stage_1_2', 'ckd_stage_3_5', 'ckd_dialysis', 'ckd_limit_potassium', 'ckd_limit_phosphorus',
];
const hasKidneyDisease = (conditions: readonly HealthCondition[]) => conditions.some((c) => KIDNEY.includes(c));
/** Conditions whose usual medicines can keep potassium in the blood (NIH ODS, Potassium). */
const POTASSIUM_MEDICINE_CONDITIONS: readonly HealthCondition[] = [...KIDNEY, 'hypertension', 'cardiovascular'];

/** A product row as stored. */
export interface ProductRow {
  id: string;
  name: string;
  kind: string;
  sideFoodKey: string | null;
  portion: string | null;
  amounts: unknown;
  dietary: string[];
  words: string[];
}

/** A product with its amounts, shaped as a side food so the side-food filters apply to it. */
export interface ResolvedProduct extends SideFood {
  id: string;
  productKind: ProductKind;
}

export function supplementAmounts(value: unknown): Partial<Record<EstimatedMicronutrient, number>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Partial<Record<EstimatedMicronutrient, number>> = {};
  for (const key of SUPPLEMENT_NUTRIENTS) {
    const amount = (value as Record<string, unknown>)[key];
    if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) out[key] = amount;
  }
  return out;
}

/** Null when a food names a side food that does not exist (it is then never shown). */
export function resolveProduct(row: ProductRow): ResolvedProduct | null {
  if (row.kind === 'food') {
    const side = row.sideFoodKey ? sideFoodByKey(row.sideFoodKey) : undefined;
    if (!side) return null;
    return { ...side, key: `product_${row.id}`, name: row.name, words: [...side.words, side.name], id: row.id, productKind: 'food' };
  }
  if (row.kind !== 'supplement') return null;
  const amounts = supplementAmounts(row.amounts);
  return {
    id: row.id,
    productKind: 'supplement',
    key: `product_${row.id}`,
    name: row.name,
    fdcId: 0,
    description: row.name,
    portion: row.portion ?? '1 dose',
    usdaPortion: row.portion ?? '1 dose',
    grams: 0,
    kind: 'supplement',
    dietary: Object.fromEntries(DIETARY_FLAGS.map((flag) => [flag, row.dietary.includes(flag)])) as Record<DietaryFlag, boolean>,
    words: [...row.words],
    nutrition: {
      calories: 0, proteinG: 0, fatG: 0, carbohydrateG: 0, saturatedFatG: 0, fiberG: 0, sugarG: 0, sodiumMg: 0,
    },
    micronutrients: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, amounts[key] ?? 0])) as Record<EstimatedMicronutrient, number>,
  };
}

export type ExclusionReason =
  | 'unknown_food'
  | 'dietary_or_excluded'
  | 'condition_food'
  | 'potassium_medicines'
  | 'iron_without_deficiency'
  | 'upper_limit'
  | 'too_little';

export interface MatchContext {
  dietary: readonly string[];
  excludedIngredients: readonly string[];
  conditions: readonly HealthCondition[];
  /** The plan's estimate per day (lower bounds); null on the Offers page. */
  days: ReadonlyArray<Partial<Record<EstimatedMicronutrient, number>>> | null;
  /** Daily needs (RDA or AI). */
  needs: Partial<Record<EstimatedMicronutrient, number>>;
  /** Upper limits of the person's age group (MICRONUTRIENT_UPPER_LIMITS). */
  upperLimits: Partial<Record<EstimatedMicronutrient, number>>;
}

export interface MatchReason {
  nutrient: EstimatedMicronutrient;
  /** In one portion, units of micronutrientTargets. */
  amount: number;
  /** Share of the daily need in one portion, 0-100 (rounded). */
  percentOfNeed: number;
  /** True when the plan's estimate is below the need on at least one day. */
  planBelowNeed: boolean;
  /** True when a ticked health condition prefers this nutrient. */
  forCondition: boolean;
}

export interface Match {
  product: ResolvedProduct;
  score: number;
  reasons: MatchReason[];
}

export interface MatchResult {
  shown: Match[];
  excluded: Array<{ productId: string; reason: ExclusionReason }>;
}

/** The ULs a portion is checked against, and whether the plan's day counts too. */
function limitCheck(nutrient: EstimatedMicronutrient, kind: ProductKind): 'with_day' | 'dose_only' | null {
  const scope = UL_SCOPE[nutrient];
  if (scope === 'total' || scope === 'preformed_only') return 'with_day';
  if (kind === 'supplement' && (scope === 'synthetic_only' || scope === 'supplements_only')) return 'dose_only';
  return null;
}

export function overUpperLimit(product: ResolvedProduct, context: Pick<MatchContext, 'days' | 'upperLimits'>): boolean {
  for (const nutrient of ESTIMATED_MICRONUTRIENTS) {
    const amount = product.micronutrients[nutrient] ?? 0;
    const limit = context.upperLimits[nutrient];
    if (amount <= 0 || limit === undefined) continue;
    const check = limitCheck(nutrient, product.productKind);
    if (check === null) continue;
    const highestDay = check === 'with_day' && context.days && context.days.length > 0
      ? Math.max(...context.days.map((day) => day[nutrient] ?? 0)) : 0;
    if (highestDay + amount > limit) return true;
  }
  return false;
}

export function supplementBlock(product: ResolvedProduct, conditions: readonly HealthCondition[]): ExclusionReason | null {
  if (product.productKind !== 'supplement') return null;
  if ((product.micronutrients.potassium ?? 0) > 0 && conditions.some((c) => POTASSIUM_MEDICINE_CONDITIONS.includes(c))) {
    return 'potassium_medicines';
  }
  if ((product.micronutrients.iron ?? 0) > 0 && !conditions.includes('iron_deficiency')) return 'iron_without_deficiency';
  return null;
}

export function scoreProduct(product: ResolvedProduct, context: MatchContext): Match {
  const preferred = preferredNutrients(context.conditions);
  const reasons: MatchReason[] = [];
  let score = 0;
  for (const nutrient of ESTIMATED_MICRONUTRIENTS) {
    const amount = product.micronutrients[nutrient] ?? 0;
    const need = context.needs[nutrient];
    if (amount <= 0 || !need || need <= 0) continue;
    const lowestDay = context.days && context.days.length > 0
      ? Math.min(...context.days.map((day) => day[nutrient] ?? 0)) : 0;
    const gap = context.days ? need - lowestDay : need;
    if (gap <= 0) continue;
    const forCondition = preferred.has(nutrient);
    score += (Math.min(amount, gap) / need) * (forCondition ? CONDITION_WEIGHT : 1);
    reasons.push({
      nutrient, amount: Math.round(amount * 100) / 100, percentOfNeed: Math.round((amount / need) * 100),
      planBelowNeed: context.days !== null, forCondition,
    });
  }
  if (product.productKind === 'supplement') score *= SUPPLEMENT_WEIGHT;
  reasons.sort((a, b) => Number(b.forCondition) - Number(a.forCondition) || b.percentOfNeed - a.percentOfNeed);
  return { product, score: Math.round(score * 1000) / 1000, reasons };
}

/**
 * Every product that passes the filters, best first. `limit` keeps the first ones with at most
 * MAX_SUPPLEMENTS_SHOWN supplements (the plan block); the Offers page passes no limit.
 */
export function matchProducts(rows: readonly ProductRow[], context: MatchContext, limit?: number): MatchResult {
  const excluded: MatchResult['excluded'] = [];
  const resolved: ResolvedProduct[] = [];
  for (const row of rows) {
    const product = resolveProduct(row);
    if (product) resolved.push(product); else excluded.push({ productId: row.id, reason: 'unknown_food' });
  }
  const filters = withConditionExclusions(
    { dietary: [...context.dietary], excludedIngredients: [...context.excludedIngredients] }, context.conditions,
  );
  const allowed = new Set(allowedSideFoods(filters, resolved).map((food) => food.key));
  const safe = new Set(sideFoodsForConditions(resolved.filter((p) => allowed.has(p.key)), context.conditions).map((p) => p.key));
  const scored: Match[] = [];
  for (const product of resolved) {
    if (!allowed.has(product.key)) { excluded.push({ productId: product.id, reason: 'dietary_or_excluded' }); continue; }
    if (!safe.has(product.key)) { excluded.push({ productId: product.id, reason: 'condition_food' }); continue; }
    const block = supplementBlock(product, context.conditions);
    if (block) { excluded.push({ productId: product.id, reason: block }); continue; }
    if (overUpperLimit(product, context)) { excluded.push({ productId: product.id, reason: 'upper_limit' }); continue; }
    const match = scoreProduct(product, context);
    if (match.score < MIN_SCORE) { excluded.push({ productId: product.id, reason: 'too_little' }); continue; }
    scored.push(match);
  }
  scored.sort((a, b) =>
    Number(a.product.productKind === 'supplement') - Number(b.product.productKind === 'supplement')
    || b.score - a.score || a.product.name.localeCompare(b.product.name));
  if (limit === undefined) return { shown: scored, excluded };
  const shown: Match[] = [];
  let supplements = 0;
  for (const match of scored) {
    if (shown.length >= limit) break;
    if (match.product.productKind === 'supplement') {
      if (supplements >= MAX_SUPPLEMENTS_SHOWN) continue;
      supplements += 1;
    }
    shown.push(match);
  }
  return { shown, excluded };
}
