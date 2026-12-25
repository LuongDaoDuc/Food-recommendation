/**
 * Chapters 136-137 on the real UI: Free and Premium, paying through the VNPay SANDBOX and the administrators' side.
 * An administrator adds a discount code (step-up); an account sees Free and its monthly count, applies the code,
 * pays on the real VNPay sandbox page with the public NCB test card, comes back to /account/payment-result and is
 * Premium; the administrator sees revenue and the payment and asks VNPay for a refund. Needs no ML; needs the VNPay
 * sandbox settings in Backend/.env (the Backend reads them; the test does not).
 *
 * VNPAY_RETURN_URL points at http://localhost:5173 while the tests use http://127.0.0.1:5173 (another origin, so
 * another cookie jar): the test sends the browser on to 127.0.0.1 with the same query, as a person on localhost
 * would simply stay on localhost.
 * Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-premium --no-deps
 */
import { expect, Page, test } from '@playwright/test';
import { adminEmail, confirmStepUp, Facts, fixture, newIssues, RUN, shot, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_premium');
const issues = newIssues();
const ADMIN = adminEmail('premium');
const USER = userEmail('premium');
const CODE = `PW${RUN.toUpperCase()}`.slice(0, 32);
const CARD = { number: '9704198526191432198', name: 'NGUYEN VAN A', date: '07/15', otp: '123456' };
let admin: Page;
let user: Page;
let adminPassword = '';

async function signIn(page: Page, email: string, pw: string, landing: RegExp) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/** No horizontal page scroll at this width. */
async function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPassword = fixture<{ password: string }>('admin', ADMIN).password;
  const userPassword = fixture<{ password: string }>('user', USER).password;
  admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  user = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  watch(admin, issues);
  watch(user, issues);
  await signIn(admin, ADMIN, adminPassword, /\/admin$/);
  await signIn(user, USER, userPassword, /\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await admin?.context().close();
  await user?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('quản trị viên thêm mã giảm giá 20 % (step-up), trang có doanh thu và giao dịch', async () => {
  await admin.goto('/admin/plans');
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('Plans and prices');
  await expect(admin.getByRole('heading', { name: 'Revenue' })).toBeVisible();
  await expect(admin.getByRole('heading', { name: 'Payments' })).toBeVisible();
  const form = admin.locator('[data-discount-form]');
  await form.getByLabel('Code (4–32 letters or digits)').fill(CODE.toLowerCase());
  await form.getByLabel('Discount (%)').fill('20');
  await form.getByLabel('Reason for the audit log').fill('Playwright premium run');
  await form.getByRole('button', { name: 'Add code' }).click();
  await confirmStepUp(admin, adminPassword);
  await expect(admin.locator(`[data-discount-code="${CODE}"]`)).toContainText('20 % off');
});

test('tài khoản Free: thẻ gói, số thực đơn tháng này, dòng dưới nút lập thực đơn', async () => {
  await user.goto('/account');
  const card = user.locator('#service-plan');
  await expect(card).toHaveAttribute('data-service-plan', 'free');
  await expect(card).toContainText('0 of 4 meal plans made this month');
  await expect(card.locator('[data-buy-premium]')).toBeVisible();
  await user.goto('/meal-plans');
  await expect(user.locator('[data-plan-allowance="free"]')).toContainText('0 of 4 meal plans made this month.');
});

test('ch.140: tài khoản Free có Bảng giá và "Upgrade to Premium" trong menu tài khoản, dẫn tới phần mua; Admin không có', async () => {
  await user.goto('/recipes');
  await expect(user.getByRole('navigation').getByRole('link', { name: 'Pricing' })).toBeVisible();
  await user.locator('header .who').getByRole('button', { name: 'Account menu' }).click();
  await user.locator('#account-menu-panel').getByRole('link', { name: 'Upgrade to Premium' }).click();
  await expect(user).toHaveURL(/\/pricing$/);
  await expect(user.locator('[data-price-plan]')).toHaveCount(3);
  await expect(user.locator('[data-price-plan="free"]')).toContainText('Your plan');
  const prices = await user.locator('[data-price-plan] .price').allTextContents();
  facts.set('pricingCards', prices);
  await user.locator('[data-price-plan="premium_year"]').getByRole('link', { name: 'Upgrade to Premium' }).click();
  await expect(user).toHaveURL(/\/account#service-plan$/);
  await expect(user.locator('#service-plan')).toBeInViewport();
  await admin.goto('/pricing');
  await expect(admin).toHaveURL(/\/admin$/);
  await expect(admin.getByRole('navigation').getByRole('link', { name: 'Pricing' })).toHaveCount(0);
});

test('áp mã, trả tiền trên trang VNPay sandbox bằng thẻ thử, quay về thì thành Premium', async () => {
  test.setTimeout(180_000);
  await user.goto('/account');
  const buy = user.locator('[data-buy-premium]');
  await buy.getByLabel(/Premium, 1 month/).check();
  await buy.getByLabel('Discount code (optional)').fill(CODE.toLowerCase());
  await buy.getByRole('button', { name: 'Apply code' }).click();
  await expect(buy.locator('[data-quote]')).toHaveText('20 % off: you pay 39,200 VND instead of 49,000 VND.');
  // The return URL is on localhost: carry on to 127.0.0.1 with the same query (see the header).
  await user.route((url) => url.hostname === 'localhost' && url.port === '5173', async (route) => {
    const target = new URL(route.request().url());
    target.hostname = '127.0.0.1';
    facts.set('returnQueryKeys', [...target.searchParams.keys()].sort());
    await route.fulfill({ status: 302, headers: { location: target.toString() } });
  });
  await buy.getByRole('button', { name: 'Pay with VNPay' }).click();
  await user.waitForURL(/sandbox\.vnpayment\.vn/, { timeout: 60_000 });
  facts.set('vnpayHost', new URL(user.url()).host);
  await user.getByText(/Thẻ nội địa và tài khoản ngân hàng|Domestic card/i).first().click();
  await user.locator('button#NCB').click();
  await user.locator('#card_number_mask').fill(CARD.number);
  await user.locator('#cardHolder').fill(CARD.name);
  await user.locator('#cardDate').fill(CARD.date);
  await user.locator('#btnContinue').click();
  await user.locator('#btnAgree').click();
  await user.locator('#otpvalue').fill(CARD.otp);
  // Exact names only: a substring match would also hit 'Hủy thanh toán' (cancel payment).
  await user.locator('#btnConfirm')
    .or(user.getByRole('button', { name: /^(Thanh toán|Confirm)$/ }))
    .first().click();
  await user.waitForURL(/127\.0\.0\.1:5173\/account\/payment-result\?/, { timeout: 60_000 });
  const result = user.locator('[data-payment-result]');
  await expect(result).toHaveAttribute('data-payment-result', 'paid', { timeout: 30_000 });
  await expect(result).toContainText('Payment received. Premium until');
  await expect(result).toContainText('39,200 VND');
  await shot(user, 'ch137_payment_result_1280');
  await user.getByRole('link', { name: 'Back to your account' }).click();
  const card = user.locator('#service-plan');
  await expect(card).toHaveAttribute('data-service-plan', 'premium');
  await expect(card.locator('[data-premium-until]')).toContainText('does not renew by itself');
  await expect(card.getByRole('button', { name: 'Stop renewal' })).toHaveCount(0);
  // Ch.173: open from the start, as this payment can be refunded.
  await expect(card.getByRole('link', { name: 'Ask for a refund' })).toBeVisible();
  await expect(card.locator('[data-payment="paid"]')).toContainText('Paid');
  await user.goto('/meal-plans');
  await expect(user.locator('[data-plan-allowance="premium"]')).toHaveText(
    'Premium: no monthly limit on meal plans. New plans avoid the dishes of your 5 latest plans.',
  ); // ch.145: Premium avoids the dishes of the 5 latest plans
});

test('quản trị viên thấy doanh thu và giao dịch, yêu cầu hoàn tiền qua VNPay', async () => {
  test.setTimeout(90_000);
  await admin.goto('/admin/plans');
  await expect(admin.locator('[data-revenue]')).toContainText('Paid');
  facts.set('revenueText', (await admin.locator('[data-revenue] p').first().textContent())?.trim());
  const row = admin.locator('[data-admin-payment="paid"]', { hasText: USER }).first();
  await expect(row).toContainText('VNPay transaction');
  await expect(row).toContainText(`Code ${CODE}.`);
  await row.getByRole('button', { name: 'Refund' }).click();
  // Ch.170: the unused part of the period is suggested (a payment made today has used one started day).
  await expect(row.locator('[data-refund-quote]')).toContainText(/^Used 1 of \d+ days/);
  facts.set('refundQuote', (await row.locator('[data-refund-quote]').textContent())?.trim());
  facts.set('refundAmount', await row.getByLabel('Amount to refund (VND)').inputValue());
  await row.getByLabel('Reason for the audit log').fill('Playwright refund');
  await row.getByRole('button', { name: 'Refund this amount' }).click();
  await confirmStepUp(admin, adminPassword);
  // The VNPay sandbox answered every refund with 99 in chapter 137: the payment stays paid and the error is shown.
  // A pending answer leaves the row 'refunding'; all three end states are accepted and recorded.
  const refused = row.getByText('VNPay did not refund this payment. Nothing was changed.');
  const refunded = admin.locator('[data-admin-payment="refunded"]', { hasText: USER });
  const refunding = admin.locator('[data-admin-payment="refunding"]', { hasText: USER });
  await expect(refused.or(refunded).or(refunding).first()).toBeVisible({ timeout: 30_000 });
  facts.set('refund', (await refunded.count()) > 0 ? 'refunded'
    : (await refunding.count()) > 0 ? 'refunding (in progress at VNPay)' : 'refused by the sandbox');
});

test('tiếng Việt và màn hình điện thoại 390 px: không tràn ngang', async () => {
  await user.goto('/account');
  await user.getByRole('button', { name: 'Tiếng Việt' }).click();
  for (const page of [user, admin]) await page.setViewportSize({ width: 390, height: 844 });
  const card = user.locator('#service-plan');
  await expect(card.locator('[data-premium-until]')).toContainText('Gói không tự gia hạn');
  facts.set('vietnamese', (await card.locator('[data-premium-until]').textContent())?.trim());
  const sizes: Record<string, number> = { account: await overflow(user) };
  await admin.goto('/admin/plans');
  await expect(admin.locator('[data-revenue]')).toBeVisible();
  sizes.adminPlans = await overflow(admin);
  facts.set('overflow390', sizes);
  expect(sizes).toEqual({ account: 0, adminPlans: 0 });
});
