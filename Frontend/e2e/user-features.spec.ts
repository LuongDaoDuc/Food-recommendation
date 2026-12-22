/**
 * Ch.124-126 with the real ML, Backend and PostgreSQL, one demo account: save a
 * recipe and write a note, add it to a plan, keep dishes and rebuild the rest,
 * name the plan, stop suggesting a dish, use the plan again, the home overview
 * and the search by ingredients.
 */
import { BrowserContext, expect, Page, test } from '@playwright/test';
import { Facts, fillBody, fixture, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_user_features');
const issues = newIssues();
let context: BrowserContext;
let page: Page;
let planUrl = '';
const dishes = () => page.locator('article.day .meal-name a, article.day tbody a[href^="/recipes/"]');
const names = async () => [...new Set((await dishes().evaluateAll((all) => all.map((a) => a.getAttribute('href')))))];

test.beforeAll(async ({ browser }) => {
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 60_000);
  await new Promise((r) => setTimeout(r, wait));
  const email = userEmail('features');
  const pw = fixture<{ password: string }>('user', email).password;
  context = await browser.newContext();
  page = await context.newPage();
  watch(page, issues);
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await context?.close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('home: checklist first, then the plan of today', async () => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Getting started' })).toBeVisible();
  await page.goto('/profile');
  await fillBody(page);
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('heading', { name: /^Current targets/ })).toBeVisible();
  await page.goto('/meal-plans');
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/, { timeout: 90_000 });
  planUrl = new URL(page.url()).pathname;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today against your targets' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the meal plan' })).toHaveAttribute('href', new RegExp(planUrl));
});

test('plan: name it, keep one dish and rebuild the others of the day', async () => {
  await page.goto(planUrl);
  const tools = page.getByRole('group', { name: 'This meal plan' });
  await tools.getByRole('button', { name: 'Name and note' }).click();
  await page.locator('[data-plan-panel] input').first().fill('Exam week');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Exam week');

  const before = await names();
  await tools.getByRole('button', { name: 'Keep some dishes, rebuild the rest' }).click();
  await page.locator('.keep-dish input').first().check();
  const kept = before[0];
  await page.locator('[data-plan-panel] button[type=submit]').click();
  await expect(page.locator('[data-rebuild-note]')).toBeVisible({ timeout: 60_000 });
  const after = await names();
  facts.set('rebuild', { before: before.length, after: after.length, same: after.filter((n) => before.includes(n)).length });
  expect(after).toContain(kept);
  expect(after).not.toEqual(before);
});

test('recipe: save, note, add to the plan, stop suggesting', async () => {
  const search = await page.request.get('/api/v1/recipes?q=chicken&limit=20');
  const ids = ((await search.json()).items as Array<{ id: number }>).map((r) => r.id);
  await page.goto(`/recipes/${ids[0]}`);
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a private note' }).click();
  await page.locator('textarea').fill('Half the salt');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText('Half the salt')).toBeVisible();
  await page.goto('/recipes/saved');
  await expect(page.getByText('Half the salt')).toBeVisible();

  let added = false;
  for (const id of ids.slice(0, 6)) {
    await page.goto(`/recipes/${id}`);
    await page.getByRole('button', { name: 'Add to a meal plan' }).click();
    const panel = page.locator('[data-add-to-plan]');
    await expect(panel.locator('ul.places, .warn, .places-off').first()).toBeVisible({ timeout: 30_000 });
    const put = panel.getByRole('button', { name: /^Put it in/ }).first();
    if (!(await put.isVisible())) continue;
    await put.click();
    await expect(panel.getByText(/^Added to/)).toBeVisible({ timeout: 30_000 });
    await panel.getByRole('link', { name: 'Open the meal plan' }).click();
    await expect(page.locator(`a[href^="/recipes/${id}"]`).first()).toBeAttached();
    added = true;
    break;
  }
  facts.set('added', added);
  expect(added).toBe(true);

  await page.goto(`/recipes/${ids[7]}`);
  await page.getByRole('button', { name: 'Do not suggest this recipe' }).click();
  await expect(page.getByRole('button', { name: 'Suggest it again' })).toBeVisible();
  await page.goto('/recipes/not-suggested');
  await expect(page.getByRole('button', { name: /^Suggest again/ })).toHaveCount(1);
});

