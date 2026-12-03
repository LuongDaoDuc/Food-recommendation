// Ch.66: two real browser tabs show one meal plan; tab 1 swaps a dish, then
// tab 2, which still shows the old dish, swaps it too. Real ML, Backend
// (:3100, dev-log) and PostgreSQL; a new Guest session that is ended at the end.
//   npm run dev -- --host 127.0.0.1   (VITE_API_PROXY=http://127.0.0.1:3100)
//   node scripts/two-tab-swap-check.mjs ../Report/report_assets/two_tab_swap_ch66.json
import { existsSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const OUT = process.argv[2];
if (!OUT) throw new Error('output file required');
if (existsSync(OUT)) throw new Error(`${OUT} exists: use another name`);
const BASE = process.env.WEB_BASE ?? 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const out = { generatedUtc: new Date().toISOString(), chromium: browser.version(), pageErrors: [] };
let context;
try {
  context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Ho_Chi_Minh' });
  const open = async () => {
    const page = await context.newPage();
    page.on('pageerror', (error) => out.pageErrors.push(String(error)));
    return page;
  };
  const row = (page) => page.locator('article.day').first().locator('tbody tr').first();
  /** Recipe id of the first dish on screen, from its link. */
  const dish = async (page) => Number((await row(page).getByRole('link').getAttribute('href')).split('/').pop());
  /** Click "Swap dish" on the first dish and wait for the answer. */
  const swap = async (page) => {
    const answer = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/replace'));
    await row(page).getByRole('button', { name: 'Swap dish' }).click();
    const response = await answer;
    await row(page).getByRole('button', { name: 'Swap dish' }).waitFor();
    const body = await response.json();
    return {
      sentRecipeId: response.request().postDataJSON()?.recipeId ?? null,
      status: response.status(), code: body.error?.code ?? null,
    };
  };
  /** The dish stored by the server, read without either page. */
  const stored = async (page) => {
    const token = await page.evaluate(() => localStorage.getItem('frs_guest_token'));
    const id = page.url().split('/').pop();
    const response = await context.request.get(`${BASE}/api/v1/meal-plans/${id}`, { headers: { 'X-Guest-Token': token } });
    return (await response.json()).dayPlans[0].items[0].recipeId;
  };

  const tab1 = await open();
  await tab1.goto(`${BASE}/`);
  await tab1.getByRole('button', { name: /Try without an account/ }).click();
  await tab1.getByRole('button', { name: 'Create meal plan' }).click();
  await tab1.waitForURL(/\/meal-plans\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await row(tab1).waitFor();

  const tab2 = await open();
  await tab2.goto(tab1.url());
  await row(tab2).waitFor();
  out.atStart = { tab1: await dish(tab1), tab2: await dish(tab2) };

  out.tab1Swap = await swap(tab1);
  await tab1.waitForFunction(
    (old) => !document.querySelector('article.day tbody tr a').getAttribute('href').endsWith(`/${old}`), out.atStart.tab1);
  out.afterTab1Swap = { tab1: await dish(tab1), tab2: await dish(tab2), stored: await stored(tab1) };

  out.tab2StaleSwap = await swap(tab2);
  await tab2.waitForFunction(
    (now) => document.querySelector('article.day tbody tr a').getAttribute('href').endsWith(`/${now}`), out.afterTab1Swap.stored);
  out.tab2Message = (await tab2.getByRole('alert').textContent()).trim();
  out.afterTab2StaleSwap = { tab2: await dish(tab2), stored: await stored(tab2) };

  out.tab2SecondSwap = await swap(tab2);
  out.storedAfterSecondSwap = await stored(tab2);
} finally {
  // Only the Guest session of this browser context.
  const page = context?.pages()[0];
  const token = page ? await page.evaluate(() => localStorage.getItem('frs_guest_token')).catch(() => null) : null;
  if (token) {
    const ended = await context.request.delete(`${BASE}/api/v1/guest/session`, { headers: { 'X-Guest-Token': token } });
    out.guestSessionEnded = ended.status();
  }
  await browser.close();
}
writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
