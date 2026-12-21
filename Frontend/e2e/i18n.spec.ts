/**
 * Ch.40, reworked in ch.55 (English UI): every error and plan note the web
 * shows is worded from the error `code` by the web's own dictionary
 * (src/errors.ts), and no Vietnamese text is left on screen.
 * Each case provokes a real error from the real Backend, captures the API
 * body ({code, message}) and the text on screen, and checks that the screen
 * shows the dictionary text for that code.
 */
import { expect, Page, Response, test } from '@playwright/test';
import { errorText, PLAN_NOTE_TEXT } from '../src/errors';
import { ApiError } from '../src/api/client';
import { Facts, fillBody, fixture, newIssues, RUN, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts(process.env.UI_I18N_FACTS ?? 'ui_i18n_ch55');
const issues = newIssues();
const cases: Array<Record<string, unknown>> = [];
const guestIds: string[] = [];
let page: Page;
const goalSelect = () => page.locator('label.field').filter({ has: page.locator('span', { hasText: /^Goal$/ }) }).locator('select');

/**
 * Letters only Vietnamese uses (đ, ă, ơ, ư, hook/dot-below/tilde tones, stacked
 * marks); none may reach the English UI. é, è, ê, â, ô… are left out: Food.com
 * recipe names such as "crème brûlée" use them.
 */
const VIETNAMESE = /[ảạăằắẳẵặầấẩẫậđẻẽẹềếểễệỉĩịỏọồốổỗộơờớởỡợủũụưừứửữựỳỷỹỵ]/i;

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext();
  page = await ctx.newPage();
  watch(page, issues);
});

test.afterAll(async () => {
  facts.set('cases', cases);
  facts.set('issues', issues);
  facts.set('cleanup', fixture('cleanup', RUN, ...guestIds));
  facts.save();
});

async function provoke(name: string, path: RegExp, action: () => Promise<unknown>) {
  const responseP = page.waitForResponse((r: Response) => path.test(new URL(r.url()).pathname) && r.status() >= 400);
  await action();
  const response = await responseP;
  const body = await response.json();
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  const shown = (await alert.textContent())?.trim() ?? '';
  const expected = errorText(new ApiError(response.status(), body.error.code, body.error.message, body.error.details));
  cases.push({
    case: name, status: response.status(), code: body.error.code, apiMessage: body.error.message,
    shown, matchesDictionary: shown === expected, equalsApiMessage: shown === body.error.message,
    vietnameseLetters: VIETNAMESE.test(shown),
  });
  expect(shown).toBe(expected);
  expect(VIETNAMESE.test(shown)).toBe(false);
  return body.error.code as string;
}

test('Đăng nhập sai → invalid_credentials', async () => {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(`demo.user.${RUN}.nobody@example.com`);
  await page.locator('input[type=password]').fill('wrong-password-123');
  const code = await provoke('login wrong password', /\/auth\/login$/, () =>
    page.getByRole('button', { name: 'Sign in' }).click());
  expect(code).toBe('invalid_credentials');
});

test('Mã xác minh sai định dạng → validation_failed, có tên trường', async () => {
  await page.goto('/verify-email');
  await page.getByLabel('Verification code').fill('abc');
  await page.getByLabel('Password you registered with').fill('x');
  const code = await provoke('verify malformed token', /\/auth\/verify-email$/, () =>
    page.getByRole('button', { name: 'Verify', exact: true }).click());
  expect(code).toBe('validation_failed');
});

test('Mã xác minh không tồn tại → invalid_verification_token', async () => {
  await page.goto('/verify-email');
  await page.getByLabel('Verification code').fill('A'.repeat(43));
  await page.getByLabel('Password you registered with').fill('x');
  const code = await provoke('verify unknown token', /\/auth\/verify-email$/, () =>
    page.getByRole('button', { name: 'Verify', exact: true }).click());
  expect(code).toBe('invalid_verification_token');
});

test('Mã đặt lại mật khẩu không tồn tại → invalid_reset_token', async () => {
  await page.goto('/reset-password');
  await page.getByLabel('Reset code').fill('B'.repeat(43));
  await page.getByLabel('New password').fill(`New-${RUN}-password-1`); // RUN (base 36) may have no digit; the policy needs one (ch.81)
  const code = await provoke('reset unknown token', /\/auth\/reset-password$/, () =>
    page.getByRole('button', { name: 'Set password' }).click());
  expect(code).toBe('invalid_reset_token');
});

// Since ch.103 the form greys out weight-loss goals for BMI < 18.5, so the page
// can no longer send this request; goal_not_allowed stays covered by the Backend e2e.
test('Khách: chỉ số BMI thiếu cân → mục tiêu giảm cân bị khóa trên form (ch.103)', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: /Try without an account/ }).click();
  await expect(page).toHaveURL(/\/meal-plans$/);
  const token = await page.evaluate(() => localStorage.getItem('frs_guest_token'));
  guestIds.push(token!.split('.')[0]);
  await fillBody(page);
  await page.getByLabel('Height (cm, 120–230)').fill('175');
  await page.getByLabel('Weight (kg, 30–300)').fill('45');
  await expect(goalSelect().locator('option[value="lose_weight"]')).toBeDisabled();
  await expect(goalSelect().locator('option[value="lose_weight_mild"]')).toBeDisabled();
  await expect(goalSelect().locator('option[value="maintain"]')).toBeEnabled();
});

test('Khách: mở thực đơn không tồn tại → meal_plan_not_found', async () => {
  const code = await provoke('open unknown meal plan', /\/meal-plans\/[0-9a-f-]{36}$/, () =>
    page.goto('/meal-plans/00000000-0000-4000-8000-000000000000'));
  expect(code).toBe('meal_plan_not_found');
});

test('Khách: ghi chú thực đơn lấy theo noteCodes, không còn chữ tiếng Việt trên trang', async () => {
  await page.goto('/meal-plans');
  await fillBody(page, '60');
  await goalSelect().selectOption('maintain');
  const created = page.waitForResponse((r) => /\/meal-plans$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  const body = await (await created).json();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/);
  // allTextContents() does not wait; the lazily loaded page may not have rendered yet (flaked once in ch.46).
  await expect(page.locator('ul.notes li')).toHaveCount(body.noteCodes.length);
  const shown = (await page.locator('ul.notes li').allTextContents()).map((t) => t.trim());
  // Recipe names come from Food.com (English); the rest of the page is UI text.
  // Ch.95: the language switch names each language in that language ("Tiếng Việt"); only it is exempt.
  const pageText = await page.locator('body').innerText();
  const switchWords = new Set((await page.locator('.lang-switch').innerText()).split(/\s+/));
  const vietnamese = [...new Set(pageText.split(/\s+/).filter((w) => VIETNAMESE.test(w) && !switchWords.has(w)))];
  facts.set('planNotes', { apiNoteCodes: body.noteCodes, apiNotes: body.notes, shown });
  facts.set('planPageVietnameseWords', vietnamese);
  // Ch.152: the not-medical-advice line comes first on the page, so the order may differ from the API.
  expect([...shown].sort()).toEqual(body.noteCodes.map((c: string) => PLAN_NOTE_TEXT[c]).sort());
  expect(vietnamese).toEqual([]);
});
