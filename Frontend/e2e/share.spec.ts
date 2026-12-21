/**
 * Chapter 150 (U20) on the real UI and database: an account makes a read-only link to its plan,
 * a visitor who never signed in opens it and sees the dishes but not the note, health condition,
 * potassium limit or blood type; the owner stops sharing and the same link then says it does not work.
 * The plan is written by the fixture; the photos part asks the ML service (503 without it is allowed).
 */
import { expect, Page, test } from '@playwright/test';
import { Facts, fixture, newIssues, RUN, shot, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_share_ch150');
const issues = newIssues();
const USER = userEmail('share');

let user: Page;
let planId = '';
let link = '';

test.beforeAll(async ({ browser }) => {
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 120_000);
  await new Promise((r) => setTimeout(r, wait));
  const pw = fixture<{ password: string }>('user', USER).password;
  planId = fixture<{ planId: string }>('user-plan-private', USER).planId;
  user = await (await browser.newContext()).newPage();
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

test('chủ thực đơn tạo link; link chỉ hiện ngay sau khi tạo', async () => {
  await user.goto(`/meal-plans/${planId}`);
  await expect(user.locator('[data-plan-note]')).toHaveText('Private note after my check-up');
  const box = user.locator('[data-plan-share]');
  await box.getByRole('button', { name: 'Make a link' }).click();
  const input = box.getByLabel('Link to this meal plan');
  await expect(input).toHaveValue(/\/shared\/[A-Za-z0-9_-]{43}$/);
  link = await input.inputValue();
  facts.set('linkLength', link.length);
  await expect(box.locator('[data-share-state]')).toContainText('Copy it now');
  await box.scrollIntoViewIfNeeded();
  await shot(user, 'ch150_share_made');
  await user.reload();
  await expect(user.locator('[data-plan-share] [data-share-state]')).toContainText('cannot be shown again');
  await expect(user.locator('[data-plan-share]').getByLabel('Link to this meal plan')).toHaveCount(0);
});

test('khách chưa đăng nhập mở link: thấy món, không thấy thông tin sức khỏe', async ({ browser }) => {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    watch(page, issues);
    const answers: string[] = [];
    page.on('response', async (res) => {
      if (res.url().includes('/api/v1/shared-plans/')) answers.push(await res.text().catch(() => ''));
    });
    await page.goto(new URL(link).pathname);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shared plan');
    await expect(page.locator('[data-shared-plan]')).toContainText('Someone shared this meal plan with you');
    await expect(page.getByRole('link', { name: 'Low-Fat Berry Blue Frozen Dessert' })).toBeVisible();
    const main = page.locator('main');
    for (const hidden of ['Private note', 'check-up', 'High blood pressure', 'blood type', 'potassium']) {
      await expect(main).not.toContainText(hidden, { ignoreCase: true });
    }
    await expect(page.locator('.servings-select')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Swap dish/ })).toHaveCount(0);
    await expect(page.locator('[data-plan-feedback], [data-plan-share]')).toHaveCount(0);
    const raw = answers.join('\n');
    facts.set(`answers${width}`, answers.length);
    expect(raw).not.toMatch(/check-up|hypertension|"bloodType":"A"/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    facts.set(`pageOverflow${width}`, overflow);
    expect(overflow).toBeLessThanOrEqual(0);
    // Ch.153: photograph after the photos part answered (the grey box is only the space kept while it loads).
    await expect(page.locator('.card.day div.dish-thumb:not(.no-photo)')).toHaveCount(0, { timeout: 30_000 });
    // Ch.154: and after each photo is drawn (lazy images were still blank in the ch.153 screenshot).
    await expect.poll(() => page.locator('.card.day img.dish-thumb').evaluateAll((imgs) =>
      imgs.every((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0)), { timeout: 30_000 }).toBe(true);
    facts.set(`photoPainted${width}`, await page.locator('.card.day img.dish-thumb').evaluateAll((imgs) =>
      imgs.map((img) => (img as HTMLImageElement).naturalWidth > 0)));
    facts.set(`photo${width}`, await page.locator('.card.day [data-dish-photo]').evaluateAll((els) => els.map((e) => e.getAttribute('data-dish-photo'))));
    await shot(page, `ch150_shared_${width}`);
    await context.close();
  }
});

test('ngừng chia sẻ: link cũ báo không dùng được', async ({ browser }) => {
  await user.goto(`/meal-plans/${planId}`);
  const box = user.locator('[data-plan-share]');
  await box.getByRole('button', { name: 'Stop sharing' }).click();
  await box.getByRole('button', { name: 'Stop sharing' }).last().click();
  await expect(box.getByRole('button', { name: 'Make a link' })).toBeVisible();
  const context = await browser.newContext();
  const page = await context.newPage();
  const status: number[] = [];
  page.on('response', (res) => { if (res.url().includes('/api/v1/shared-plans/')) status.push(res.status()); });
  await page.goto(new URL(link).pathname);
  await expect(page.locator('main')).toContainText('it has expired, or its owner stopped sharing');
  facts.set('statusAfterStop', status);
  expect(status).toContain(404);
  await context.close();
});
