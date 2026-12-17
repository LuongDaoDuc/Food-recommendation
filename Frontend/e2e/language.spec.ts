/**
 * Ch.95: switching the interface between English and Vietnamese on the real
 * Backend. Creates no account. Needs no ML:
 *   UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-language --no-deps
 */
import { expect, test } from '@playwright/test';
import { Facts, newIssues, shot, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts(process.env.UI_LANGUAGE_FACTS ?? 'ui_language_ch95');
const issues = newIssues();
const checks: Array<Record<string, unknown>> = [];

test.afterAll(() => {
  facts.set('checks', checks);
  facts.set('issues', issues);
  facts.save();
});

test('the switch translates the page, is remembered, and fits a phone screen', async ({ page }) => {
  watch(page, issues);
  await page.goto('/');
  const h1 = page.getByRole('heading', { level: 1 });
  await expect(h1).toHaveText('Meal plans that hit your calorie and macro targets');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.getByRole('button', { name: 'Tiếng Việt' }).click();
  await expect(h1).toHaveText('Thực đơn đúng mức calo và dinh dưỡng bạn cần');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await expect(page.getByRole('link', { name: 'Món ăn', exact: true })).toBeVisible();
  checks.push({ check: 'switch to Vietnamese', h1: await h1.textContent() });

  await page.reload();
  await expect(h1).toHaveText('Thực đơn đúng mức calo và dinh dưỡng bạn cần');
  checks.push({ check: 'kept after reload', lang: await page.locator('html').getAttribute('lang') });

  // Vietnamese words are longer: the bar must still fit a 360 px screen.
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    checks.push({ check: 'no horizontal overflow', width, overflowPx: overflow });
    expect(overflow).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot(page, 'ch95_home_vi');
});

test('errors are worded in Vietnamese, and e-mail requests carry the language', async ({ page }) => {
  watch(page, issues);
  await page.goto('/login');
  // A new browser context: nothing is remembered yet, so the page starts in English.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
  await page.getByRole('button', { name: 'Tiếng Việt' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập');
  // An address that has no account: the Backend answers 401, nothing is stored.
  await page.locator('input[type=email]').fill('nobody.language.check@example.com');
  await page.getByLabel('Mật khẩu', { exact: true }).fill('not-the-password-1!');
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('alert')).toHaveText('Email hoặc mật khẩu không đúng, hoặc tài khoản đang bị khóa.');
  checks.push({ check: 'login error in Vietnamese', shown: await page.getByRole('alert').textContent() });

  // Forgot password for an address without an account: same 202 for every address, nothing is sent.
  await page.goto('/forgot-password');
  await page.locator('input[type=email]').fill('nobody.language.check@example.com');
  const [request, response] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/auth/forgot-password')),
    page.waitForResponse((r) => r.url().endsWith('/auth/forgot-password')),
    page.getByRole('button', { name: 'Gửi liên kết đặt lại' }).click(),
  ]);
  const body = request.postDataJSON() as { language?: string };
  checks.push({ check: 'forgot-password request', language: body.language, status: response.status() });
  expect(body.language).toBe('vi');
  expect(response.status()).toBe(202);
  await expect(page.locator('p.ok')).toContainText('Liên kết có hiệu lực 30 phút.');

  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forgot password');
  checks.push({ check: 'back to English', h1: await page.getByRole('heading', { level: 1 }).textContent() });
  expect(issues.pageErrors).toEqual([]);
});
