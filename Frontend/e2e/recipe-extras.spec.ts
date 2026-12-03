/**
 * Ch.75: photos, ingredient amounts and the "or" warning, on recipe pages and
 * in a meal plan (real ML, Backend and PostgreSQL), plus a plan stored without
 * its food restrictions. Uses one guest session, deleted afterwards.
 */
import { BrowserContext, expect, Locator, Page, test } from '@playwright/test';
import { Facts, fixture, newIssues, RUN, shot, watch } from './support';

test.describe.configure({ mode: 'serial' });

/** Recipes with known data (also in recipe_extras_browser_ch74.json). */
const LINES = 96313; // 8 servings, no "or"
const CHOICES = 16500; // 6 servings, lines with "or"
const SAME_NAME = 5484; // illustration: photo of another recipe with the same name
const DISH_TYPE = 26342; // only has a photo of this kind of dish, hidden since ch.84; servings unknown

interface Recipe {
  servings: number | null;
  imageUrl: string | null;
  illustration: { kind: string } | null;
  ingredients: string[];
  ingredientLines: string[] | null;
  ingredientLinesMayOmitChoices: boolean;
}

const facts = new Facts('ui_recipe_extras');
const issues = newIssues();
let ctx: BrowserContext;
let page: Page;
let guestId = '';
let planId = '';

const recipe = async (id: number): Promise<Recipe> => (await page.request.get(`/api/v1/recipes/${id}`)).json();
const loaded = (img: Locator) =>
  expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
const overflow = () =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const texts = async (root: Locator, name: string) =>
  (await root.getByRole('list', { name }).getByRole('listitem').allTextContents()).map((t) => t.trim());
const dishRows = () => page.locator('article.day tbody tr:not(.dish-ingredients)');

test.beforeAll(async ({ browser }) => {
  ctx = await browser.newContext();
  page = await ctx.newPage();
  watch(page, issues);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await ctx?.close();
  if (guestId) facts.set('cleanup', fixture('cleanup', RUN, guestId));
  facts.save();
});

test('Chi tiết món: định lượng cho cả công thức, không có cảnh báo "or"', async () => {
  const data = await recipe(LINES);
  await page.goto(`/recipes/${LINES}`);
  const list = page.locator('section ul').filter({ hasText: data.ingredientLines![0] }).first();
  await expect(list.getByRole('listitem')).toHaveText(data.ingredientLines!);
  await expect(page.locator('[data-ingredient-amounts]')).toContainText('for the whole recipe (8 servings)');
  await expect(page.locator('[data-ingredient-choices]')).toHaveCount(0);
});

test('Chi tiết món: dòng có "or" thì hiện cảnh báo', async () => {
  expect((await recipe(CHOICES)).ingredientLinesMayOmitChoices).toBe(true);
  await page.goto(`/recipes/${CHOICES}`);
  await expect(page.locator('[data-ingredient-choices]')).toContainText('this dataset can leave out other options');
});

test('Chi tiết món: ảnh minh họa same_name tải được và ghi rõ là minh họa', async () => {
  await page.goto(`/recipes/${SAME_NAME}`);
  const figure = page.locator('[data-illustration]');
  await expect(figure).toHaveAttribute('data-illustration', 'same_name');
  await expect(figure).toContainText('Illustration, not a photo of this recipe.');
  await figure.scrollIntoViewIfNeeded();
  await loaded(figure.locator('img'));
});

test('Chi tiết món: ảnh theo loại món không còn được hiện (ch.84)', async () => {
  expect((await recipe(DISH_TYPE)).illustration).toBeNull();
  await page.goto(`/recipes/${DISH_TYPE}`);
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
  await expect(page.locator('[data-illustration]')).toHaveCount(0);
});

test('Thực đơn thật: ảnh đúng với dữ liệu API, ảnh minh họa luôn có nhãn', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: /Try without an account/ }).click();
  await expect(page).toHaveURL(/\/meal-plans$/);
  guestId = (await page.evaluate(() => localStorage.getItem('frs_guest_token')))!.split('.')[0];
  const photosLoaded = page.waitForResponse((r) => r.url().endsWith('/photos') && r.status() === 200);
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/);
  planId = new URL(page.url()).pathname.split('/').pop()!;
  const response = await photosLoaded;
  const photos = new Map<number, Recipe>(
    (await response.json()).items.map((p: Recipe & { recipeId: number }) => [p.recipeId, p]));

  const counts = { dishes: 0, own: 0, illustration: 0, none: 0 };
  for (const row of await dishRows().all()) {
    const id = Number((await row.getByRole('link').getAttribute('href'))!.split('/').pop());
    const photo = photos.get(id)!;
    expect(photo, `photo entry of ${id}`).toBeTruthy();
    counts.dishes += 1;
    if (photo.imageUrl) counts.own += 1;
    else if (photo.illustration) counts.illustration += 1;
    else counts.none += 1;
    await expect(row.getByText('Illustration')).toHaveCount(!photo.imageUrl && photo.illustration ? 1 : 0);
    await expect(row.getByText('No photo')).toHaveCount(photo.imageUrl || photo.illustration ? 0 : 1);
  }
  facts.set('planPhotos', counts);
  facts.set('photosRequestMs', Math.round(response.request().timing().responseEnd));
  expect(counts.dishes).toBe(9);
  await shot(page, '75_plan_photos');
});

