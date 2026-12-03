/**
 * Chapters 80 and 81 on the real Backend and PostgreSQL: the new password
 * rules, the Show/Hide button, registering an address twice (500 before
 * ch.80), and signing in with a password from the earlier rules. No ML:
 *   UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-password --no-deps
 */
import { expect, Page, test } from '@playwright/test';
import { Facts, fixture, newIssues, RUN, shot, userEmail, verificationToken, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_password');
const issues = newIssues();
const NEW_USER = userEmail('newrules');
const OLD_USER = userEmail('oldrules');
/** Exactly 8 characters; random per run, never written to disk. */
const PW = `${Math.random().toString(36).slice(2, 8).padEnd(6, 'x')}1!`;
const ACCEPTED = 'If this address can be registered, check your inbox for the next step.';

const passwordInput = (p: Page) => p.getByLabel('Password', { exact: true });

async function signIn(page: Page, email: string, pw: string) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await passwordInput(page).fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('header .who')).toContainText(email);
}

test.beforeAll(async () => {
  // Same per-IP windows as the earlier projects (see devices.spec.ts).
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 60_000);
  await new Promise((r) => setTimeout(r, wait));
});

test.afterAll(() => {
  facts.set('issues', issues);
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('a weak password is stopped in the browser; Show/Hide works by mouse and keyboard', async ({ page }) => {
  watch(page, issues);
  let calls = 0;
  page.on('request', (r) => { if (r.url().includes('/auth/register')) calls++; });
  await page.goto('/register');
  await page.locator('input[type=email]').fill(NEW_USER);
  const input = passwordInput(page);
  const problem = () => input.evaluate((el: HTMLInputElement) => el.validationMessage);

  const shown: Record<string, string> = {};
  for (const weak of ['abcd1!x', 'abcdefg!', 'abcdefg1']) {
    await input.fill(weak);
    await page.getByLabel('Confirm password').fill(weak);
    await page.getByRole('button', { name: 'Register' }).click();
    shown[weak] = await problem();
    expect(shown[weak]).not.toBe('');
  }
  expect(calls).toBe(0);
  facts.set('weakPasswordMessages', shown);
  facts.set('weakPasswordRequests', calls);

  await input.fill('abcdef1!');
  expect(await problem()).toBe('');
  await page.getByRole('button', { name: 'Show password', exact: true }).click();
  await expect(input).toHaveAttribute('type', 'text');
  await expect(page.getByLabel('Confirm password')).toHaveAttribute('type', 'password');
  await shot(page, 'ch81_register_desktop');
  // From the input, Tab reaches the button.
  await input.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(input).toHaveAttribute('type', 'password');
  await expect(input).toHaveValue('abcdef1!');
  expect(calls).toBe(0);

  await page.setViewportSize({ width: 320, height: 720 });
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const cardOverflow = await page.locator('form.card').evaluate((el) => el.scrollWidth - el.clientWidth);
  facts.set('overflowAt320px', { page: overflow, card: cardOverflow });
  await shot(page, 'ch81_register_320');
  expect(overflow).toBeLessThanOrEqual(0);
  expect(cardOverflow).toBeLessThanOrEqual(0);
});

test('an 8-character password registers; registering the address again gets the same answer', async ({ page }) => {
  watch(page, issues);
  const answers: Array<{ status: number; body: string }> = [];
  for (let i = 0; i < 2; i++) {
    await page.goto('/register');
    await page.locator('input[type=email]').fill(NEW_USER);
    await passwordInput(page).fill(PW);
    await page.getByLabel('Confirm password').fill(PW);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/auth/register')),
      page.getByRole('button', { name: 'Register' }).click(),
    ]);
    answers.push({ status: response.status(), body: await response.text() });
    await expect(page.getByText(ACCEPTED)).toBeVisible();
  }
  facts.set('registerTwice', answers);
  expect(answers[0].status).toBe(202);
  expect(answers[1]).toEqual(answers[0]);
});

test('the new account verifies its email and signs in with the 8-character password', async ({ page }) => {
  watch(page, issues);
  await page.goto(`/verify-email?token=${await verificationToken(NEW_USER)}`);
  // L6: the link alone is not enough, and a wrong password does not use it up.
  await page.getByLabel('Password you registered with').fill(`${PW}x`);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('not the password of the latest registration');
  await page.getByLabel('Password you registered with').fill(PW);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByText('Your email has been verified.')).toBeVisible();
  await signIn(page, NEW_USER, PW);
  facts.set('eightCharacterSignIn', true);
});

test('an account with a password from the earlier rules can still sign in', async ({ page }) => {
  watch(page, issues);
  const old = fixture<{ password: string }>('old-password-user', OLD_USER);
  await signIn(page, OLD_USER, old.password);
  facts.set('oldPolicySignIn', true);
  // Signing in opens the recommendations page, which answers 503 when ML is off.
  expect(issues.serverErrors.filter((e) => e !== 'GET /api/v1/recommendations 503')).toEqual([]);
  expect(issues.pageErrors).toEqual([]);
});
