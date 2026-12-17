/**
 * Ch.115 (impeccable polish pass): screenshots of the parts that were changed,
 * in English and Vietnamese, at a desktop (1280 px) and a phone (390 px) width.
 *
 * One Guest session (no account, no e-mail): opens the meal plan form, creates a
 * plan, photographs the plan form and the first day card, then deletes the
 * session through Backend/scripts/ui-test-fixtures.ts ("cleanup").
 *
 * Needs ML, the Backend and Vite running (see playwright.config.ts).
 *   node scripts/polish-shots.mjs <output dir> [tag]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const OUT = resolve(process.argv[2] ?? 'test-results/polish-shots');
const TAG = process.argv[3] ?? 'after';
const BASE = process.env.WEB_BASE ?? 'http://127.0.0.1:5173';
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, mobile: { width: 390, height: 844 } };
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Ho_Chi_Minh' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
let guestId = '';
const shots = [];
try {
  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: /Try without an account/ }).click();
  await page.waitForURL(/\/meal-plans$/);
  guestId = (await page.evaluate(() => localStorage.getItem('frs_guest_token'))).split('.')[0];

  for (const lang of ['en', 'vi']) {
    await page.evaluate((l) => localStorage.setItem('frs_lang', l), lang);
    await page.goto(`${BASE}/meal-plans`);
    await page.locator('form').first().waitFor();
    for (const [vp, size] of Object.entries(VIEWPORTS)) {
      await page.setViewportSize(size);
      await page.waitForTimeout(200);
      const file = join(OUT, `${TAG}_plan_form_${lang}_${vp}.png`);
      await page.locator('form').first().screenshot({ path: file });
      shots.push(file);
    }
  }

  await page.evaluate(() => localStorage.setItem('frs_lang', 'en'));
  await page.goto(`${BASE}/meal-plans`);
  await page.setViewportSize(VIEWPORTS.desktop);
  const created = page.waitForResponse((r) => r.url().endsWith('/photos') && r.status() === 200, { timeout: 90_000 });
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await page.waitForURL(/\/meal-plans\/[0-9a-f-]{36}$/, { timeout: 90_000 });
  await created;
  const planUrl = page.url();

  for (const lang of ['en', 'vi']) {
    await page.evaluate((l) => localStorage.setItem('frs_lang', l), lang);
    await page.goto(planUrl);
    const day = page.locator('article.day').first();
    await day.waitFor();
    await page.waitForLoadState('networkidle');
    for (const [vp, size] of Object.entries(VIEWPORTS)) {
      await page.setViewportSize(size);
      await page.waitForTimeout(300);
      const head = join(OUT, `${TAG}_plan_head_${lang}_${vp}.png`);
      await page.screenshot({ path: head });
      const file = join(OUT, `${TAG}_plan_day_${lang}_${vp}.png`);
      await day.screenshot({ path: file });
      shots.push(head, file);
    }
  }
} finally {
  await browser.close();
  if (guestId) {
    const backend = resolve('..', 'Backend');
    const tsNode = join(backend, 'node_modules', 'ts-node', 'dist', 'bin.js');
    execFileSync(process.execPath, [tsNode, 'scripts/ui-test-fixtures.ts', 'cleanup', `polish${Date.now().toString(36)}`, guestId],
      { cwd: backend, stdio: 'ignore' });
  }
}
console.log(JSON.stringify({ shots: shots.length, pageErrors: errors }));
