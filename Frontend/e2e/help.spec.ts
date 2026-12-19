/**
 * Chapter 132 on the real UI: a guest asks with an email address, an account
 * asks, an administrator answers the account (password confirmation) without
 * seeing who asked, the account reads the answer, writes again and closes the
 * question, and the administrator closes the guest's question with a reason.
 * The guest's e-mail answer itself is covered by scripts/ch132-live-check.ts
 * (an outbox row has no link back to the run, so this file does not make one).
 * Needs no ML.
 */
import { expect, Page, test } from '@playwright/test';
import { adminEmail, confirmStepUp, Facts, fixture, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_help');
const issues = newIssues();
const ADMIN = adminEmail('help');
const USER = userEmail('help');
const GUEST_EMAIL = `demo.guest.${RUN}@example.com`;
const USER_SUBJECT = `Sodium on day 2 (${RUN})`;
const GUEST_SUBJECT = `Trial plans (${RUN})`;
const ANSWER = 'Your target is below 2,000 mg. Use “Swap dish” on the soup.';
const guestIds: string[] = [];

let admin: Page;
let user: Page;
let guest: Page;
let adminPw = '';

async function signIn(page: Page, email: string, pw: string, landing: RegExp) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

async function ask(page: Page, subject: string, topic: string, question: string) {
  await page.getByLabel('Topic').selectOption({ label: topic });
  await page.getByLabel('Subject').fill(subject);
  await page.getByLabel('Your question').fill(question);
}

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  const userPw = fixture<{ password: string }>('user', USER).password;
  admin = await (await browser.newContext()).newPage();
  user = await (await browser.newContext()).newPage();
  guest = await (await browser.newContext()).newPage();
  for (const page of [admin, user, guest]) watch(page, issues);
  await signIn(admin, ADMIN, adminPw, /\/admin$/);
  await signIn(user, USER, userPw, /\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  for (const page of [admin, user, guest]) await page?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN, ...guestIds));
  facts.save();
});

test('khách hỏi: phải nhập email, được báo trả lời qua email rồi xóa địa chỉ', async () => {
  await guest.goto('/');
  await guest.getByRole('button', { name: /Try without an account/ }).click();
  await expect(guest).toHaveURL(/\/meal-plans$/);
  guestIds.push((await guest.evaluate(() => localStorage.getItem('frs_guest_token')))!.split('.')[0]);
  await guest.getByRole('contentinfo').getByRole('link', { name: 'Help and support' }).click();
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('Help and support');
  await expect(guest.getByText(/Your address is deleted when the answer is sent/)).toBeVisible();
  await ask(guest, GUEST_SUBJECT, 'Another topic', 'Do trial meal plans stay when I register?');
  // The browser stops the form without an address.
  await guest.getByRole('button', { name: 'Send question' }).click();
  await expect(guest).toHaveURL(/\/support$/);
  await guest.getByLabel('Email for the answer').fill(GUEST_EMAIL);
  await guest.getByRole('button', { name: 'Send question' }).click();
  await expect(guest).toHaveURL(/\/support\/[0-9a-f-]{36}$/);
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText(GUEST_SUBJECT);
  await expect(guest.getByText('The answer will come by email. This trial page may be gone by then.')).toBeVisible();
  await expect(guest.locator('body')).not.toContainText(GUEST_EMAIL);
});

test('tài khoản hỏi từ trang Tài khoản', async () => {
  await user.goto('/account');
  await user.getByRole('link', { name: 'Your questions' }).click();
  await expect(user).toHaveURL(/\/support$/);
  await expect(user.getByLabel('Email for the answer')).toHaveCount(0);
  await ask(user, USER_SUBJECT, 'Meal plans', 'Day 2 has 2,400 mg of sodium. Is that right?');
  await user.getByRole('button', { name: 'Send question' }).click();
  await expect(user.getByRole('heading', { level: 1 })).toHaveText(USER_SUBJECT);
  await expect(user.getByText('Waiting for an administrator')).toBeVisible();
});

test('quản trị viên trả lời tài khoản sau khi nhập lại mật khẩu, không thấy ai hỏi', async () => {
  await admin.goto('/admin');
  await admin.getByRole('link', { name: 'Open support questions' }).click();
  await expect(admin).toHaveURL(/\/admin\/support$/);
  const row = admin.locator('[data-admin-support]', { hasText: USER_SUBJECT });
  await expect(row).toContainText('From an account');
  await expect(admin.locator('[data-admin-support]', { hasText: GUEST_SUBJECT })).toContainText('From a trial');
  await expect(admin.locator('main')).not.toContainText(USER);
  await expect(admin.locator('main')).not.toContainText(GUEST_EMAIL);
  await row.getByRole('link').click();
  await admin.getByLabel('Your answer').fill(ANSWER);
  await admin.getByRole('button', { name: 'Send answer', exact: true }).click();
  await confirmStepUp(admin, adminPw);
  await expect(admin.getByText('Answered', { exact: true })).toBeVisible();
  await expect(admin.locator('.support-thread > li')).toHaveCount(2);
});

test('tài khoản đọc câu trả lời, viết thêm rồi đóng câu hỏi', async () => {
  await user.reload();
  await expect(user.getByText(ANSWER)).toBeVisible();
  await expect(user.locator('.support-thread .from-admin')).toContainText('Administrator');
  await expect(user.locator('main')).not.toContainText(ADMIN);
  await user.getByLabel('Add a message').fill('Thank you, that worked.');
  await user.getByRole('button', { name: 'Send message' }).click();
  await expect(user.getByText('Waiting for an administrator')).toBeVisible();
  await user.getByRole('button', { name: 'Close this question' }).click();
  await expect(user.getByText(/You closed this question/)).toBeVisible();
  await expect(user.getByLabel('Add a message')).toHaveCount(0);
});

test('quản trị viên đóng câu hỏi của khách với lý do; khách thấy câu hỏi đã đóng', async () => {
  await admin.goto('/admin/support');
  await admin.locator('[data-admin-support]', { hasText: GUEST_SUBJECT }).getByRole('link').click();
  await expect(admin.getByRole('button', { name: 'Send answer by email' })).toBeVisible();
  await admin.getByRole('button', { name: 'Close without answering' }).click();
  await admin.getByLabel('Reason for the audit log').fill('Test question of the UI run');
  await admin.getByRole('button', { name: 'Close question' }).click();
  // goto() reloaded the page: the stepped-up token lived in memory, so the password is asked again.
  await confirmStepUp(admin, adminPw);
  await expect(admin.getByText('Closed', { exact: true })).toBeVisible();
  await guest.reload();
  // Closed without an answer: the page must not say it was answered (found by this test).
  await expect(guest.getByText('An administrator closed this question without an answer. Your email address has been deleted.')).toBeVisible();
});
