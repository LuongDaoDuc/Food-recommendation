// Ch.56: which font files Chromium downloads for a page (the self-hosted
// Libre Franklin ships 5 unicode-range subsets; only the needed ones load).
// Serve the build first (npx vite preview --port 4179), then:
//   node scripts/font-requests.mjs ../Report/report_assets/font_requests_ch56.json
// The API is answered with 401, so only pages that need no data are measured.
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = process.env.WEB_BASE ?? 'http://localhost:4179';
const PAGES = ['/', '/login', '/register'];
const out = { generatedUtc: new Date().toISOString(), base: BASE, viewport: '1280x800', pages: {} };
const browser = await chromium.launch();
for (const path of PAGES) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.route('**/api/**', (r) => r.fulfill({
    status: 401, contentType: 'application/json', body: '{"code":"unauthorized","message":"x","details":null}',
  }));
  const page = await context.newPage();
  const fonts = [];
  page.on('response', async (res) => {
    if (!res.url().endsWith('.woff2')) return;
    const body = await res.body().catch(() => Buffer.alloc(0));
    fonts.push({ file: res.url().split('/').pop(), bytes: body.length });
  });
  await page.goto(BASE + path, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  const used = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  out.pages[path] = { fonts, totalBytes: fonts.reduce((s, f) => s + f.bytes, 0), bodyFontFamily: used };
  await context.close();
}
await browser.close();
writeFileSync(process.argv[2], JSON.stringify(out, null, 2));
for (const [p, v] of Object.entries(out.pages)) console.log(p, v.fonts.map((f) => `${f.file}:${f.bytes}`).join(' '), 'total', v.totalBytes);
