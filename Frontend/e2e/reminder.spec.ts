/**
 * Chapter 151 (U9) on the real UI and database: an account finds the reminder off, turns it on, still sees it
 * on after a reload, then turns it off; the card fits a phone. The sending itself is checked on the real
 * database by Backend/scripts/ch151-live-check.ts. Needs no ML.
 */
import { expect, Page, test } from '@playwright/test';
import { Facts, fixture, newIssues, RUN, shot, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_reminder_ch151');
const issues = newIssues();
const USER = userEmail('reminder');
let user: Page;

test.beforeAll(async ({ browser }) => {
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  const pw = fixture<{ password: string }>('user', USER).password;
  user = await (await browser.newContext({ viewport: { width: 390, height: 900 } })).newPage();
  watch(user, issues);
  await user.goto('/login');
  await user.locator('input[type=email]').fill(USER);
  await user.locator('input[type=password]').fill(pw);
  await user.getByRole('button', { name: 'Sign in' }).click();
  await expect(user).toHaveURL(/\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await user?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('nhắc email mặc định tắt, bật, tải lại vẫn bật, rồi tắt', async () => {
  await user.goto('/account#email-reminders');
  const card = user.locator('[data-plan-reminder]');
  await expect(card).toHaveAttribute('data-plan-reminder', 'off');
  const box = card.getByLabel('Email me on the last day of my newest meal plan');
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(card).toHaveAttribute('data-plan-reminder', 'on');
  await expect(card.locator('[data-reminder-language]')).toHaveText('Reminders are written in English.');
  await user.reload();
  await expect(user.locator('[data-plan-reminder]')).toHaveAttribute('data-plan-reminder', 'on');
  await user.locator('[data-plan-reminder]').scrollIntoViewIfNeeded();
  await shot(user, 'ch151_reminder_on_390');
  const overflow = await user.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  facts.set('pageOverflow390', overflow);
  expect(overflow).toBeLessThanOrEqual(0);
  await user.locator('[data-plan-reminder]').getByLabel('Email me on the last day of my newest meal plan').click();
  await expect(user.locator('[data-plan-reminder]')).toHaveAttribute('data-plan-reminder', 'off');
  await user.reload();
  await expect(user.locator('[data-plan-reminder]')).toHaveAttribute('data-plan-reminder', 'off');
});
