/**
 * Chapter 131 on the real UI: a person reports a problem with a recipe, an
 * administrator hides the recipe while resolving the report (password +
 * reason), the person sees the outcome and the reply, the recipe page and the
 * search show it is hidden, and the administrator shows it again. Search needs
 * the ML service.
 */
import { expect, Page, test } from '@playwright/test';
import { adminEmail, confirmStepUp, Facts, fixture, newIssues, RUN, userEmail, watch } from './support';
import { tidyRecipeName } from '../src/recipeName';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_reports');
const issues = newIssues();
const ADMIN = adminEmail('reports');
const USER = userEmail('reports');
const MESSAGE = 'Step 2 uses butter but the list leaves it out.';
const REPLY = 'Thank you, the recipe is hidden.';

let admin: Page;
let user: Page;
let adminPw = '';
let recipe = { id: 0, name: '' };

async function signIn(page: Page, email: string, pw: string, landing: RegExp) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}
const reportBox = (p: Page) => p.locator('.recipe-report');

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  const userPw = fixture<{ password: string }>('user', USER).password;
  admin = await (await browser.newContext()).newPage();
  user = await (await browser.newContext()).newPage();
  watch(admin, issues);
  watch(user, issues);
  await signIn(admin, ADMIN, adminPw, /\/admin$/);
  await signIn(user, USER, userPw, /\/recommendations$/);
  const found = await (await user.request.get('/api/v1/recipes?q=omelette&limit=1')).json();
  recipe = { id: found.items[0].id, name: found.items[0].name };
});

test.afterAll(async () => {
  facts.set('recipeId', recipe.id);
  facts.set('issues', issues);
  await admin?.context().close();
  await user?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('người dùng báo lỗi món, thấy báo cáo đang chờ', async () => {
  await user.goto(`/recipes/${recipe.id}`);
  await reportBox(user).getByRole('button', { name: 'Report a problem' }).click();
  await reportBox(user).getByRole('radio', { name: 'Something else' }).check();
  // "Something else" needs details: the browser stops the empty form.
  await reportBox(user).getByRole('button', { name: 'Send report' }).click();
  await expect(reportBox(user).getByRole('button', { name: 'Send report' })).toBeVisible();
  await reportBox(user).getByRole('radio', { name: 'Ingredients are wrong or missing' }).check();
  await reportBox(user).getByLabel('Details (optional)').fill(MESSAGE);
  await reportBox(user).getByRole('button', { name: 'Send report' }).click();
  await expect(reportBox(user)).toContainText('You reported this recipe on');
  await expect(reportBox(user)).toContainText('Waiting for an administrator');

  await user.goto('/reports');
  const row = user.locator('[data-report]');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(tidyRecipeName(recipe.name));
  await expect(row).toContainText(MESSAGE);
  await expect(row).toContainText('Waiting for an administrator');
});

test('Admin ẩn món khi xử lý báo cáo (mật khẩu + lý do)', async () => {
  await admin.goto('/admin');
  await expect(admin.getByRole('heading', { name: 'Recipe reports' })).toBeVisible();
  await expect(admin.locator('main')).toContainText('1 report is waiting.');
  await admin.getByRole('link', { name: 'Open recipe reports' }).click();
  const card = admin.locator('[data-admin-report]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('From an account');
  await expect(card).not.toContainText(USER);
  await card.getByRole('button', { name: 'Review' }).click();
  // Hiding is never ticked for the administrator.
  await expect(card.getByRole('checkbox', { name: 'Hide the recipe' })).not.toBeChecked();
  await card.getByRole('checkbox', { name: 'Hide the recipe' }).check();
  await card.getByLabel('Reply to the person who reported it (optional)').fill(REPLY);
  await card.getByLabel('Reason for the audit log').fill('Ingredient list is incomplete');
  await card.getByRole('button', { name: 'Save outcome' }).click();
  await confirmStepUp(admin, adminPw);
  await expect(admin.getByText('No report is waiting.')).toBeVisible();
  const hiddenRow = admin.locator('table tr', { hasText: tidyRecipeName(recipe.name) });
  await expect(hiddenRow).toContainText('Ingredient list is incomplete');
});

test('người dùng thấy kết quả + trả lời, trang món ghi đã ẩn, tìm kiếm không còn món', async () => {
  await user.goto('/reports');
  const row = user.locator('[data-report]');
  await expect(row).toContainText('Resolved');
  await expect(row).toContainText(REPLY);
  await expect(row).toContainText('The recipe was hidden from search');

  await user.goto(`/recipes/${recipe.id}`);
  await expect(user.locator('[data-hidden-recipe]')).toBeVisible();
  const search = await (await user.request.get('/api/v1/recipes?q=omelette&limit=50')).json();
  expect(search.items.map((r: { id: number }) => r.id)).not.toContain(recipe.id);
});

test('Admin hiện lại món: trang món hết ghi chú', async () => {
  await admin.goto('/admin/reports');
  const hiddenRow = admin.locator('table tr', { hasText: tidyRecipeName(recipe.name) });
  await hiddenRow.getByRole('button', { name: 'Show again' }).click();
  await hiddenRow.getByLabel('Reason for showing it again').fill('Checked again');
  await hiddenRow.getByRole('button', { name: 'Show again' }).click();
  // The page was loaded again, so the earlier password confirmation is gone (kept in memory only).
  await confirmStepUp(admin, adminPw);
  await expect(admin.getByText('No recipe is hidden.')).toBeVisible();

  await user.goto(`/recipes/${recipe.id}`);
  // The report is closed, so the recipe can be reported again.
  await expect(reportBox(user).getByRole('button', { name: 'Report a problem' })).toBeVisible();
  await expect(user.locator('[data-hidden-recipe]')).toHaveCount(0);
  const search = await (await user.request.get('/api/v1/recipes?q=omelette&limit=50')).json();
  expect(search.items.map((r: { id: number }) => r.id)).toContain(recipe.id);
  expect(issues.serverErrors).toEqual([]);
  expect(issues.pageErrors).toEqual([]);
});
