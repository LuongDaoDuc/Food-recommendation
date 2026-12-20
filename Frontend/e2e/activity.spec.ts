/**
 * Chapter 135 on the real UI: an administrator opens "Activity over time" from
 * the Admin page, sees one chart per count, switches to 7 days, reads the table
 * view, downloads the CSV, sees the hover read-out, the Vietnamese labels, and
 * the page fits a phone width. Needs no ML. The counting itself (guest trials and
 * plans per day, returning accounts, CHECKs, concurrency, deleted accounts) is
 * covered by Backend/scripts/ch135-live-check.ts.
 */
import { readFileSync } from 'node:fs';
import { expect, Page, test } from '@playwright/test';
import { adminEmail, Facts, fixture, newIssues, RUN, shot, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_activity');
const issues = newIssues();
const ADMIN = adminEmail('activity');
let admin: Page;

test.beforeAll(async ({ browser }) => {
  // Same reason as admin-outbox.spec: let the per-IP login windows of earlier files pass.
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  const pw = fixture<{ password: string }>('admin', ADMIN).password;
  admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  watch(admin, issues);
  await admin.goto('/login');
  await admin.locator('input[type=email]').fill(ADMIN);
  await admin.locator('input[type=password]').fill(pw);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await expect(admin).toHaveURL(/\/admin$/);
});

test.afterAll(async () => {
  facts.set('issues', issues);
  await admin?.context().close();
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('quản trị viên mở biểu đồ: 5 biểu đồ, 30 ngày, có tài khoản mới hôm nay', async () => {
  // Ch.145: through the Insights group of the Admin menu.
  await admin.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Insights' }).click();
  await admin.getByRole('navigation', { name: 'Insights pages' }).getByRole('link', { name: 'Activity over time' }).click();
  await expect(admin).toHaveURL(/\/admin\/activity$/);
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('Activity over time');
  await expect(admin.locator('[data-activity]')).toHaveCount(5);
  await expect(admin.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
  await expect(admin.locator('[data-activity="registrations"] .activity-hit')).toHaveCount(30);
  // This run's admin was made today, so today has at least one new account.
  const total = Number((await admin.locator('[data-activity="registrations"] .activity-total strong').textContent())?.replace(/\D/g, ''));
  facts.set('registrations30', total);
  expect(total).toBeGreaterThanOrEqual(1);
  facts.set('notes', await admin.locator('[data-activity-notes]').textContent());
  await expect(admin.locator('main')).not.toContainText('@');
  await shot(admin, 'ch135_activity_1280');
});

test('di chuột lên cột: mọi biểu đồ hiện cùng ngày', async () => {
  const hit = admin.locator('[data-activity="registrations"] .activity-hit').last();
  await hit.hover({ timeout: 10_000 });
  const a = await admin.locator('[data-activity="registrations"] .activity-readout').textContent();
  const b = await admin.locator('[data-activity="guestPlans"] .activity-readout').textContent();
  facts.set('readout', { registrations: a, guestPlans: b });
  expect(a?.split(':')[0]).toBe(b?.split(':')[0]);
  expect(a).toMatch(/: \d+$/);
});

test('chọn 7 ngày, xem dạng bảng, tải CSV', async () => {
  await admin.getByRole('button', { name: '7 days' }).click();
  await expect(admin.locator('[data-activity="guestSessions"] .activity-hit')).toHaveCount(7);
  await admin.getByText('Show as a table').click();
  await expect(admin.locator('[data-activity-table] tbody tr')).toHaveCount(7);
  const [download] = await Promise.all([
    admin.waitForEvent('download'),
    admin.getByRole('button', { name: 'Download table (CSV)' }).click(),
  ]);
  const name = download.suggestedFilename();
  const lines = readFileSync(await download.path(), 'utf8').replace('\uFEFF', '').trim().split(/\r\n/);
  facts.set('csv', { name, rows: lines.length, head: lines[0], last: lines.at(-1) });
  expect(name).toMatch(/^activity_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
  expect(lines[0]).toBe('"Day","New accounts","Returning accounts","Account meal plans","New guest trials","Guest meal plans"');
  expect(lines).toHaveLength(8);
  expect(lines.slice(1).every((line) => /^\d{4}-\d{2}-\d{2}(,\d+){5}$/.test(line))).toBe(true);
});

test('tiếng Việt và bề rộng điện thoại: không tràn ngang', async () => {
  await admin.getByRole('button', { name: 'Tiếng Việt' }).click();
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('Hoạt động theo thời gian');
  await expect(admin.locator('[data-activity="guestSessions"] h2')).toHaveText('Lượt dùng thử Guest mới');
  await admin.getByRole('button', { name: 'English' }).click();
  await admin.setViewportSize({ width: 390, height: 900 });
  await admin.reload();
  await expect(admin.locator('[data-activity]')).toHaveCount(5);
  await shot(admin, 'ch135_activity_390');
  const overflow = await admin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  facts.set('pageOverflow390', overflow);
  expect(overflow).toBeLessThanOrEqual(0);
});