test('Thực đơn thật: mở nguyên liệu của mọi món, không dòng nào bị mất', async () => {
  const kinds: Record<string, number> = {};
  for (const row of await dishRows().all()) {
    const link = row.getByRole('link');
    const data = await recipe(Number((await link.getAttribute('href'))!.split('/').pop()));
    await row.getByRole('button', { name: /^Show ingredients/ }).click();
    const panel = page.getByRole('region', { name: `Ingredients: ${(await link.textContent())!.trim()}`, exact: true });
    const portion = panel.locator('[data-portion]');
    await expect(portion).toBeVisible();
    const kind = (await portion.getAttribute('data-portion'))!;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    expect(await portion.getByRole('listitem').count()).toBe((data.ingredientLines ?? data.ingredients).length);
    if (data.ingredientLines && !data.servings) expect(kind).toBe('unknown-servings');
    if (!data.ingredientLines) expect(kind).toBe('names');
    await expect(panel.locator('[data-ingredient-choices]')).toHaveCount(data.ingredientLinesMayOmitChoices ? 1 : 0);
  }
  facts.set('planPortionKinds', kinds);
  const widths: Record<string, number> = {};
  for (const width of [1280, 768, 360]) {
    await page.setViewportSize({ width, height: 900 });
    widths[width] = await overflow();
  }
  facts.set('overflowPxAllOpen', widths);
  expect(Object.values(widths).every((px) => px <= 0)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('Thực đơn có món biết trước: lượng theo khẩu phần, cảnh báo "or", ảnh minh họa', async () => {
  facts.set('setDishes', fixture('set-dishes', guestId, planId, String(LINES), String(CHOICES), String(SAME_NAME), String(DISH_TYPE)));
  await page.reload();
  const row = (id: number) => dishRows().filter({ has: page.locator(`a[href="/recipes/${id}"]`) });
  const open = async (id: number) => {
    await row(id).getByRole('button', { name: /^Show ingredients/ }).click();
    return page.getByRole('region', { name: `Ingredients: test dish ${id}`, exact: true });
  };

  // 1.5 of 8 servings. The expected numbers are worked out here, not by src/amounts.ts.
  const data = await recipe(LINES);
  const panel = await open(LINES);
  await expect(panel).toContainText('For your 1.5 servings, calculated from a recipe that makes 8 servings');
  const value = (text: string) => text.split(' ').reduce((sum, part) => {
    const [top, bottom = 1] = part.split('/').map(Number);
    return sum + top / bottom;
  }, 0);
  const START = /^((?:\d+ )?\d+\/\d+|\d+(?:\.\d+)?) (\D+)$/;
  const read = async () => new Map((await texts(panel, 'For your servings'))
    .map((line) => START.exec(line)).filter((m) => m !== null).map((m) => [m[2], value(m[1])]));
  const compare = async (servings: number) => {
    const shown = await read();
    let checked = 0;
    for (const line of data.ingredientLines!) {
      const m = START.exec(line);
      if (!m || !shown.has(m[2])) continue;
      const exact = (value(m[1]) * servings) / 8;
      expect(Math.abs(shown.get(m[2])! - exact) / exact, line).toBeLessThanOrEqual(0.05);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
    return checked;
  };
  const before = { checked: await compare(1.5), shown: await texts(panel, 'For your servings') };
  await shot(page, '75_plan_ingredients');
  await page.getByLabel(`Servings: test dish ${LINES}`).selectOption('2');
  await expect(panel).toContainText('For your 2 servings');
  facts.set('knownDish', {
    id: LINES, lines: data.ingredientLines, at1_5: before,
    at2: { checked: await compare(2), shown: await texts(panel, 'For your servings') },
  });

  const choices = await open(CHOICES);
  await expect(choices.locator('[data-ingredient-choices]')).toContainText('this dataset can leave out other options');
  facts.set('choicesWholeRecipe', await texts(choices, 'For the whole recipe'));

  const frame = row(SAME_NAME).locator('[data-dish-photo]');
  await expect(frame).toHaveAttribute('data-dish-photo', 'same_name');
  await expect(frame).toContainText('Illustration');
  await frame.scrollIntoViewIfNeeded();
  await loaded(frame.locator('img'));
  await expect(row(DISH_TYPE).getByText('No photo')).toHaveCount(1);

  // Servings unknown: nothing is recalculated.
  const unknown = await open(DISH_TYPE);
  await expect(unknown).toContainText('For the whole recipe, not for your 1.5 servings.');
  expect(await texts(unknown, 'For the whole recipe')).toEqual((await recipe(DISH_TYPE)).ingredientLines);
});

test('Không tải được ảnh: thực đơn vẫn dùng được', async () => {
  await page.route('**/api/v1/meal-plans/*/photos', (route) => route.fulfill({
    status: 503, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'ml_unavailable', message: 'x', details: null } }),
  }));
  const failed = page.waitForResponse((r) => r.url().endsWith('/photos') && r.status() === 503);
  await page.reload();
  await failed;
  await expect(dishRows()).toHaveCount(9);
  await expect(page.locator('.dish-thumb')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.unroute('**/api/v1/meal-plans/*/photos');
});

test('Thực đơn có preference_filters NULL trong PostgreSQL: không đổi được món, khẩu phần vẫn đổi được', async () => {
  const stored = fixture<{ updated: number; isNull: boolean }>('forget-filters', guestId, planId);
  expect(stored).toMatchObject({ updated: 1, isNull: true });
  await page.reload();
  await expect(page.getByText('Dishes in this plan can’t be swapped')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Swap dish' })).toHaveCount(0);

  // The API refuses too, whatever the page shows, and changes nothing.
  const result = await page.evaluate(async (id) => {
    const headers = { 'Content-Type': 'application/json', 'X-Guest-Token': localStorage.getItem('frs_guest_token')! };
    const url = `/api/v1/meal-plans/${id}`;
    const dishes = (plan: { dayPlans: Array<{ items: Array<{ id: string; recipeId: number }> }> }) =>
      plan.dayPlans.flatMap((d) => d.items);
    const before = dishes(await (await fetch(url, { headers })).json());
    const swaps = [];
    for (const item of before) {
      const r = await fetch(`${url}/items/${item.id}/replace`, {
        method: 'POST', headers, body: JSON.stringify({ recipeId: item.recipeId }),
      });
      swaps.push(`${r.status} ${(await r.json()).error?.code}`);
    }
    const after = dishes(await (await fetch(url, { headers })).json());
    return { swaps, unchanged: JSON.stringify(before) === JSON.stringify(after) };
  }, planId);
  expect(result.swaps).toEqual(Array(9).fill('409 meal_plan_filters_missing'));
  expect(result.unchanged).toBe(true);

  await page.getByLabel(`Servings: test dish ${CHOICES}`).selectOption('0.5');
  await expect(dishRows().filter({ hasText: `test dish ${CHOICES}` })).toContainText('× 0.5 servings');
  facts.set('planWithoutFilters', { ...stored, ...result, servingsChanged: true });
});

test('Chọn nhiều nước (ch.83): mỗi nước đều có món, số món hiện trên trang khớp với API', async () => {
  // Same guest session as the tests above.
  await page.goto('/meal-plans');
  const cuisines = ['vietnamese', 'korean', 'italian', 'mexican'];
  for (const cuisine of [...cuisines, 'mediterranean']) {
    await page.getByRole('button', { name: cuisine, exact: true }).click();
  }
  await expect(page.getByText('It is not the Mediterranean diet.')).toBeVisible();
  await page.getByRole('button', { name: 'mediterranean', exact: true }).click();
  await expect(page.getByText('It is not the Mediterranean diet.')).toHaveCount(0);

  const photos = page.waitForResponse((r) => r.url().endsWith('/photos') && r.status() === 200);
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/);
  const { cuisineMatches } = await (await photos).json();
  facts.set('cuisineMatches', cuisineMatches);
  expect(cuisineMatches.cuisines.map((c: { cuisine: string }) => c.cuisine)).toEqual(cuisines);
  const summary = page.locator('[data-cuisine-summary]');
  for (const { cuisine, dishes } of cuisineMatches.cuisines as { cuisine: string; dishes: number }[]) {
    expect(dishes, cuisine).toBeGreaterThan(0);
    const name = cuisine[0].toUpperCase() + cuisine.slice(1);
    await expect(summary).toContainText(`${name} ${dishes} ${dishes === 1 ? 'dish' : 'dishes'}`);
  }
});
