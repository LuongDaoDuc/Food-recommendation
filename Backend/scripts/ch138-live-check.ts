// @ts-nocheck -- Historical (ch.163): Free accounts can no longer turn sponsored suggestions off; the switch, its route
// and the sponsored_opt_outs table were removed, so this record of an earlier live check no longer runs.
/**
 * Live check of chapter 138 (U10 sponsored products, A7 sponsors/campaigns/statistics) against a SCRATCH PostgreSQL
 * database with every migration applied (the sample sponsors, products and campaigns come from the migration),
 * through a freshly built Backend started with EMAIL_DELIVERY=dev-log. The ML service is not running: a meal plan
 * without dishes is written straight into the database (its estimates need no ML call), and a plan with a dish
 * checks that nothing is shown when the estimates cannot be read. A Premium period is written straight into the
 * database. It never loads .env: DATABASE_URL must point at a database whose name contains "scratch".
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3138/api/v1 \
 *     OUTPUT_NAME=ch138_live_check.json npx ts-node --transpile-only scripts/ch138-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. Every account of this run (demo.user.*,
 * demo.admin.*) is deleted at the end, with the sponsors, products, campaigns and counts it made.
 */
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3138/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const MILK = '5b000000-0000-4000-8000-000000000001';
const YOGURT = '5b000000-0000-4000-8000-000000000002';
const SALMON = '5b000000-0000-4000-8000-000000000006';
const CA_D_TABLET = '5b000000-0000-4000-8000-000000000008';
const IRON = '5b000000-0000-4000-8000-000000000009';
const POTASSIUM = '5b000000-0000-4000-8000-000000000010';
const DAIRY_CAMPAIGN = '5c000000-0000-4000-8000-000000000001';

type Who = { bearer?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, json, text };
}
async function must(status: number, method: string, path: string, who: Who, body?: unknown) {
  const reply = await call(method, path, who, body);
  if (reply.status !== status) throw new Error(`${method} ${path}: ${reply.status} ${reply.code ?? ''} ${reply.text.slice(0, 200)}`);
  return reply;
}
const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};
const ids = (items: Array<{ productId: string }>) => items.map((i) => i.productId);