test('plan: use again with a new date', async () => {
  await page.goto(planUrl);
  await page.getByRole('button', { name: 'Use again with a new date' }).click();
  await page.locator('[data-plan-panel] input[type=date]').fill('2027-01-04');
  await page.getByRole('button', { name: 'Make the new plan' }).click();
  await expect(page.locator('[data-reuse-note]')).toBeVisible({ timeout: 60_000 });
  const url = new URL(page.url()).pathname;
  expect(url).not.toBe(planUrl);
  await page.goto('/meal-plans');
  await expect(page.locator('table.plans tbody tr')).toHaveCount(2);
});

test('search by ingredients, and the page about conditions', async () => {
  await page.goto('/recipes');
  await page.getByRole('link', { name: 'By ingredients you have' }).click();
  await page.getByLabel('Ingredients you have').fill('chicken, rice, tomato');
  await page.locator('main').getByRole('button', { name: 'Find recipes' }).click();
  await expect(page.locator('.recipe').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('You have:').first()).toBeVisible();
  await page.goto('/conditions');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

// Ch.161 (user request): the blood type is asked above the conditions and saved with the health profile.
test('profile: blood type above the conditions, its list, saved with the health profile', async () => {
  await page.goto('/profile');
  const select = page.getByLabel('Prefer foods by blood type (optional)');
  await expect(select).toBeVisible();
  const order = await page.evaluate(() => {
    const blood = document.querySelector('[data-blood-type-field]')!;
    const conditions = document.querySelector('[data-conditions-field]')!;
    return {
      beforeConditions: Boolean(blood.compareDocumentPosition(conditions) & Node.DOCUMENT_POSITION_FOLLOWING),
      inHealthForm: Boolean(blood.closest('form.profile-form')),
    };
  });
  expect(order).toEqual({ beforeConditions: true, inHealthForm: true });
  await expect(page.getByRole('heading', { name: 'Preferences' }).locator('..').locator('[data-blood-type-field]')).toHaveCount(0);
  await select.selectOption('A');
  const list = page.locator('[data-blood-type-list]');
  await expect(list).toContainText('Preferred for type A:');
  await expect(list).toContainText('Limited for type A:');
  // Ch.167: why the book gives the list, what Wang 2014 measured, and its numbers one click away.
  await expect(list.locator('[data-blood-type-study]')).toContainText('vegetarian diet');
  await expect(list.locator('[data-blood-type-study]')).toContainText('no extra benefit');
  await list.getByText('Study results for type A, for reference').click();
  const table = list.locator('[data-blood-type-study-table] table');
  await expect(table.locator('tbody tr')).toHaveCount(9);
  const fits = await table.evaluate((el) => el.getBoundingClientRect().right <= document.documentElement.clientWidth);
  expect(fits).toBe(true);
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  const phone = await table.evaluate((el) => ({
    tableFits: el.getBoundingClientRect().right <= document.documentElement.clientWidth,
    pageScrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }));
  await page.setViewportSize(desktop);
  expect(phone).toEqual({ tableFits: true, pageScrollsSideways: false });
  facts.set('bloodTypeStudy', { rowsTypeA: await table.locator('tbody tr').count(), tableFitsWidth: fits, phone375: phone });
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Health profile saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Prefer foods by blood type (optional)')).toHaveValue('A');
  // Saving the preferences keeps it.
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Prefer foods by blood type (optional)')).toHaveValue('A');
  facts.set('bloodType', { ...order, savedAfterReload: 'A' });
  await page.getByLabel('Prefer foods by blood type (optional)').selectOption('');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Health profile saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Prefer foods by blood type (optional)')).toHaveValue('');
});

test('no server error and no uncaught exception', () => {
  expect(issues.serverErrors).toEqual([]);
  expect(issues.pageErrors).toEqual([]);
});
