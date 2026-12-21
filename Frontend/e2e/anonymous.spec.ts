import { expect, test } from '@playwright/test';
import { Facts, newIssues, shot, watch } from './support';

const facts = new Facts('ui_anonymous');
const issues = newIssues();

test.describe.configure({ mode: 'serial' });
test.afterAll(() => {
  facts.set('issues', issues);
  facts.save();
});

test('trang chủ hiển thị và có nút dùng thử', async ({ page }) => {
  watch(page, issues);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meal plans that hit your calorie and macro targets');
  await expect(page.getByRole('button', { name: /Try without an account/ })).toBeVisible();
  await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Recipes', 'Pricing']);
  await shot(page, '01_home_anonymous');
});

test('ch.140: trang chủ có khối giá, /pricing có Free và hai gói Premium, nút tạo tài khoản', async ({ page }) => {
  watch(page, issues);
  await page.goto('/');
  const home = page.locator('[data-home-prices]');
  await expect(home.locator('[data-price-plan]')).toHaveCount(3);
  await home.getByRole('link', { name: 'Compare the plans' }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plans and prices');
  // Ch.164: whole months saved, from the prices.
  await expect(page.locator('[data-price-plan="premium_year"]')).toContainText(/\d+ months free/);
  await expect(page.locator('[data-comparison]')).toBeVisible();
  facts.set('pricingPrices', await page.locator('[data-price-plan] .price').allTextContents());
  await page.locator('[data-price-plan="premium_month"]').getByRole('link', { name: 'Create account' }).click();
  // ch.144: the Premium card keeps the intent, so the first sign-in opens the Premium purchase.
  await expect(page).toHaveURL(/\/register\?next=premium$/);
});

for (const path of ['/meal-plans', '/recommendations', '/profile', '/account', '/admin']) {
  test(`trang cần phiên ${path} chuyển về /login`, async ({ page }) => {
    watch(page, issues);
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
}

test('tìm công thức và mở chi tiết (ML thật)', async ({ page }) => {
  watch(page, issues);
  await page.goto('/recipes');
  await page.getByPlaceholder(/Recipe name in English/).fill('chicken');
  await page.getByRole('button', { name: 'Search' }).click();
  const cards = page.locator('article.recipe');
  await expect(cards.first()).toBeVisible();
  facts.set('searchChickenResults', await cards.count());
  await shot(page, '02_recipes_search');

  const first = cards.first().getByRole('link');
  const name = (await first.textContent())?.trim();
  await first.click();
  await expect(page).toHaveURL(/\/recipes\/\d+$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name ?? '');
  await expect(page.getByText('to rate. Your ratings')).toBeVisible();
  await expect(page.locator('.rating')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Similar recipes' })).toBeVisible();
  await expect(page.locator('article.recipe').first()).toBeVisible();
  facts.set('similarResults', await page.locator('article.recipe').count());

  // Deep link straight into the SPA (Vite falls back to index.html).
  const url = page.url();
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name ?? '');
});

test('đường dẫn lạ hiện "Không tìm thấy trang"', async ({ page }) => {
  watch(page, issues);
  await page.goto('/khong-co-trang-nay');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('đăng nhập sai mật khẩu hiện lỗi, không lộ tài khoản có tồn tại hay không', async ({ page }) => {
  watch(page, issues);
  await page.goto('/login');
  await page.locator('input[type=email]').fill('demo.user.nobody@example.com');
  await page.locator('input[type=password]').fill('wrong-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('Incorrect email or password, or the account is locked.');
  facts.set('wrongLoginMessage', (await alert.textContent())?.trim());
  await expect(page).toHaveURL(/\/login$/);
});

test('đăng ký bị chặn ở trình duyệt khi hai mật khẩu khác nhau', async ({ page }) => {
  watch(page, issues);
  await page.goto('/register');
  await page.locator('input[type=email]').fill('demo.user.mismatch@example.com');
  const pw = page.locator('input[autocomplete="new-password"]');
  await pw.nth(0).fill('aaaaaa1!');
  await pw.nth(1).fill('bbbbbb2!');
  let registerCalls = 0;
  page.on('request', (r) => { if (r.url().includes('/auth/register')) registerCalls++; });
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByRole('alert')).toHaveText('The two passwords do not match.');
  facts.set('mismatchRegisterRequests', registerCalls);
  expect(registerCalls).toBe(0);
});
