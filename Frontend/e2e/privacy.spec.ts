/**
 * Chapter 130 on the real UI: the privacy page, a person turning on sharing of
 * their health data, an administrator viewing it (password + reason), the
 * person seeing that view, stopping, and downloading their data. No ML needed.
 * Screenshots of the admin pages are of single cards only (no real e-mails).
 */
import { readFileSync } from 'node:fs';
import { expect, Page, test } from '@playwright/test';
import { adminEmail, confirmStepUp, Facts, fixture, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_privacy');
const issues = newIssues();
const ADMIN = adminEmail('privacy');
const USER = userEmail('privacy');
const REASON = 'Checking a meal plan problem';

let admin: Page;
let user: Page;
let adminPw = '';

async function signIn(page: Page, email: string, pw: string, landing: RegExp) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}
const sharingCard = (p: Page) => p.locator('#health-sharing');
const personCard = (p: Page) => p.getByTestId('person-health');

async function openPerson(p: Page) {
  await p.goto('/admin');
  await p.getByLabel('Search by email').fill(USER);
  await p.getByRole('link', { name: USER }).click();
  await expect(p.getByRole('heading', { level: 1 })).toHaveText(USER);
}

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  const userPw = fixture<{ password: string }>('user', USER).password;
  admin = await (await browser.newContext()).newPage();
  user = await (await browser.newContext({ acceptDownloads: true })).newPage();
  watch(admin, issues);
  watch(user, issues);
  await signIn(admin, ADMIN, adminPw, /\/admin$/);
  await signIn(user, USER, userPw, /\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await admin?.context().close();
  await user?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('trang chính sách mở được và có mục luật kèm nguồn', async () => {
  await user.goto('/privacy');
  await expect(user.getByRole('heading', { level: 1 })).toHaveText('Your data and privacy');
  for (const id of ['stored', 'who', 'kept', 'rights', 'law']) await expect(user.locator(`#${id}`)).toBeVisible();
  await expect(user.locator('#law a[href^="https://"]')).toHaveCount(2);
});

test('mặc định không chia sẻ: Admin không có nút xem', async () => {
  await user.goto('/account');
  await expect(sharingCard(user).getByRole('button', { name: 'Start sharing' })).toBeDisabled();
  await openPerson(admin);
  await expect(personCard(admin)).toContainText('does not share their health data');
  await expect(personCard(admin).getByRole('button', { name: 'View health data' })).toHaveCount(0);
});

test('người dùng đồng ý, Admin xem bằng mật khẩu + lý do, người dùng thấy lượt xem', async () => {
  await user.goto('/account');
  await sharingCard(user).getByRole('checkbox').check();
  await sharingCard(user).getByRole('button', { name: 'Start sharing' }).click();
  await expect(sharingCard(user).getByRole('status')).toHaveText('Administrators can now view your health data.');
  await expect(sharingCard(user).getByRole('button', { name: 'Stop sharing' })).toBeVisible();

  await openPerson(admin);
  await personCard(admin).getByLabel('Reason for viewing').fill(REASON);
  await personCard(admin).getByRole('button', { name: 'View health data' }).click();
  await confirmStepUp(admin, adminPw);
  await expect(personCard(admin)).toContainText('This view is in the audit log.');
  await expect(personCard(admin)).toContainText('This person has not saved a health profile.');

  await user.reload();
  const rows = user.getByTestId('health-view-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(ADMIN);
  await expect(rows.first()).toContainText(REASON);
});

test('dừng chia sẻ: Admin mất nút xem ngay', async () => {
  await sharingCard(user).getByRole('button', { name: 'Stop sharing' }).click();
  await expect(sharingCard(user).getByRole('status')).toHaveText('Administrators can no longer view your health data.');
  await openPerson(admin);
  await expect(personCard(admin)).toContainText('does not share their health data');
});

test('tải dữ liệu cá nhân: một tệp JSON, có lượt xem, không có mật khẩu', async () => {
  await user.goto('/account');
  const [download] = await Promise.all([
    user.waitForEvent('download'),
    user.getByRole('button', { name: 'Download my data' }).click(),
  ]);
  const text = readFileSync(await download.path(), 'utf8');
  const data = JSON.parse(text);
  expect(download.suggestedFilename()).toMatch(/^my-data-\d{4}-\d{2}-\d{2}\.json$/);
  expect(data.account.email).toBe(USER);
  expect(data.healthSharingConsents).toHaveLength(1);
  expect(data.healthSharingConsents[0].withdrawnAt).not.toBeNull();
  expect(data.accountActivity.some((e: { eventType: string; by: string }) =>
    e.eventType === 'admin.health_viewed' && e.by === 'administrator')).toBe(true);
  expect(text).not.toMatch(/passwordHash|argon2|token/i);
  expect(text).not.toContain(ADMIN);
  facts.set('exportParts', Object.keys(data));
  facts.set('exportBytes', text.length);
  expect(issues.serverErrors).toEqual([]);
  expect(issues.pageErrors).toEqual([]);
});
