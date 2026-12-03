import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';

/**
 * Real Chromium against the production build served by the Backend itself
 * (ch.39): one origin, refresh cookie with Secure, strict CSP on index.html.
 * http://localhost is a "potentially trustworthy" origin, so Chromium stores
 * and sends Secure cookies there; behind HTTPS the behaviour is the same.
 */
const EMAIL = process.env.PROD_EMAIL as string;
const PASSWORD = process.env.PROD_PASSWORD as string;
const facts: Record<string, unknown> = {};

test.describe.configure({ mode: 'serial' });

test.afterAll(() => {
  if (process.env.PROD_FACTS) writeFileSync(process.env.PROD_FACTS, JSON.stringify(facts, null, 2), 'utf8');
});

test('production build: login, reload, deep link, logout on one origin', async ({ page, context }) => {
  expect(EMAIL && PASSWORD, 'PROD_EMAIL / PROD_PASSWORD').toBeTruthy();
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];
  const otherOrigins = new Set<string>();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
    if (/Content Security Policy/i.test(m.text())) cspViolations.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  const base = new URL(process.env.PROD_BASE ?? 'http://localhost:3102').origin;
  page.on('request', (r) => {
    const origin = new URL(r.url()).origin;
    if (origin !== base && !r.url().startsWith('data:')) otherOrigins.add(origin);
  });

  const home = await page.goto('/');
  facts.home = {
    status: home?.status(),
    csp: home?.headers()['content-security-policy'] ?? null,
    cacheControl: home?.headers()['cache-control'] ?? null,
  };
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  await page.goto('/login');
  await page.locator('input[type=email]').fill(EMAIL);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('header .who')).toContainText(EMAIL);

  const cookie = (await context.cookies()).find((c) => c.name === 'frs_refresh');
  facts.cookieAfterLogin = cookie
    ? { path: cookie.path, httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite }
    : null;
  expect(cookie?.secure).toBe(true);
  expect(cookie?.httpOnly).toBe(true);
  expect(await page.evaluate(() => document.cookie.includes('frs_refresh'))).toBe(false);

  // Access token lives in memory only: a reload must restore the session
  // through POST /auth/refresh with the Secure cookie.
  const refresh = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/refresh'));
  await page.reload();
  const refreshRes = await refresh;
  await expect(page.locator('header .who')).toContainText(EMAIL);
  facts.reload = { refreshStatus: refreshRes.status(), stillLoggedIn: true };

  // Deep link served by the Backend's SPA fallback, then the API behind it.
  const deep = await page.goto('/meal-plans');
  await expect(page).toHaveURL(/\/meal-plans$/);
  await expect(page.locator('header .who')).toContainText(EMAIL);
  facts.deepLink = { status: deep?.status(), path: '/meal-plans' };

  await page.locator('header .who').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('header .who').getByRole('link', { name: 'Register' })).toBeVisible();
  const left = (await context.cookies()).some((c) => c.name === 'frs_refresh');
  await page.reload();
  await expect(page.locator('header .who').getByRole('link', { name: 'Register' })).toBeVisible();
  facts.logout = { cookieLeft: left, guestAfterReload: true };
  expect(left).toBe(false);

  facts.consoleErrors = consoleErrors;
  facts.cspViolations = cspViolations;
  facts.requestsToOtherOrigins = [...otherOrigins];
  expect(cspViolations).toEqual([]);
  expect([...otherOrigins]).toEqual([]);
});
