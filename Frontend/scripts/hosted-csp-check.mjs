// Ch.175: what the page policy (Content-Security-Policy) blocks on the build that the Backend serves. The dev server
// and `vite preview` send no policy, so the other browser tests never meet it. In real Chromium:
//   - a visitor, a demo Premium user and a demo administrator open the pages that need no recipe, ticket or token, and
//     every "securitypolicyviolation" of the browser is listed;
//   - on /admin/sponsored a picture is picked in each form and its preview must be drawn, then one is saved and must
//     show on its card.
// Use a scratch database. Start the hosted build in Backend/ (PUBLIC_NO_DOTENV=1, DATABASE_URL = the scratch server):
//   npx ts-node --transpile-only scripts/public-host.ts start --local --no-ml --port 3290
// then here, with UI_NO_DOTENV=1 and DATABASE_URL = the food_rec_public database of that server:
//   WEB_BASE=http://127.0.0.1:3290 node scripts/hosted-csp-check.mjs ../Report/report_assets/<name>.json
// Without the ML service the recipe pages show an error, so recipe photos are not covered.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const OUT = process.argv[2];
if (!OUT) throw new Error('output file required');
if (existsSync(OUT)) throw new Error(`${OUT} exists: use another name`);
if (process.env.UI_NO_DOTENV !== '1' || !process.env.DATABASE_URL) throw new Error('Set UI_NO_DOTENV=1 and DATABASE_URL (a scratch database).');
const BASE = process.env.WEB_BASE ?? 'http://127.0.0.1:3290';
const policy = (await fetch(`${BASE}/`, { headers: { accept: 'text/html' } })).headers.get('content-security-policy');
if (!policy) throw new Error(`${BASE} sends no Content-Security-Policy; start the hosted build.`);

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = resolve(WEB, '..', 'Backend');
const PICTURE = join(WEB, 'public', 'dish-photos', 'carrot-cake.jpg');
const fixture = (...args) => JSON.parse(execFileSync(
  process.execPath,
  [join(BACKEND, 'node_modules', 'ts-node', 'dist', 'bin.js'), '--transpile-only', 'scripts/ui-test-fixtures.ts', ...args],
  { cwd: BACKEND, encoding: 'utf8' },
).trim().split(/\r?\n/).pop());

const RUN = Date.now().toString(36);
const USER = `demo.user.${RUN}.csp@example.com`;
const ADMIN = `demo.admin.${RUN}.csp@example.com`;
const pages = [];
const pictures = [];
let savedPictureShown = false;

