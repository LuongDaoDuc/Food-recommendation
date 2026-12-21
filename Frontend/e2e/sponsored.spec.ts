/**
 * Chapter 138 on the real UI: sponsored products (sample data) and the administrators' side.
 * Ch.163: a Free account always has the suggestions (no switch: Account only explains it and points to Premium); up to three
 * products appear under the plan, each labelled, with reasons about the plan and details on request. The Offers
 * page is Premium only. A Premium account never sees the block under a plan and opens /offers itself. An
 * administrator sees views and clicks, adds a sponsor, a food product and a campaign (each behind a step-up),
 * then stops the campaign and turns the product off.
 *
 * Plans come from the user-plan fixture (empty 1-day plans: every need is "below the plan"), Premium from the
 * premium fixture and the health profiles through the API, so the file needs no ML. Views and clicks made here
 * add to the counts of the sample campaigns (counts only, no person); the facts record the totals.
 * Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-sponsored --no-deps
 */
import { APIRequestContext, expect, Locator, Page, test } from '@playwright/test';
import { adminEmail, confirmStepUp, Facts, fixture, newIssues, RUN, shot, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_sponsored');
const issues = newIssues();
const ADMIN = adminEmail('sponsor');
/** A 1×1 PNG (ch.142 uploads). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const FREE = userEmail('sponsorfree');
const PREMIUM = userEmail('sponsorprem');
const YEAR = userEmail('sponsoryear');
const SPONSOR = `PW sponsor ${RUN}`;
const PRODUCT = `PW tofu ${RUN}`;
const CAMPAIGN = `PW campaign ${RUN}`;
const BODY = { gender: 'female', age: 40, heightCm: 160, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' };
let admin: Page;
let free: Page;
let premium: Page;
let year: Page;
let adminPassword = '';
let freePlan = '';
let premiumPlan = '';

async function signIn(page: Page, email: string, pw: string, landing: RegExp) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/**
 * Health profile through the API (the profile form has its own tests); upper limits need age and sex.
 * A request context of its own: signing in on the page's context would leave a session cookie and /login would redirect.
 */
async function healthProfile(api: APIRequestContext, email: string, pw: string) {
  const login = await api.post('/api/v1/auth/login', { data: { email, password: pw } });
  expect(login.status()).toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };
  const put = await api.put('/api/v1/me/health-profile', { data: BODY, headers: { authorization: `Bearer ${accessToken}` } });
  expect(put.status()).toBe(200);
}

/**
 * A step-up stays valid for a few minutes, so only the first change asks for the password: answer the prompt
 * when it appears, otherwise go on once the change shows (done).
 */
async function stepUpIfAsked(page: Page, done: Locator): Promise<boolean> {
  const dialog = page.getByRole('dialog', { name: 'Confirm your password' });
  await expect(dialog.or(done).first()).toBeVisible();
  if (!(await dialog.isVisible())) return false;
  await confirmStepUp(page, adminPassword);
  return true;
}

