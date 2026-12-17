import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';

/**
 * Code splitting on the production build (ch.41). Vite dev serves source
 * modules one by one, so chunks only exist in `vite build` output; this file
 * runs against the Backend serving Frontend/dist (deploy-prod-demo.ts).
 * It records every /assets/*.js the page downloads, per step and role.
 */
const USER = { email: process.env.PROD_EMAIL as string, password: process.env.PROD_PASSWORD as string };
const ADMIN = { email: process.env.PROD_ADMIN_EMAIL as string, password: process.env.PROD_ADMIN_PASSWORD as string };
const facts: Record<string, unknown> = {};

test.describe.configure({ mode: 'serial' });
test.afterAll(() => {
  if (process.env.SPLIT_FACTS) writeFileSync(process.env.SPLIT_FACTS, JSON.stringify(facts, null, 2), 'utf8');
});

const chunkName = (url: string) => new URL(url).pathname.replace(/^\/assets\//, '').replace(/-[A-Za-z0-9_-]{8}\.js$/, '.js');

/**
 * Collects JS chunk requests at the moment they start (the 'request' event is
 * synchronous, so a request is never filed under a later step); the size is
 * filled in when the response body arrives. `step()` waits for the network to
 * go quiet and returns the requests made since the previous call.
 */
function recorder(page: Page) {
  const all: { chunk: string; bytes: number | null }[] = [];
  let mark = 0;
  page.on('request', (req) => {
    if (!/\/assets\/.+\.js$/.test(new URL(req.url()).pathname)) return;
    const row = { chunk: chunkName(req.url()), bytes: null as number | null };
    all.push(row);
    void req.response()
      .then((res) => res?.body())
      .then((body) => { row.bytes = body ? body.length : null; })
      .catch(() => {});
  });
  return {
    async step() {
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(200); // let pending body reads fill in `bytes`
      const got = all.slice(mark).map((r) => ({ ...r }));
      mark = all.length;
      return got;
    },
    names: () => all.map((r) => r.chunk),
  };
}

async function login(page: Page, who: { email: string; password: string }) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(who.email);
  await page.locator('input[type=password]').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('header .who')).toContainText(who.email);
}

test('khách vãng lai: trang chủ chỉ tải entry, không bao giờ tải chunk Admin', async ({ page }) => {
  const rec = recorder(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const home = await rec.step();
  await page.getByRole('navigation').getByRole('link', { name: 'Recipes' }).click();
  await expect(page.getByRole('heading', { name: 'Find recipes' })).toBeVisible();
  const recipes = await rec.step();
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  const admin = await rec.step();
  facts.anonymous = { home, recipes, adminRedirectToLogin: admin };
  expect(home.map((c) => c.chunk)).toEqual(['index.js']);
  expect(recipes.map((c) => c.chunk)).toContain('RecipesPage.js');
  expect(rec.names()).not.toContain('AdminPage.js');
});

test('người dùng: rê chuột tải trước chunk; trang Admin bị chặn và không tải chunk', async ({ page }) => {
  expect(USER.email && USER.password, 'PROD_EMAIL / PROD_PASSWORD').toBeTruthy();
  const rec = recorder(page);
  await login(page, USER);
  const afterLogin = await rec.step();

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await rec.step();
  const profileLink = page.getByRole('navigation').getByRole('link', { name: 'Profile' });
  const profileChunk = page.waitForRequest(/\/assets\/ProfilePage-[A-Za-z0-9_-]{8}\.js$/, { timeout: 10_000 });
  await profileLink.hover();
  await profileChunk; // requested by hover alone, before any click
  const hover = await rec.step();
  await profileLink.click();
  await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
  const click = await rec.step();

  await page.getByRole('navigation').getByRole('link', { name: 'Meal plans' }).click();
  await expect(page.getByRole('heading', { name: 'Meal plans', level: 1 })).toBeVisible();
  const mealPlans = await rec.step();

  await page.goto('/admin');
  await expect(page.getByText('You do not have permission to open this page.')).toBeVisible();
  const admin = await rec.step();
  facts.user = { afterLogin, hoverProfile: hover, clickProfileAfterHover: click, mealPlans, adminForbidden: admin };
  expect(hover.map((c) => c.chunk)).toContain('ProfilePage.js');
  expect(click.map((c) => c.chunk)).not.toContain('ProfilePage.js');
  expect(rec.names()).not.toContain('AdminPage.js');
});

test('quản trị: /admin tải chunk Admin', async ({ page }) => {
  expect(ADMIN.email && ADMIN.password, 'PROD_ADMIN_EMAIL / PROD_ADMIN_PASSWORD').toBeTruthy();
  const rec = recorder(page);
  await login(page, ADMIN);
  await rec.step();
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admin', level: 1 })).toBeVisible();
  const admin = await rec.step();
  facts.admin = { adminPage: admin };
  expect(admin.map((c) => c.chunk)).toContain('AdminPage.js');
});

test('chunk không tải được (giả lập bản cũ sau khi triển khai): báo lỗi tiếng Việt, tải lại thì chạy', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/');
  // Simulates a tab opened before a redeploy: the old hashed chunk is gone (404).
  let blocked = 0;
  const adminChunk = /\/assets\/AdminPage-[A-Za-z0-9_-]{8}\.js$/; // unroute needs the same matcher
  await page.route(adminChunk, async (route) => {
    blocked += 1;
    await route.fulfill({ status: 404, body: 'not found' });
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('navigation').getByRole('link', { name: 'Admin' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('This page could not be loaded');
  const shown = (await alert.textContent())?.trim();
  const headerStillThere = await page.locator('header .who').isVisible();

  await page.unroute(adminChunk);
  await alert.getByRole('button', { name: 'Reload page' }).click();
  await expect(page.getByRole('heading', { name: 'Admin', level: 1 })).toBeVisible();
  facts.chunkFailure = { blockedRequests: blocked, shown, headerStillThere, uncaughtPageErrors: errors, recoveredAfterReload: true };
  expect(headerStillThere).toBe(true);
  expect(errors).toEqual([]);
});
