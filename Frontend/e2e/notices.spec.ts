/**
 * Chapter 133 on the real UI: an administrator publishes an announcement in
 * English and Vietnamese (password confirmation), an account sees the bell
 * count, opens Notifications and reads it in both languages, an answer to its
 * support question shows up as a notice, opening the page clears the bell, the
 * administrator withdraws the announcement with a reason, and a trial has no
 * bell. Rules the UI cannot show (5 at once, expiry, other accounts, audit, data
 * download) are covered by Backend/scripts/ch133-live-check.ts. Needs no ML.
 */
import { expect, Page, test } from '@playwright/test';
import { adminEmail, confirmStepUp, Facts, fixture, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_notices');
const issues = newIssues();
const ADMIN = adminEmail('notices');
const USER = userEmail('notices');
const TITLE_EN = `Maintenance on Sunday (${RUN})`;
const TITLE_VI = `Bảo trì Chủ nhật (${RUN})`;
const SUBJECT = `Fibre on day 1 (${RUN})`;
const guestIds: string[] = [];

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

const bell = (page: Page) => page.locator('a.bell');

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  const userPw = fixture<{ password: string }>('user', USER).password;
  admin = await (await browser.newContext()).newPage();
  user = await (await browser.newContext()).newPage();
  for (const page of [admin, user]) watch(page, issues);
  await signIn(admin, ADMIN, adminPw, /\/admin$/);
  await signIn(user, USER, userPw, /\/recommendations$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  for (const page of [admin, user]) await page?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN, ...guestIds));
  facts.save();
});

test('tài khoản mới: chuông không có số', async () => {
  await expect(bell(user)).toBeVisible();
  await expect(bell(user)).toHaveAttribute('aria-label', 'Notifications');
  await expect(user.locator('.bell-count')).toHaveCount(0);
});

test('quản trị viên đăng thông báo chung hai ngôn ngữ sau khi nhập lại mật khẩu', async () => {
  // Ch.145: through the Operations group of the Admin menu.
  await admin.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Operations' }).click();
  await admin.getByRole('navigation', { name: 'Operations pages' }).getByRole('link', { name: 'Announcements' }).click();
  await expect(admin).toHaveURL(/\/admin\/announcements$/);
  const en = admin.getByRole('group', { name: 'English' });
  const vi = admin.getByRole('group', { name: 'Vietnamese' });
  await en.getByLabel('Title').fill(TITLE_EN);
  await en.getByLabel('Text').fill('The site may be slow on Sunday morning.');
  await vi.getByLabel('Title').fill(TITLE_VI);
  await vi.getByLabel('Text').fill('Trang có thể chậm vào sáng Chủ nhật.');
  await admin.getByLabel(/Shown for/).fill('2');
  await admin.getByLabel('Reason for the audit log').fill('UI test of chapter 133');
  await admin.getByRole('button', { name: 'Publish' }).click();
  await confirmStepUp(admin, adminPw);
  const row = admin.locator('[data-admin-announcement]', { hasText: TITLE_EN });
  await expect(row).toBeVisible();
  await expect(row).toContainText(/shown until/);
});

test('câu trả lời hỗ trợ thành thông báo của tài khoản', async () => {
  await user.goto('/support');
  await user.getByLabel('Topic').selectOption({ label: 'Meal plans' });
  await user.getByLabel('Subject').fill(SUBJECT);
  await user.getByLabel('Your question').fill('Day 1 is short of fibre. Why?');
  await user.getByRole('button', { name: 'Send question' }).click();
  await expect(user.getByRole('heading', { level: 1 })).toHaveText(SUBJECT);
  await admin.goto('/admin/support');
  await admin.locator('[data-admin-support]', { hasText: SUBJECT }).getByRole('link').click();
  await admin.getByLabel('Your answer').fill('Swap the white bread for a wholegrain dish.');
  await admin.getByRole('button', { name: 'Send answer', exact: true }).click();
  await confirmStepUp(admin, adminPw);
  await expect(admin.getByText('Answered', { exact: true })).toBeVisible();
});

test('chuông đếm 2, trang Thông báo hiện thông báo chung và câu trả lời, mở xong chuông hết số', async () => {
  await user.goto('/recommendations');
  await expect(user.locator('.bell-count')).toHaveText('2');
  await expect(bell(user)).toHaveAttribute('aria-label', 'Notifications, 2 unread');
  await bell(user).click();
  await expect(user).toHaveURL(/\/notifications$/);
  await expect(user.getByRole('heading', { level: 1 })).toHaveText('Notifications');
  const ann = user.locator('[data-announcement]', { hasText: TITLE_EN });
  await expect(ann).toContainText('The site may be slow on Sunday morning.');
  await expect(ann).toContainText('New');
  await expect(user.locator('main')).not.toContainText(ADMIN);
  const notice = user.locator('[data-notice]', { hasText: SUBJECT });
  await expect(notice).toContainText(`Your question “${SUBJECT}” has an answer.`);
  // "New" stays for this visit; the bell is cleared.
  await expect(notice).toContainText('New');
  await expect(user.locator('.bell-count')).toHaveCount(0);
  await notice.getByRole('link', { name: 'Open the question' }).click();
  await expect(user.getByText('Swap the white bread for a wholegrain dish.')).toBeVisible();
  await user.goto('/notifications');
  await expect(user.locator('[data-notice]', { hasText: SUBJECT })).not.toContainText('New');
});

test('tiếng Việt: thông báo chung hiện bản Việt', async () => {
  await user.getByRole('button', { name: 'Tiếng Việt' }).click();
  const ann = user.locator('[data-announcement]').first();
  await expect(ann).toContainText(TITLE_VI);
  await expect(ann).toContainText('Trang có thể chậm vào sáng Chủ nhật.');
  facts.set('viHeading', await user.getByRole('heading', { level: 1 }).textContent());
  await user.getByRole('button', { name: 'English' }).click();
  await expect(user.getByRole('heading', { level: 1 })).toHaveText('Notifications');
});

test('quản trị viên rút lại với lý do; tài khoản không còn thấy', async () => {
  await admin.goto('/admin/announcements');
  const row = admin.locator('[data-admin-announcement]', { hasText: TITLE_EN });
  await row.getByRole('button', { name: 'Withdraw' }).click();
  await row.getByLabel('Reason for the audit log').fill('Maintenance moved');
  await row.getByRole('button', { name: 'Withdraw announcement' }).click();
  // goto() reloaded the page: the stepped-up token lived in memory, so the password is asked again.
  await confirmStepUp(admin, adminPw);
  await expect(row).toContainText(/withdrawn/);
  await user.reload();
  await expect(user.locator('[data-notice]', { hasText: SUBJECT })).toBeVisible();
  await expect(user.locator('[data-announcement]', { hasText: TITLE_EN })).toHaveCount(0);
});

test('dùng thử: không có chuông, /notifications cần tài khoản', async ({ browser }) => {
  const guest = await (await browser.newContext()).newPage();
  watch(guest, issues);
  await guest.goto('/');
  await guest.getByRole('button', { name: /Try without an account/ }).click();
  await expect(guest).toHaveURL(/\/meal-plans$/);
  guestIds.push((await guest.evaluate(() => localStorage.getItem('frs_guest_token')))!.split('.')[0]);
  await expect(bell(guest)).toHaveCount(0);
  await guest.goto('/notifications');
  await expect(guest.locator('[data-announcement], [data-notice]')).toHaveCount(0);
  facts.set('guestNotificationsUrl', new URL(guest.url()).pathname);
  await guest.context().close();
});