const browser = await chromium.launch();
async function open(lang) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  if (lang) await context.addInitScript((l) => localStorage.setItem('frs_lang', l), lang);
  await context.addInitScript(() => {
    window.__blocked = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__blocked.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  return context.newPage();
}
/** Inside the app, so that many pages cost one /auth/refresh (30 per minute per address). */
async function visit(page, who, path) {
  await page.evaluate((p) => {
    window.__blocked = [];
    history.pushState({}, '', p);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await record(page, who, path);
}
async function record(page, who, path) {
  await page.waitForTimeout(500); // the code of the page, its data and its pictures
  await page.locator('h1').first().waitFor({ timeout: 3000 }).catch(() => undefined); // none on a page that only shows an error
  const seen = await page.evaluate(() => ({ at: location.pathname, h1: document.querySelector('h1')?.textContent?.trim() ?? null, blocked: window.__blocked }));
  pages.push({ who, path, opened: seen.at === new URL(path, BASE).pathname, h1: seen.h1, blocked: [...new Set(seen.blocked)] });
}
async function signIn(page, email, password) {
  await page.goto(`${BASE}/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname !== '/login');
}
async function confirmPassword(page, password) {
  const dialog = page.getByRole('dialog', { name: 'Confirm your password' });
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Confirm password' }).click();
  await dialog.waitFor({ state: 'detached' });
}
/** 0 when the browser refused or could not read the picture. */
const drawnWidth = (picture) => picture.evaluate(async (img) => { await img.decode().catch(() => undefined); return img.naturalWidth; });
/** Picks a picture in the open form and reports whether the browser draws the preview. */
async function pick(page, form, box) {
  await page.evaluate(() => { window.__blocked = []; });
  const field = box.locator('.sp-image-field');
  await field.locator('input[type=file]').setInputFiles(PICTURE);
  const preview = field.locator('img.sp-thumb');
  await preview.waitFor({ state: 'attached' });
  const width = await drawnWidth(preview);
  pictures.push({ form, previewShown: width > 0, blocked: [...new Set(await page.evaluate(() => window.__blocked))] });
  if (process.env.SHOTS_DIR) await field.screenshot({ path: join(process.env.SHOTS_DIR, `preview_${pictures.length}.png`) });
}

try {
  fixture('reset-rate-limits');
  const userPassword = fixture('user', USER).password;
  fixture('premium', USER);
  const { planId } = fixture('user-plan', USER);
  const adminPassword = fixture('admin', ADMIN).password;

  const visitor = await open();
  await visitor.goto(`${BASE}/`);
  await record(visitor, 'visitor', '/');
  for (const path of ['/login', '/register', '/verify-email', '/forgot-password', '/reset-password', '/recipes', '/methods', '/privacy',
    '/terms', '/refunds', '/pricing', '/conditions', '/shared/none', '/no-such-page']) await visit(visitor, 'visitor', path);
  const vietnamese = await open('vi');
  await vietnamese.goto(`${BASE}/`);
  await record(vietnamese, 'visitor (Vietnamese)', '/');

  const user = await open();
  await signIn(user, USER, userPassword);
  for (const path of ['/', '/recommendations', '/meal-plans', `/meal-plans/${planId}`, '/recipes/saved', '/recipes/rated', '/recipes/not-suggested',
    '/reports', '/support', '/profile', '/account', '/offers', '/notifications', '/pricing']) await visit(user, 'user', path);

  const admin = await open();
  await signIn(admin, ADMIN, adminPassword);
  for (const path of ['/admin', '/admin/reports', '/admin/support', '/admin/health', '/admin/plan-feedback', '/admin/activity',
    '/admin/announcements', '/admin/plans', '/admin/revenue', '/account', '/admin/sponsored']) await visit(admin, 'admin', path);

  for (const [button, form] of [['New sponsor', '[data-sponsor-form]'], ['New product', '[data-product-form]'], ['New campaign', '[data-campaign-form]']]) {
    await admin.getByRole('button', { name: button }).click();
    await pick(admin, button, admin.locator(form));
  }
  for (const [button, card] of [['Change logo', '[data-sponsor]'], ['Change picture', '[data-sponsored-product-row]'], ['Change picture', '[data-campaign]']]) {
    const first = admin.locator(card).first();
    await first.getByRole('button', { name: button }).click();
    await pick(admin, `${button} ${card}`, first);
  }

  // Saved for real, the picture comes from the API of the same address.
  const card = admin.locator('[data-sponsor]').first();
  await card.getByLabel('Reason for the audit log').fill('Hosted build check');
  await card.getByRole('button', { name: 'Change logo' }).click();
  await confirmPassword(admin, adminPassword);
  const saved = card.locator('img.sp-thumb[src*="/api/"]');
  await saved.waitFor({ state: 'attached' });
  savedPictureShown = await drawnWidth(saved) > 0;
} finally {
  await browser.close();
  fixture('cleanup', RUN);
}

const result = {
  generatedUtc: new Date().toISOString(), base: BASE, policy,
  pagesOpened: pages.filter((p) => p.opened).length, pagesTotal: pages.length, pagesWithBlocked: pages.filter((p) => p.blocked.length > 0).length,
  previewsShown: pictures.filter((p) => p.previewShown).length, previewsTotal: pictures.length, savedPictureShown,
  pictures, pages: pages.map((p) => ({ ...p, path: p.path.replace(/[0-9a-f-]{36}/, ':id') })),
};
writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
console.log(`pages ${result.pagesOpened}/${result.pagesTotal} opened, ${result.pagesWithBlocked} with something blocked; previews ${result.previewsShown}/${result.previewsTotal} shown; saved picture shown: ${savedPictureShown}`);
for (const p of [...pages.filter((x) => !x.opened || x.blocked.length > 0), ...pictures]) console.log(' ', JSON.stringify(p));
if (result.pagesWithBlocked > 0 || result.previewsShown < result.previewsTotal || result.pagesOpened < result.pagesTotal || !savedPictureShown) process.exitCode = 1;
