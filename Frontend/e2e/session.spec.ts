/**
 * Chapter 79: one browser, two tabs and two accounts on the real Backend,
 * cookie and Web Locks. Only the failures that cannot be caused on purpose
 * (503 from refresh, no network for logout) are made with page.route.
 * Chapter 82: a trial and an account on one browser stay apart.
 * The pages used here do not need ML:
 *   UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-session --no-deps
 */
import { BrowserContext, expect, Page, test } from '@playwright/test';
import { Facts, fillBody, fixture, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_session');
const issues = newIssues();
const A = { email: userEmail('sessiona'), pw: '' };
const B = { email: userEmail('sessionb'), pw: '' };
let context: BrowserContext;
let tab1: Page;
let guestId = '';

const who = (p: Page) => p.locator('header .who');
/** Profile, Account and Sign out are in the account menu of the top bar (ch.139). */
const accountMenu = async (p: Page, item: string) => {
  const panel = p.locator('#account-menu-panel');
  const target = item === 'Sign out' ? panel.getByRole('button', { name: item }) : panel.getByRole('link', { name: item, exact: true });
  // The menu closes on a page change (e.g. the redirect right after signing in): open it again until the click lands.
  await expect(async () => {
    if (!(await panel.isVisible())) await who(p).getByRole('button', { name: 'Account menu' }).click();
    await target.click({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
};
const hasCookie = async () => (await context.cookies()).some((c) => c.name === 'frs_refresh');

async function signIn(page: Page, account: typeof A) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(account.email);
  await page.locator('input[type=password]').fill(account.pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(who(page)).toContainText(account.email);
}

test.beforeAll(async ({ browser }) => {
  // Same per-IP windows as the earlier projects (see devices.spec.ts).
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  A.pw = fixture<{ password: string }>('user', A.email).password;
  B.pw = fixture<{ password: string }>('user', B.email).password;
  context = await browser.newContext();
  tab1 = await context.newPage();
  watch(tab1, issues);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await context?.close();
  facts.set('cleanup', fixture('cleanup', RUN, ...(guestId ? [guestId] : [])));
  facts.save();
});

test('a form of account A is not saved to account B, signed in from another tab', async () => {
  await signIn(tab1, A);
  await accountMenu(tab1, 'Profile');
  await fillBody(tab1);
  const weight = tab1.getByLabel(/^Weight/);
  await weight.fill('77');

  const tab2 = await context.newPage();
  watch(tab2, issues);
  await tab2.goto('/');
  await accountMenu(tab2, 'Sign out');
  await expect(who(tab2).getByRole('link', { name: 'Register' })).toBeVisible();
  await signIn(tab2, B);

  const puts: number[] = [];
  tab1.on('response', (r) => {
    if (r.request().method() === 'PUT' && r.url().endsWith('/me/health-profile')) puts.push(r.status());
  });
  // The page starts again for B and loads B's profile, which must not exist.
  const loadedForB = tab1.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith('/me/health-profile'));
  await expect(who(tab1)).toContainText(A.email);
  await tab1.getByRole('button', { name: 'Save profile' }).click();
  await expect(tab1.getByRole('alert').filter({ hasText: `You are now signed in as ${B.email}` })).toBeVisible();
  await expect(who(tab1)).toContainText(B.email);
  const profileOfB = (await loadedForB).status();
  await expect(tab1.getByLabel(/^Weight/)).not.toHaveValue('77');
  facts.set('accountSwitch', { putStatuses: puts, profileOfB });
  expect(puts).toEqual([401]);
  expect(profileOfB).toBe(404);
  await tab2.close();
});

test('a failed session check keeps the page; "Check again" signs back in', async () => {
  await tab1.route('**/api/v1/auth/refresh', (route) => route.fulfill({
    status: 503, contentType: 'application/json',
    body: JSON.stringify({ statusCode: 503, error: { code: 'service_unavailable', message: 'x' } }),
  }));
  await tab1.goto('/account?page=2');
  const again = tab1.getByRole('button', { name: 'Check again' });
  await expect(again).toBeVisible();
  const during = new URL(tab1.url());
  const cookieKept = await hasCookie();
  await tab1.unroute('**/api/v1/auth/refresh');
  await again.click();
  await expect(tab1.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
  await expect(who(tab1)).toContainText(B.email);
  facts.set('failedCheck', { urlDuring: during.pathname + during.search, cookieKept });
  expect(during.pathname + during.search).toBe('/account?page=2');
  expect(cookieKept).toBe(true);
});

test('a failed sign-out says so; the next one really signs out', async () => {
  await tab1.route('**/api/v1/auth/logout', (route) => route.abort());
  await accountMenu(tab1, 'Sign out');
  const alert = tab1.getByRole('alert').filter({ hasText: 'You are still signed in on this browser.' });
  await expect(alert).toBeVisible();
  const message = (await alert.textContent())?.trim();
  await expect(who(tab1)).toContainText(B.email);
  const cookieAfterFailure = await hasCookie();

  await tab1.unroute('**/api/v1/auth/logout');
  await accountMenu(tab1, 'Sign out');
  await expect(who(tab1).getByRole('link', { name: 'Register' })).toBeVisible();
  const cookieAfterSignOut = await hasCookie();
  await tab1.goto('/account');
  await expect(tab1).toHaveURL(/\/login$/);
  facts.set('signOut', { message, cookieAfterFailure, cookieAfterSignOut });
  expect(cookieAfterFailure).toBe(true);
  expect(cookieAfterSignOut).toBe(false);
});

test('a trial plan stays out of the account; signing out does not turn into Guest', async () => {
  const rows = tab1.locator('table.plans tbody tr');
  const meals = () => tab1.getByRole('navigation').getByRole('link', { name: 'Meal plans' }).click();
  await tab1.goto('/');
  await tab1.getByRole('button', { name: /Try without an account/ }).click();
  await expect(who(tab1).getByText('Guest', { exact: true })).toBeVisible();
  guestId = (await tab1.evaluate(() => localStorage.getItem('frs_guest_token')))!.split('.')[0];
  const { planId } = fixture<{ planId: string }>('guest-plan', guestId);
  await tab1.reload();
  await expect(rows).toHaveCount(1);

  const trialHeaders: string[] = [];
  tab1.on('request', (r) => {
    if (r.headers()['x-guest-token']) trialHeaders.push(new URL(r.url()).pathname);
  });
  await tab1.goto('/login');
  await expect(tab1.getByText(/are not added to your account/)).toBeVisible();
  // Only what happens from the sign-in on counts; the page above still is the Guest's.
  await tab1.locator('input[type=email]').fill(A.email);
  await tab1.locator('input[type=password]').fill(A.pw);
  trialHeaders.length = 0;
  await tab1.getByRole('button', { name: 'Sign in' }).click();
  await expect(who(tab1)).toContainText(A.email);
  await meals();
  await expect(tab1.getByText('No meal plans yet.')).toBeVisible();
  const accountRows = await rows.count();
  const opened = tab1.waitForResponse((r) => r.url().endsWith(`/api/v1/meal-plans/${planId}`));
  await tab1.goto(`/meal-plans/${planId}`);
  const openedByAccount = (await opened).status();
  await tab1.reload();
  await expect(who(tab1)).toContainText(A.email);

  await accountMenu(tab1, 'Sign out');
  await expect(who(tab1).getByRole('link', { name: 'Register' })).toBeVisible();
  await tab1.reload();
  await expect(who(tab1).getByRole('link', { name: 'Register' })).toBeVisible();
  await tab1.goto('/meal-plans');
  await expect(tab1).toHaveURL(/\/login$/);
  const headersWhileNotGuest = [...trialHeaders];

  await tab1.goto('/');
  await tab1.getByRole('button', { name: 'Continue your trial' }).click();
  await expect(who(tab1).getByText('Guest', { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(1);
  facts.set('trialAndAccount', {
    accountRows, openedByAccount, headersWhileNotGuest, rowsAfterContinue: await rows.count(),
  });
  expect(accountRows).toBe(0);
  expect(openedByAccount).toBe(404);
  expect(headersWhileNotGuest).toEqual([]);
});
