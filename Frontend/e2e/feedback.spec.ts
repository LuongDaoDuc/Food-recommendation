/**
 * Chapter 134 on the real UI: a visitor sees the Guest/account comparison on
 * the home page (also at phone width, without page scroll); an account answers
 * "No" with reasons on its plan, sees the answer after a reload, in Vietnamese
 * too, changes it to "Yes" and removes it; an
 * administrator opens the feedback counts without any account named. The plan is
 * written by the fixture (needs no ML). The counting rules (5 accounts, the
 * hidden pair, CHECK, other accounts, data download) are covered by
 * Backend/scripts/ch134-live-check.ts.
 */
import { expect, Page, test } from '@playwright/test';
import { adminEmail, Facts, fixture, newIssues, RUN, shot, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_feedback');
const issues = newIssues();
const ADMIN = adminEmail('feedback');
const USER = userEmail('feedback');

let admin: Page;
let user: Page;
let planId = '';

async function signIn(page: Page, email: string, pw: string, landing: RegExp) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  const adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  const userPw = fixture<{ password: string }>('user', USER).password;
  planId = fixture<{ planId: string }>('user-plan', USER).planId;
  admin = await (await browser.newContext()).newPage();
  user = await (await browser.newContext()).newPage();
  for (const page of [admin, user]) watch(page, issues);
  await signIn(admin, ADMIN, adminPw, /\/admin$/);
  await signIn(user, USER, userPw, /\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  for (const page of [admin, user]) await page?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('khách thấy bảng so sánh Guest/tài khoản, kể cả ở bề rộng điện thoại', async ({ browser }) => {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    watch(page, issues);
    await page.goto('/');
    const table = page.locator('[data-comparison]');
    await expect(table.getByRole('heading', { name: 'Guest trial or account' })).toBeVisible();
    // Ch.145: 13 rows (Offers from sponsors added); the numbers of each tier come from GET /service-plans.
    await expect(table.locator('tbody tr')).toHaveCount(13);
    await expect(table.getByRole('row', { name: /Meal plans from your body metrics/ })).toContainText('Up to 3 days');
    await expect(table.getByRole('row', { name: /Meal plans from your body metrics/ })).toContainText('Up to 14 days (28 on the 12-month plan), no monthly limit');
    await table.scrollIntoViewIfNeeded();
    await shot(page, `ch134_comparison_${width}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    facts.set(`pageOverflow${width}`, overflow);
    expect(overflow).toBeLessThanOrEqual(0);
    await context.close();
  }
});

test('tài khoản trả lời "Không" kèm lý do, tải lại vẫn còn', async () => {
  await user.goto(`/meal-plans/${planId}`);
  const box = user.locator('[data-plan-feedback]');
  await expect(box.getByRole('heading', { name: 'Did this meal plan suit you?' })).toBeVisible();
  await box.getByRole('button', { name: 'No' }).click();
  await box.getByLabel('Too many similar dishes').check();
  await box.getByLabel('Hard to cook').check();
  await box.getByRole('button', { name: 'Save' }).click();
  const said = 'You said this plan did not suit you: hard to cook, too many similar dishes.';
  await expect(box).toContainText(said);
  await user.reload();
  await expect(user.locator('[data-plan-feedback]')).toContainText(said);
  await user.locator('[data-plan-feedback]').scrollIntoViewIfNeeded();
  await shot(user, 'ch134_feedback_saved');
});

test('tiếng Việt: câu trả lời hiện bản Việt', async () => {
  await user.getByRole('button', { name: 'Tiếng Việt' }).click();
  const box = user.locator('[data-plan-feedback]');
  await expect(box.getByRole('heading')).toHaveText('Thực đơn này có phù hợp với bạn không?');
  await expect(box).toContainText('Bạn đã trả lời: thực đơn này không phù hợp (khó nấu, nhiều món giống nhau).');
  await user.getByRole('button', { name: 'English' }).click();
  await expect(box.getByRole('heading')).toHaveText('Did this meal plan suit you?');
});

test('đổi thành "Có" rồi xóa câu trả lời', async () => {
  const box = user.locator('[data-plan-feedback]');
  await box.getByRole('button', { name: 'Change to “Yes”' }).click();
  await expect(box).toContainText('You said this plan suited you.');
  await box.getByRole('button', { name: 'Remove my answer' }).click();
  await expect(box.getByRole('button', { name: 'Yes' })).toBeVisible();
  await expect(box.getByRole('button', { name: 'No' })).toBeVisible();
});

test('quản trị viên mở trang nhận xét: chỉ số đếm, không tên tài khoản', async () => {
  await admin.goto('/admin');
  // Ch.145: through the Operations group of the Admin menu.
  await admin.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Operations' }).click();
  await admin.getByRole('navigation', { name: 'Operations pages' }).getByRole('link', { name: 'Meal plan feedback' }).click();
  await expect(admin).toHaveURL(/\/admin\/plan-feedback$/);
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('Meal plan feedback');
  const summary = admin.locator('[data-feedback-summary]');
  await expect(summary).toBeVisible();
  facts.set('adminSummary', await summary.textContent());
  await expect(admin.locator('main')).not.toContainText(USER);
});
