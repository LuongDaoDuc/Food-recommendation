/**
 * Chapter 42: the admin "Email outbox" card on the real UI.
 * A demo user whose verification e-mail is dead_letter is created through the
 * DB fixture (the dev-log stack never fails a delivery by itself). The admin
 * sees it, resends with a reason, the new link (dev-log) verifies the account,
 * and the failed row is no longer offered for resend.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, Page, test } from '@playwright/test';
import {
  adminEmail, confirmStepUp, Facts, fixture, ms, newIssues, RUN, userEmail, verificationToken, watch,
} from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_admin_outbox');
const issues = newIssues();
const ADMIN = adminEmail('outbox');
const DEAD = userEmail('dead');

let admin: Page;
let deadPw = '';
let adminPw = '';

const card = (p: Page) => p.locator('.card', { has: p.getByRole('heading', { name: 'Email outbox' }) });
const rowOf = (p: Page, email: string) => card(p).locator('tbody tr', { hasText: email });

/**
 * Screenshot of the outbox card only, while filtered to dead_letter: the full
 * page would also show the accounts table, i.e. real (non-demo) e-mail
 * addresses of the database, which must not end up in the report.
 */
async function cardShot(p: Page, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await card(p).screenshot({ path: join(dir, `${name}.png`) });
}

test.beforeAll(async ({ browser }) => {
  // Runs after journey + i18n in the same Backend process: the per-IP login and
  // refresh limits (in memory, 1-minute windows) answered 429 here once. Let the
  // windows pass first. UI_RATE_WAIT_MS=0 when this file runs alone.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  deadPw = fixture<{ password: string }>('dead-letter', DEAD).password;
  admin = await (await browser.newContext()).newPage();
  watch(admin, issues);
  await admin.goto('/login');
  await admin.locator('input[type=email]').fill(ADMIN);
  await admin.locator('input[type=password]').fill(adminPw);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await expect(admin).toHaveURL(/\/admin$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await admin?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('Admin thấy thư gửi lỗi: ô thống kê, tóm tắt và dòng dead_letter', async () => {
  const tile = admin.locator('.tile', { hasText: 'Failed emails' });
  await expect(tile).toBeVisible();
  const deadTile = Number(await tile.locator('b').textContent());
  expect(deadTile).toBeGreaterThanOrEqual(1);
  await expect(card(admin).getByLabel('Email status')).toHaveValue('dead_letter');
  const row = rowOf(admin, DEAD);
  await expect(row).toContainText('Email verification');
  await expect(row).toContainText('Failed');
  await expect(row).toContainText('1/5');
  await expect(row).toContainText('Permanently rejected by the mail server');
  await expect(row.locator('code')).toHaveText('smtp_550');
  await expect(row.getByRole('button', { name: 'Resend', exact: true })).toBeVisible();
  facts.set('deadLetterTile', deadTile);
  facts.set('summaryLine', (await card(admin).locator('p.small').first().textContent())?.trim());
  facts.set('deadRowText', (await row.textContent())?.trim());
  await cardShot(admin, '42_admin_outbox_dead_letter');
});

test('Gửi lại: bắt buộc lý do, tạo thư mới, dòng cũ hết nút Gửi lại', async () => {
  let resendCalls = 0;
  admin.on('request', (r) => { if (r.url().includes('/resend')) resendCalls++; });
  await rowOf(admin, DEAD).getByRole('button', { name: 'Resend', exact: true }).click();
  await admin.getByRole('button', { name: 'Confirm resend' }).click();
  expect(await admin.getByPlaceholder(/Reason/).evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  expect(resendCalls).toBe(0);

  await admin.getByPlaceholder(/Reason/).fill('UI test, chapter 42');
  const t0 = performance.now();
  await admin.getByRole('button', { name: 'Confirm resend' }).click();
  await confirmStepUp(admin, adminPw); // ch.46: first admin change in this session
  const done = card(admin).getByRole('status');
  await expect(done).toContainText(`Created a new "Email verification" email for ${DEAD}`);
  facts.set('resendToMessageMs', ms(t0));
  facts.set('resendMessage', (await done.textContent())?.trim());
  facts.set('resendCalls', resendCalls);
  expect(resendCalls).toBe(2); // 403 step_up_required, then the retried request
  await expect(rowOf(admin, DEAD).getByRole('button', { name: 'Resend', exact: true })).toHaveCount(0);
  await cardShot(admin, '43_admin_outbox_resent'); // still filtered to dead_letter

  await card(admin).getByLabel('Email status').selectOption('');
  await expect(rowOf(admin, DEAD)).toHaveCount(2);
  facts.set('rowsForUserAllStatuses', (await rowOf(admin, DEAD).allTextContents()).map((t) => t.trim()));
});

test('Liên kết mới xác minh được tài khoản rồi đăng nhập', async ({ browser }) => {
  const p = await (await browser.newContext()).newPage();
  watch(p, issues);
  await p.goto(`/verify-email?token=${await verificationToken(DEAD)}`);
  await p.getByLabel('Password you registered with').fill(deadPw);
  await p.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(p.getByText('Your email has been verified')).toBeVisible();
  await p.goto('/login');
  await p.locator('input[type=email]').fill(DEAD);
  await p.locator('input[type=password]').fill(deadPw);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await expect(p.locator('header .who')).toContainText(DEAD);
  await p.context().close();
});

test('Nhật ký audit của Admin có admin.email_resent', async () => {
  await admin.reload();
  // Ch.148: folded on /admin; the event is shown in words, its code in the cell's title.
  await admin.locator('[data-audit-fold] summary').click();
  await admin.getByPlaceholder(/event type prefix/).fill('admin.email');
  await expect(admin.locator('table.table td[title="admin.email_resent"]').first()).toBeVisible();
  expect(issues.pageErrors).toEqual([]);
  expect(issues.serverErrors).toEqual([]);
});