async function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.beforeAll(async ({ browser, playwright }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPassword = fixture<{ password: string }>('admin', ADMIN).password;
  const freePassword = fixture<{ password: string }>('user', FREE).password;
  const premiumPassword = fixture<{ password: string }>('user', PREMIUM).password;
  fixture('premium', PREMIUM);
  // Ch.164: a 12-month account beside the monthly one.
  const yearPassword = fixture<{ password: string }>('user', YEAR).password;
  fixture('premium', YEAR, 'year');
  freePlan = fixture<{ planId: string }>('user-plan', FREE).planId;
  premiumPlan = fixture<{ planId: string }>('user-plan', PREMIUM).planId;
  admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  free = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  premium = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  year = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  for (const page of [admin, free, premium, year]) watch(page, issues);
  const api = await playwright.request.newContext({ baseURL: process.env.WEB_BASE ?? 'http://127.0.0.1:5173' });
  await healthProfile(api, FREE, freePassword);
  await healthProfile(api, PREMIUM, premiumPassword);
  await healthProfile(api, YEAR, yearPassword);
  await api.dispose();
  await signIn(admin, ADMIN, adminPassword, /\/admin$/);
  await signIn(free, FREE, freePassword, /\/recommendations$/);
  await signIn(premium, PREMIUM, premiumPassword, /\/recommendations$/);
  await signIn(year, YEAR, yearPassword, /\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  for (const page of [admin, free, premium, year]) await page?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('Free (ch163): always on, no switch in Account or under the plan; trang Ưu đãi chỉ cho Premium', async () => {
  await free.goto('/account');
  const card = free.locator('#sponsored');
  await expect(card).toHaveAttribute('data-sponsored-settings', 'free');
  await expect(card).toContainText('cannot be turned off');
  await expect(card.getByRole('checkbox')).toHaveCount(0);
  await expect(card.getByRole('link', { name: 'Premium meal plans have no sponsored products' })).toHaveAttribute('href', '/pricing');
  // The route that turned it off is gone (404, Backend admin.e2e-spec).
  facts.set('noSwitch', { checkboxes: await card.getByRole('checkbox').count() });
  await free.goto(`/meal-plans/${freePlan}`);
  await expect(free.locator('[data-sponsored-block]')).toBeVisible();
  await expect(free.locator('[data-sponsored-block]').getByText('Turn sponsored suggestions off')).toHaveCount(0);
  await free.goto('/offers');
  await expect(free.locator('[data-offers-status="free"]')).toBeVisible();
  // Ch.162: no Offers link in the bar for Free (Pricing is there instead).
  await expect(free.locator('[data-nav-offers]')).toHaveCount(0);
});

test('Free (bật sẵn): tối đa 3 sản phẩm có nhãn, lý do theo thực đơn, chi tiết khi bấm', async () => {
  await free.goto(`/meal-plans/${freePlan}`);
  const block = free.locator('[data-sponsored-block]');
  await expect(block.getByRole('heading', { name: 'Sponsored products that may suit this plan' })).toBeVisible();
  const items = block.locator('[data-sponsored-product]');
  const n = await items.count();
  const kinds = await items.evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
  facts.set('planBlock', { items: n, kinds, names: await items.locator('strong').allTextContents() });
  expect(n).toBeGreaterThanOrEqual(1);
  expect(n).toBeLessThanOrEqual(3);
  expect(kinds.filter((k) => k === 'supplement').length).toBeLessThanOrEqual(1);
  // Ch.161 (user request): right under the days, before the feedback box.
  const order = await block.evaluate((el) => {
    const lastDay = [...document.querySelectorAll('.day-panel')].at(-1)!;
    const feedback = document.querySelector('[data-plan-feedback]');
    return {
      afterDays: Boolean(lastDay.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
      beforeFeedback: feedback ? Boolean(el.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
      nextIsDay: el.previousElementSibling?.classList.contains('day-panel') ?? false,
    };
  });
  facts.set('planBlockOrder', order);
  expect(order).toEqual({ afterDays: true, beforeFeedback: true, nextIsDay: true });
  const first = items.first();
  await expect(first.locator('.pill')).toHaveText('Sponsored');
  await expect(first).toContainText("The plan's estimate is below this need on at least one day.");
  await expect(first.locator('[data-sample]')).toHaveText('Sample');
  await expect(block.locator('[data-sample-note]')).toContainText('were made for this project');
  await first.getByRole('button', { name: 'Details' }).click();
  await expect(first.locator('[data-sponsored-details]')).toBeVisible();
  await expect(first.getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true');
  await block.scrollIntoViewIfNeeded();
  await shot(free, 'ch138_plan_block_1280');
  await block.getByRole('link', { name: 'Premium meal plans have no sponsored products' }).click();
  await expect(free).toHaveURL(/\/pricing$/);
});

test('Premium: không có khối dưới thực đơn, tự mở trang Ưu đãi', async () => {
  await premium.goto('/account');
  const card = premium.locator('#sponsored');
  await expect(card).toContainText('Premium: meal plans never show sponsored products.');
  await premium.goto(`/meal-plans/${premiumPlan}`);
  await expect(premium.locator('[data-plan-feedback]')).toBeVisible();
  await expect(premium.locator('[data-sponsored-block]')).toHaveCount(0);
  // Ch.162 (user request): its own link in the bar, where Free accounts see Pricing.
  const navOffers = premium.locator('header nav [data-nav-offers]');
  await expect(navOffers).toHaveText('Offers');
  await expect(premium.locator('header nav').getByRole('link', { name: 'Pricing' })).toHaveCount(0);
  await navOffers.click();
  await expect(premium).toHaveURL(/\/offers$/);
  await expect(navOffers).toHaveAttribute('aria-current', 'page');
  facts.set('navOffers', { text: await navOffers.textContent(), current: await navOffers.getAttribute('aria-current') });
  await premium.goto('/account');
  await premium.locator('#sponsored').getByRole('link', { name: 'Open offers from sponsors' }).click();
  await expect(premium).toHaveURL(/\/offers$/);
  await expect(premium.getByRole('heading', { level: 1 })).toHaveText('Offers from sponsors');
  const items = premium.locator('[data-offers-status="shown"] [data-sponsored-product]');
  await expect(items.first()).toBeVisible();
  const supplements = premium.locator('[data-offers-status="shown"] [data-kind="supplement"]');
  const leftOut = premium.getByText(/products were left out by the allergy/);
  facts.set('offers', {
    items: await items.count(), supplements: await supplements.count(),
    leftOutText: (await leftOut.count()) ? (await leftOut.textContent())?.trim() : null,
  });
  if (await supplements.count()) {
    await expect(supplements.first().locator('[data-supplement-note]')).toContainText('This product is not a medicine');
  }
  await items.first().getByRole('button', { name: 'Details' }).click();
  await expect(items.first().locator('[data-sponsored-details]')).toBeVisible();
  await shot(premium, 'ch138_offers_1280');
});

test('ch164: gói tháng thấy mã thường, gói năm thấy mã sâu và giá thấp hơn; cùng sản phẩm, cùng thứ tự', async () => {
  const read = async (page: Page) => {
    const reply = page.waitForResponse((r) => r.url().endsWith('/api/v1/sponsored/offers'));
    await page.goto('/offers');
    const body = await (await reply).json() as { items: Array<Record<string, unknown>> };
    await expect(page.locator('[data-offers-status="shown"] [data-sponsored-product]').first()).toBeVisible();
    return body.items;
  };
  const monthly = await read(premium);
  const yearly = await read(year);
  expect(yearly.map((i) => i.productId)).toEqual(monthly.map((i) => i.productId));
  const both = monthly.map((m, i) => ({ m, y: yearly[i] })).filter(({ y }) => y.couponForYear === true);
  // The sample campaigns of migration 20261230090000_year_coupons.
  expect(both.length).toBeGreaterThan(0);
  const sent = JSON.stringify(monthly);
  for (const { m, y } of both) {
    expect(m.yearCouponExists).toBe(true);
    expect(sent).not.toContain(String(y.couponCode));
    if (m.priceWithCouponVnd !== null) expect(Number(y.priceWithCouponVnd)).toBeLessThan(Number(m.priceWithCouponVnd));
  }
  await expect(premium.locator('[data-year-coupons]').getByRole('link')).toHaveAttribute('href', '/pricing');
  await expect(premium.locator('[data-coupon="year"]')).toHaveCount(0);
  await expect(year.locator('[data-year-coupons]')).toHaveCount(0);
  await expect(year.locator('[data-coupon="year"]').first()).toContainText('12-month plan');
  await expect(year.locator('[data-price-with-coupon]').first()).toContainText('with the code');
  facts.set('coupons', {
    items: monthly.length, withYearCoupon: both.length, codeLeaks: 0,
    example: { price: both[0].m.priceVnd, month: both[0].m.priceWithCouponVnd, year: both[0].y.priceWithCouponVnd },
  });
  for (const [page, percent] of [[premium, 5], [year, 20]] as const) {
    await page.goto('/account');
    await expect(page.locator('[data-my-offers]')).toContainText(`up to ${percent}% off`);
  }
  await year.goto('/offers');
  await expect(year.locator('[data-coupon="year"]').first()).toBeVisible();
  await year.setViewportSize({ width: 390, height: 844 });
  expect(await overflow(year)).toBe(0);
  await year.goto('/pricing');
  await expect(year.locator('[data-price-plan="premium_year"]')).toContainText('Up to 20% off products from sponsors');
  await expect(year.locator('[data-price-plan="premium_month"]')).toContainText('Up to 5% off products from sponsors');
  expect(await overflow(year)).toBe(0);
});

test('quản trị viên: lượt xem/bấm, thêm nhà tài trợ, sản phẩm, chiến dịch (step-up), dừng và tắt', async () => {
  test.setTimeout(150_000);
  await admin.goto('/admin');
  // Ch.145: through the Money group of the Admin menu.
  await admin.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Money' }).click();
  await admin.getByRole('navigation', { name: 'Money pages' }).getByRole('link', { name: 'Sponsored products' }).click();
  await expect(admin).toHaveURL(/\/admin\/sponsored$/);
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('Sponsored products');
  const stats = admin.locator('[data-sponsor-stats]');
  await expect(stats).toContainText(/\d+ views, \d+ clicks/);
  const statsText = (await stats.locator('p').first().textContent())?.trim() ?? '';
  facts.set('statsText', statsText);
  const [, views, clicks] = /([\d,]+) views, ([\d,]+) clicks/.exec(statsText) ?? [];
  expect(Number(views.replace(/,/g, ''))).toBeGreaterThanOrEqual(1);
  expect(Number(clicks.replace(/,/g, ''))).toBeGreaterThanOrEqual(1);

  // Ch.142: each form opens from its button; pictures are uploaded with the record.
  await admin.getByRole('button', { name: 'New sponsor' }).click();
  const sponsorForm = admin.locator('[data-sponsor-form]');
  await sponsorForm.getByLabel('Name', { exact: true }).fill(SPONSOR);
  await sponsorForm.getByLabel('Website, for readers to learn more').fill('https://example.com/playwright');
  await sponsorForm.getByLabel('Contact email').fill('sales@example.com');
  await sponsorForm.getByLabel('Logo (optional)').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await sponsorForm.getByLabel('Reason for the audit log').fill('Playwright sponsored run');
  await sponsorForm.getByRole('button', { name: 'Add sponsor' }).click();
  const sponsorRow = admin.locator('[data-sponsor]', { hasText: SPONSOR });
  const asked = [await stepUpIfAsked(admin, sponsorRow)];
  await expect(sponsorRow).toContainText('On');
  await expect(sponsorRow).not.toContainText('(sample data)');
  await expect(sponsorRow.getByRole('link', { name: 'https://example.com/playwright' })).toHaveAttribute('rel', /sponsored/);
  await expect(sponsorRow).toContainText('Contact: sales@example.com');
  const logo = sponsorRow.locator('img.sp-thumb');
  await expect(logo).toBeVisible();
  facts.set('logoLoaded', await logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0));

  await admin.getByRole('button', { name: 'New product' }).click();
  const productForm = admin.locator('[data-product-form]');
  await productForm.getByRole('combobox', { name: 'Sponsor', exact: true }).selectOption({ label: SPONSOR });
  await productForm.getByLabel('Name', { exact: true }).fill(PRODUCT);
  await productForm.getByLabel('Reference price (VND, optional)').fill('25000');
  await productForm.getByLabel('Product picture (optional)').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: PNG });
  await productForm.getByLabel('Kind').selectOption('food');
  await productForm.getByLabel('USDA side food it is (its amounts are used)').selectOption('tofu');
  await productForm.getByLabel('Reason for the audit log').fill('Playwright sponsored run');
  await productForm.getByRole('button', { name: 'Add product' }).click();
  const productRow = admin.locator('[data-sponsored-product-row]', { hasText: PRODUCT });
  asked.push(await stepUpIfAsked(admin, productRow));
  await expect(productRow).toContainText('On');
  facts.set('productAmounts', (await productRow.locator('[data-amounts]').textContent())?.trim());
  await expect(productRow).toContainText('Reference price 25,000 VND');
  facts.set('productImageLoaded', await productRow.locator('img.sp-thumb')
    .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0));

  await admin.getByRole('button', { name: 'New campaign' }).click();
  const campaignForm = admin.locator('[data-campaign-form]');
  const today = new Date().toISOString().slice(0, 10);
  await campaignForm.getByRole('combobox', { name: 'Sponsor', exact: true }).selectOption({ label: SPONSOR });
  await campaignForm.getByLabel('Name', { exact: true }).fill(CAMPAIGN);
  await campaignForm.getByLabel('Headline (shown to people)').fill('Playwright headline');
  await campaignForm.getByLabel('Coupon code (optional)').fill('PW10');
  await campaignForm.getByLabel('What the coupon gives').fill('10% off');
  await campaignForm.getByLabel('Percent off with this coupon').fill('10');
  // Ch.164: not deeper is refused, then corrected.
  await campaignForm.getByLabel('Deeper code for the 12-month plan (optional)').fill('PWYEAR30');
  await campaignForm.getByLabel('What the deeper code gives').fill('30% off');
  await campaignForm.getByLabel('Percent off with the deeper code').fill('10');
  await campaignForm.getByLabel('First day').fill(today);
  await campaignForm.getByLabel('Last day').fill('2027-12-31');
  await campaignForm.getByLabel('Estimated commission per click (VND)').fill('500');
  await campaignForm.getByLabel(PRODUCT).check();
  await campaignForm.getByLabel('Reason for the audit log').fill('Playwright sponsored run');
  await campaignForm.getByRole('button', { name: 'Add campaign' }).click();
  const campaignRow = admin.locator('[data-campaign]', { hasText: CAMPAIGN });
  await expect(campaignForm).toContainText('The 12-month coupon needs a higher percentage than the ordinary coupon');
  await campaignForm.getByLabel('Percent off with the deeper code').fill('30');
  await campaignForm.getByRole('button', { name: 'Add campaign' }).click();
  asked.push(await stepUpIfAsked(admin, campaignRow));
  await expect(campaignRow).toContainText('1 products');
  await expect(campaignRow.locator('[data-coupon]')).toHaveText('Coupon PW10: 10% off');
  await expect(campaignRow.locator('[data-year-coupon]')).toHaveText('12-month plan only, PWYEAR30: 30% off');
  facts.set('campaignState', (await campaignRow.locator('.pill').textContent())?.trim());

  // Ch.165: an administrator changes the percentage; the plain text of the coupon follows.
  await campaignRow.getByRole('button', { name: 'Edit' }).click();
  await campaignRow.getByLabel('Percent off with the deeper code').fill('40');
  await expect(campaignRow.getByLabel('What the deeper code gives')).toHaveValue('40% off');
  await campaignRow.getByLabel('Reason for the audit log').fill('Playwright sponsored run');
  await campaignRow.getByRole('button', { name: 'Edit' }).click();
  const edited = campaignRow.locator('[data-year-coupon]', { hasText: 'PWYEAR30: 40% off' });
  asked.push(await stepUpIfAsked(admin, edited));
  await expect(edited).toBeVisible();
  facts.set('percentEdited', (await edited.textContent())?.trim());

  await campaignRow.getByRole('button', { name: 'Stop campaign' }).click();
  await campaignRow.getByLabel('Reason for the audit log').fill('Playwright sponsored run');
  await campaignRow.getByRole('button', { name: 'Stop campaign' }).click();
  const stopped = campaignRow.locator('.pill', { hasText: /^Stopped$/ });
  asked.push(await stepUpIfAsked(admin, stopped));
  await expect(campaignRow.getByRole('button', { name: 'Stop campaign' })).toHaveCount(0);
  facts.set('campaignStateAfterStop', (await campaignRow.locator('.pill').textContent())?.trim());

  await productRow.getByRole('button', { name: 'Turn off' }).click();
  await productRow.getByLabel('Reason for the audit log').fill('Playwright sponsored run');
  await productRow.getByRole('button', { name: 'Turn off' }).click();
  const off = productRow.locator('.pill', { hasText: /^Off$/ });
  asked.push(await stepUpIfAsked(admin, off));
  await expect(off).toBeVisible();
  facts.set('stepUpAsked', asked);
  // Only the first change of the run may ask; a step-up that is never asked would be a fault.
  expect(asked[0]).toBe(true);
});

test('tiếng Việt và màn hình điện thoại 390 px: không tràn ngang', async () => {
  for (const page of [free, premium, admin]) await page.setViewportSize({ width: 390, height: 844 });
  await free.goto('/account');
  await free.getByRole('button', { name: 'Tiếng Việt' }).click();
  await expect(free.locator('#sponsored h2')).not.toHaveText('Sponsored suggestions');
  facts.set('vietnameseHeading', (await free.locator('#sponsored h2').textContent())?.trim());
  const sizes: Record<string, number> = { account: await overflow(free) };
  await free.goto(`/meal-plans/${freePlan}`);
  await expect(free.locator('[data-sponsored-block]')).toBeVisible();
  sizes.planBlock = await overflow(free);
  await premium.goto('/offers');
  await expect(premium.locator('[data-offers-status="shown"]')).toBeVisible();
  sizes.offers = await overflow(premium);
  await admin.goto('/admin/sponsored');
  await expect(admin.locator('[data-sponsor-stats]')).toBeVisible();
  sizes.adminSponsored = await overflow(admin);
  facts.set('overflow390', sizes);
  expect(sizes).toEqual({ account: 0, planBlock: 0, offers: 0, adminSponsored: 0 });
});