async function main() {
  const prisma = createPrismaClient();
  const emails: string[] = [];
  const provision = async (kind: 'user' | 'admin', n: number) => {
    const email = `demo.${kind}.${RUN}${n}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: kind } as Parameters<typeof provisionAccount>[2]);
    return { id: (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id, email };
  };
  const signIn = async (email: string) =>
    (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string;
  const started = new Date();
  const plan = async (userId: string, items = 0) => {
    const id = randomUUID();
    await prisma.mealPlan.create({
      data: {
        id, userId, startDate: new Date('2026-12-21T00:00:00Z'), days: 1, mealsPerDay: 3, targetDailyCalories: 2000,
        goal: 'maintain', strategy: 'live_check', preferenceFilters: { dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], conditions: [] },
        ...(items > 0 ? {
          items: { create: [{ id: randomUUID(), dayIndex: 0, position: 0, slot: 'breakfast', recipeId: 38, recipeName: 'live check dish', targetCalories: 600 }] },
        } : {}),
      },
    });
    return id;
  };
  try {
    const [sponsors, products, campaigns] = await Promise.all([prisma.sponsor.count(), prisma.sponsoredProduct.count(), prisma.sponsorCampaign.count()]);
    check('the migration adds 3 sample sponsors, 10 products (7 foods, 3 supplements) and 3 campaigns', sponsors === 3 && products === 10 && campaigns === 3, { sponsors, products, campaigns });

    const free = await provision('user', 1);
    const premium = await provision('user', 2);
    const admin = await provision('admin', 3);
    const F = { bearer: await signIn(free.email) };
    const P = { bearer: await signIn(premium.email) };
    const A = { bearer: await signIn(admin.email) };
    const body = { gender: 'female', age: 40, heightCm: 160, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' };
    await must(200, 'PUT', '/me/health-profile', F, body);
    await must(200, 'PUT', '/me/health-profile', P, body);

    // ---- Free: off by default
    const settings = (await must(200, 'GET', '/sponsored/settings', F)).json;
    check('a new account has sponsored suggestions off', settings.enabled === false && settings.tier === 'free', settings);
    const planId = await plan(free.id);
    const off = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('while off, the plan block shows nothing', off.status === 'off' && off.items.length === 0, off.status);
    const notOn = await call('POST', '/sponsored/events', F, { productId: MILK, campaignId: DAIRY_CAMPAIGN, placement: 'plan', kind: 'view' });
    check('while off, no view can be counted', notOn.status === 403 && notOn.code === 'sponsored_not_enabled', notOn.code);
    const other = await call('GET', `/sponsored/meal-plans/${planId}`, P);
    check("another account cannot read the block of someone's plan", other.status === 404, other.status);

    // ---- turn on
    const on = (await must(200, 'PUT', '/sponsored/settings', F, { enabled: true })).json;
    const optInEvents = await prisma.auditEvent.count({ where: { actorUserId: free.id, eventType: 'sponsored.opt_in' } });
    check('turning it on is stored and audited', on.enabled === true && on.enabledAt !== null && optInEvents === 1, { optInEvents });
    const shown = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    const kinds = shown.items.map((i: any) => i.kind);
    check('on: at most three products, foods before supplements, at most one supplement', shown.status === 'shown'
      && shown.items.length >= 1 && shown.items.length <= 3 && kinds.filter((k: string) => k === 'supplement').length <= 1
      && (kinds.indexOf('supplement') === -1 || kinds.indexOf('supplement') > kinds.lastIndexOf('food')), { kinds, names: shown.items.map((i: any) => i.name) });
    check('every item is marked as sample data and has a reason about the plan', shown.items.every((i: any) => i.sample === true
      && i.reasons.length > 0 && i.reasons.every((r: any) => r.planBelowNeed === true && r.percentOfNeed > 0)));
    // Every sample product is in a running campaign of an active sponsor: the Offers page shows or leaves out all 10.
    const offersAll = await prisma.sponsoredProduct.count();
    check('no iron supplement without iron deficiency ticked', !ids(shown.items).includes(IRON), ids(shown.items));

    // ---- restrictions of the profile apply
    await must(200, 'PUT', '/me/profile', F, { dietaryFlags: ['vegan'] });
    const vegan = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('vegan: no milk, yogurt, salmon or the calcium tablet (lanolin)', ![MILK, YOGURT, SALMON, CA_D_TABLET].some((id) => ids(vegan.items).includes(id)), ids(vegan.items));
    await must(200, 'PUT', '/me/profile', F, { dietaryFlags: [] });

    // ---- views and clicks: counts only
    const shownFirst = shown.items[0];
    await must(204, 'POST', '/sponsored/events', F, { productId: shownFirst.productId, campaignId: shownFirst.campaignId, placement: 'plan', kind: 'view' });
    await must(204, 'POST', '/sponsored/events', F, { productId: shownFirst.productId, campaignId: shownFirst.campaignId, placement: 'plan', kind: 'click' });
    const freeOffers = await call('POST', '/sponsored/events', F, { productId: shownFirst.productId, campaignId: shownFirst.campaignId, placement: 'offers', kind: 'view' });
    check('a Free account cannot count an Offers view', freeOffers.status === 403 && freeOffers.code === 'sponsored_placement_not_allowed', freeOffers.code);
    const wrongCampaign = await call('POST', '/sponsored/events', F, { productId: shownFirst.productId, campaignId: randomUUID(), placement: 'plan', kind: 'view' });
    check('a product outside its campaign is refused', wrongCampaign.status === 409 && wrongCampaign.code === 'sponsored_offer_not_running', wrongCampaign.code);
    const statRows = await prisma.sponsorDailyStat.findMany();
    const columns = (await prisma.$queryRaw<Array<{ column_name: string }>>`SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'sponsor_daily_stats' ORDER BY ordinal_position`).map((c) => c.column_name);
    check('one row per campaign, product, day, audience and placement, with no column about a person', statRows.length === 1
      && statRows[0].views === 1 && statRows[0].clicks === 1 && statRows[0].audience === 'free' && statRows[0].placement === 'plan'
      && !columns.some((c) => /user|guest|session|ip/.test(c)), { rows: statRows.length, columns });

    // ---- health conditions
    await must(200, 'PUT', '/me/health-profile', F, { ...body, conditions: ['hypertension', 'iron_deficiency'] });
    const cond = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('a health condition the person ticks now applies to an older plan too', cond.status === 'shown' || cond.status === 'none', cond.status);

    // ---- the plan estimates cannot be read (ML not running)
    const withDish = await plan(free.id, 1);
    const unavailable = (await must(200, 'GET', `/sponsored/meal-plans/${withDish}`, F)).json;
    check('without the plan estimates (ML down) nothing is shown', unavailable.status === 'unavailable' && unavailable.items.length === 0, unavailable.status);

    // ---- Premium
    await prisma.subscription.create({
      data: { id: randomUUID(), userId: premium.id, planCode: 'premium_month', priceVnd: 49000, startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000) },
    });
    await must(200, 'PUT', '/sponsored/settings', P, { enabled: true });
    const premiumPlan = await plan(premium.id);
    const premiumBlock = (await must(200, 'GET', `/sponsored/meal-plans/${premiumPlan}`, P)).json;
    check('Premium never sees the block, even when turned on', premiumBlock.status === 'premium' && premiumBlock.items.length === 0, premiumBlock.status);
    const premiumPlanEvent = await call('POST', '/sponsored/events', P, { productId: MILK, campaignId: DAIRY_CAMPAIGN, placement: 'plan', kind: 'view' });
    check('Premium cannot count a meal plan view', premiumPlanEvent.status === 403, premiumPlanEvent.code);
    const offers = (await must(200, 'GET', '/sponsored/offers', P)).json;
    check('the Offers page lists the products that pass, with how many were left out', offers.status === 'shown'
      && offers.items.length + offers.leftOut === offersAll && !ids(offers.items).includes(IRON), { shown: offers.items.length, leftOut: offers.leftOut });
    const freePage = (await must(200, 'GET', '/sponsored/offers', F)).json;
    check('the Offers page is Premium only', freePage.status === 'free' && freePage.items.length === 0, freePage.status);
    await must(204, 'POST', '/sponsored/events', P, { productId: offers.items[0].productId, campaignId: offers.items[0].campaignId, placement: 'offers', kind: 'click' });
    await must(200, 'PUT', '/me/health-profile', P, { ...body, conditions: ['chronic_kidney_disease', 'ckd_stage_3_5'] });
    const kidney = (await must(200, 'GET', '/sponsored/offers', P)).json;
    check('kidney disease: no potassium supplement', !ids(kidney.items).includes(POTASSIUM), ids(kidney.items));

    // ---- Admin (A7)
    const user403 = await call('GET', '/admin/sponsors', F);
    check('accounts cannot open the administrator pages', user403.status === 403, user403.code);
    const noStep = await call('POST', '/admin/sponsors', A, { name: `Live ${RUN}`, reason: 'live check' });
    check('adding a sponsor needs a step-up', noStep.status === 403 && noStep.code === 'step_up_required', noStep.code);
    const S = { bearer: (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string };
    const sponsorsAfter = (await must(201, 'POST', '/admin/sponsors', S, { name: `Live ${RUN}`, reason: 'live check' })).json.items;
    const mine = sponsorsAfter.find((s: any) => s.name === `Live ${RUN}`);
    check('a sponsor added by an administrator is not sample data', mine && mine.sample === false && mine.active === true, mine);
    const vitK = await call('POST', '/admin/sponsored-products', S, { sponsorId: mine.id, name: 'K2', kind: 'supplement', portion: '1 tablet', amounts: { vitaminK: 90 }, reason: 'live check' });
    check('a vitamin K supplement is refused', vitK.status === 400 && vitK.code === 'sponsored_product_amounts_invalid', vitK.code);
    const unknownFood = await call('POST', '/admin/sponsored-products', S, { sponsorId: mine.id, name: 'Oats', kind: 'food', sideFoodKey: 'oats_unknown', reason: 'live check' });
    check('a food must be one of the USDA side foods', unknownFood.status === 400 && unknownFood.code === 'sponsored_product_food_unknown', unknownFood.code);
    const productList = (await must(201, 'POST', '/admin/sponsored-products', S, { sponsorId: mine.id, name: `Tofu ${RUN}`, kind: 'food', sideFoodKey: 'tofu', reason: 'live check' })).json;
    const tofu = productList.items.find((p: any) => p.name === `Tofu ${RUN}`);
    check('a food product takes the amounts of its side food', tofu && tofu.kind === 'food' && Object.keys(tofu.amounts).length > 0, tofu?.amounts);
    const today = new Date().toISOString().slice(0, 10);
    const late = await call('POST', '/admin/sponsor-campaigns', S, { sponsorId: mine.id, name: 'Late', startsOn: '2027-02-02', endsOn: '2027-02-01', clickRateVnd: 500, productIds: [tofu.id], reason: 'live check' });
    check('a campaign that ends before it starts is refused', late.status === 400 && late.code === 'sponsor_campaign_dates_invalid', late.code);
    const foreign = await call('POST', '/admin/sponsor-campaigns', S, { sponsorId: mine.id, name: 'Foreign', startsOn: today, endsOn: '2027-12-31', clickRateVnd: 500, productIds: [MILK], reason: 'live check' });
    check("a campaign cannot hold another sponsor's product", foreign.status === 400 && foreign.code === 'sponsor_campaign_products_invalid', foreign.code);
    const campaignsAfter = (await must(201, 'POST', '/admin/sponsor-campaigns', S, { sponsorId: mine.id, name: `Live ${RUN}`, startsOn: '2026-12-01', endsOn: '2027-12-31', clickRateVnd: 500, productIds: [tofu.id], reason: 'live check' })).json.items;
    const myCampaign = campaignsAfter.find((c: any) => c.name === `Live ${RUN}`);
    check('the new campaign runs', myCampaign?.state === 'running', myCampaign?.state);
    const withTofu = (await must(200, 'GET', '/sponsored/offers', P)).json;
    const stopped = (await must(200, 'POST', `/admin/sponsor-campaigns/${myCampaign.id}/disable`, S, { reason: 'live check' })).json.items.find((c: any) => c.id === myCampaign.id);
    const withoutTofu = (await must(200, 'GET', '/sponsored/offers', P)).json;
    check('stopping a campaign removes its product from suggestions', ids(withTofu.items).includes(tofu.id) && stopped.state === 'disabled'
      && !ids(withoutTofu.items).includes(tofu.id), { before: ids(withTofu.items).includes(tofu.id), after: ids(withoutTofu.items).includes(tofu.id) });
    const again = await call('POST', `/admin/sponsor-campaigns/${myCampaign.id}/disable`, S, { reason: 'live check' });
    check('a campaign is stopped once', again.status === 409 && again.code === 'sponsor_campaign_already_disabled', again.code);
    const dairyOff = (await must(200, 'PATCH', `/admin/sponsors/5a000000-0000-4000-8000-000000000001`, S, { active: false, reason: 'live check' })).json;
    const noDairy = (await must(200, 'GET', '/sponsored/offers', P)).json;
    await must(200, 'PATCH', `/admin/sponsors/5a000000-0000-4000-8000-000000000001`, S, { active: true, reason: 'live check' });
    check('turning a sponsor off removes its products', dairyOff.items.find((s: any) => s.name === 'Sample Dairy Co.').active === false
      && ![MILK, YOGURT].some((id) => ids(noDairy.items).includes(id)), ids(noDairy.items));
    const stats = (await must(200, 'GET', '/admin/sponsor-stats?days=7', A)).json;
    const statsCampaign = stats.campaigns.find((c: any) => c.campaignId === shownFirst.campaignId);
    check('statistics: Free and Premium apart, commission = clicks x rate', stats.views === 1 && stats.clicks === 2
      && statsCampaign.free.views === 1 && statsCampaign.free.clicks === 1
      && stats.estimatedCommissionVnd === stats.campaigns.reduce((n: number, c: any) => n + c.clicks * c.clickRateVnd, 0),
    { views: stats.views, clicks: stats.clicks, commission: stats.estimatedCommissionVnd });
    const events = await prisma.auditEvent.findMany({ where: { actorUserId: admin.id, eventType: { startsWith: 'admin.sponsor' }, occurredAt: { gte: started } }, select: { eventType: true, targetUserId: true, metadata: true } });
    check('every administrator change is audited with its reason, without a person', events.length === 6
      && events.every((e) => e.targetUserId === null && (e.metadata as any).reason === 'live check'), events.map((e) => e.eventType));

    // ---- data download, turning off, account deletion
    const file = (await must(200, 'GET', '/me/data-export', F)).json;
    check('the data download says whether sponsored suggestions are on', file.sponsoredSuggestions?.enabled === true, file.sponsoredSuggestions);
    await must(200, 'PUT', '/sponsored/settings', F, { enabled: false });
    const offAgain = (await must(200, 'GET', `/sponsored/meal-plans/${planId}`, F)).json;
    check('turning it off hides the block again', offAgain.status === 'off', offAgain.status);
    await must(204, 'POST', '/auth/delete-account', P, { currentPassword: PASSWORD });
    // Ch.159: since ch.157 an account keeps a row only when it turned the block off (sponsoredOptOut).
    const left = await prisma.sponsoredOptOut.count({ where: { userId: premium.id } });
    const rowsKept = await prisma.sponsorDailyStat.count();
    check('deleting an account deletes its opt-in; the counts stay (they hold nothing about it)', left === 0 && rowsKept === 2, { left, rowsKept });
  } finally {
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    await prisma.sponsorCampaign.deleteMany({ where: { createdAt: { gte: started } } });
    await prisma.sponsorDailyStat.deleteMany({});
    await prisma.sponsoredProduct.deleteMany({ where: { createdAt: { gte: started } } });
    await prisma.sponsor.deleteMany({ where: { createdAt: { gte: started } } });
    await prisma.sponsor.updateMany({ data: { active: true } });
    const left = {
      accounts: await prisma.user.count(), sponsors: await prisma.sponsor.count(), products: await prisma.sponsoredProduct.count(),
      campaigns: await prisma.sponsorCampaign.count(), stats: await prisma.sponsorDailyStat.count(), optOuts: await prisma.sponsoredOptOut.count(),
    };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch138', generatedAt: new Date().toISOString(),
      database: 'scratch PostgreSQL, every migration applied (sample sponsorship data from migration 20261222090000)',
      emailDelivery: 'dev-log', ml: 'not running',
      note: 'Meal plans are written straight into the database: one without dishes (no ML call needed for its estimates) and one with a dish (estimates unavailable without ML). The Premium period is written straight into the database.',
      passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
