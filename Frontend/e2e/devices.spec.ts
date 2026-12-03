/**
 * Chapter 43: "Signed-in devices" and "Delete account" on the real UI.
 * One demo user signs in from two browser contexts (the second with a Firefox
 * User-Agent), signs the other device out, signs out every other device, then
 * deletes the account. Screenshots show only the two cards (no e-mail).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, expect, Page, test } from '@playwright/test';
import { Facts, fixture, ms, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_devices');
const issues = newIssues();
const EMAIL = userEmail('devices');
const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
let pw = '';
let main: Page;
let second: Page;

const devices = (p: Page) => p.locator('.card', { has: p.getByRole('heading', { name: 'Signed-in devices' }) });
const deleteCard = (p: Page) => p.locator('form', { has: p.getByRole('heading', { name: 'Delete account' }) });

async function cardShot(card: ReturnType<typeof devices>, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await card.screenshot({ path: join(dir, `${name}.png`) });
}

async function signIn(browser: Browser, userAgent?: string): Promise<Page> {
  const page = await (await browser.newContext(userAgent ? { userAgent } : {})).newPage();
  watch(page, issues);
  await page.goto('/login');
  await page.locator('input[type=email]').fill(EMAIL);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/recommendations$/);
  return page;
}

test.beforeAll(async ({ browser }) => {
  // Same Backend process as the earlier projects: let the per-IP 1-minute
  // windows (login, refresh) pass. UI_RATE_WAIT_MS=0 when this file runs alone.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  pw = fixture<{ password: string }>('user', EMAIL).password;
  main = await signIn(browser);
  second = await signIn(browser, FIREFOX_UA);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await main?.context().close();
  await second?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('lists both devices and marks this one', async () => {
  await main.goto('/account');
  const card = devices(main);
  await expect(card.getByTestId('device-row')).toHaveCount(2);
  const current = card.getByTestId('device-row').filter({ hasText: 'This device' });
  await expect(current).toHaveCount(1);
  await expect(current.getByRole('button', { name: /Sign out/ })).toHaveCount(0);
  const firefox = card.getByTestId('device-row').filter({ hasText: 'Firefox · Linux' });
  await expect(firefox).toHaveCount(1);
  facts.set('labels', await card.getByTestId('device-row').locator('td:first-child').allInnerTexts());
  await cardShot(card, 'ch43_devices_two');
});

test('signs the other device out; that browser is sent to the login page', async () => {
  const card = devices(main);
  const t0 = performance.now();
  await card.getByTestId('device-row').filter({ hasText: 'Firefox · Linux' }).getByRole('button', { name: /Sign out/ }).click();
  await expect(card.getByRole('status')).toHaveText('Device signed out.');
  await expect(card.getByTestId('device-row')).toHaveCount(1);
  facts.set('revokeOneMs', ms(t0));

  await second.goto('/account');
  await expect(second).toHaveURL(/\/login/);
  facts.set('revokedBrowserUrl', new URL(second.url()).pathname);
});

test('"Sign out all other devices" keeps only this device', async ({ browser }) => {
  await second.context().close();
  second = await signIn(browser, FIREFOX_UA);
  await main.reload();
  const card = devices(main);
  await expect(card.getByTestId('device-row')).toHaveCount(2);
  await card.getByRole('button', { name: 'Sign out all other devices' }).click();
  await expect(card.getByRole('status')).toHaveText('Signed out 1 other device.');
  await expect(card.getByTestId('device-row')).toHaveCount(1);
  await expect(card.getByRole('button', { name: 'Sign out all other devices' })).toBeDisabled();
  await cardShot(card, 'ch43_devices_one');
  await second.goto('/account');
  await expect(second).toHaveURL(/\/login/);
});

test('deleting the account needs the checkbox and the right password', async () => {
  const form = deleteCard(main);
  const submit = form.getByRole('button', { name: 'Permanently delete account' });
  await form.locator('input[type=password]').fill('definitely-wrong-password');
  await expect(submit).toBeDisabled();
  await form.getByRole('checkbox').check();
  await submit.click();
  await expect(form.getByRole('alert')).toHaveText('Your current password is incorrect.');
  expect(fixture<{ exists: boolean }>('exists', EMAIL).exists).toBe(true);
  await cardShot(form, 'ch43_delete_wrong_password');

  await form.locator('input[type=password]').fill(pw);
  const t0 = performance.now();
  await submit.click();
  await expect(main).toHaveURL(/\/login$/);
  await expect(main.getByRole('status')).toHaveText('Your account and all of its data have been deleted.');
  facts.set('deleteMs', ms(t0));
  const existsAfter = fixture<{ exists: boolean }>('exists', EMAIL).exists;
  facts.set('existsAfterDelete', existsAfter);
  expect(existsAfter).toBe(false);

  // Reload: the refresh cookie was cleared, so the app stays signed out.
  await main.goto('/account');
  await expect(main).toHaveURL(/\/login/);
  await main.locator('input[type=email]').fill(EMAIL);
  await main.locator('input[type=password]').fill(pw);
  await main.getByRole('button', { name: 'Sign in' }).click();
  await expect(main.getByRole('alert')).toBeVisible();
  facts.set('loginAfterDeleteRejected', true);
});
