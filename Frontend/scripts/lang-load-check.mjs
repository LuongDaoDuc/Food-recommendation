// Ch.106: the Vietnamese dictionary is a separate chunk (vi.js). In real
// Chromium, on a production build served by `vite preview`, checks that
//   - a page opened in English never downloads vi.js;
//   - a page opened with Vietnamese remembered never shows the English heading
//     (every text the h1 ever had is recorded by a MutationObserver);
//   - the EN -> VN switch downloads vi.js once and then shows Vietnamese.
// Build and serve first:
//   npx vite build --outDir <tmp> --emptyOutDir; npx vite preview --outDir <tmp> --port 5198 --strictPort
// then: node scripts/lang-load-check.mjs ../Report/report_assets/<name>_ch106.json
// Every /api call is answered here (anonymous visitor): no Backend, ML or database.
import { existsSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const OUT = process.argv[2];
if (!OUT) throw new Error('output file required');
if (existsSync(OUT)) throw new Error(`${OUT} exists: use another name`);
const BASE = process.env.WEB_BASE ?? 'http://localhost:5198';
const PATHS = ['/', '/login', '/methods'];
const RUNS = 5;
const EN = { '/': 'Meal plans that hit your calorie and macro targets', '/login': 'Sign in', '/methods': 'How the numbers are calculated' };

// Runs in the page before any script: every text the h1 has had, with its time.
const RECORD = () => {
  window.__h1 = [];
  const seen = () => {
    const h = document.querySelector('h1');
    const text = h?.textContent?.trim();
    const last = window.__h1[window.__h1.length - 1];
    if (text && text !== last?.text) window.__h1.push({ text, ms: Math.round(performance.now()) });
  };
  new MutationObserver(seen).observe(document, { subtree: true, childList: true, characterData: true });
};

const browser = await chromium.launch();
async function open(path, lang) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({
    status: 401, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'unauthorized', message: 'fake', details: null } }),
  }));
  if (lang) await context.addInitScript((l) => localStorage.setItem('frs_lang', l), lang);
  await context.addInitScript(RECORD);
  const page = await context.newPage();
  const js = [];
  page.on('request', (r) => { if (r.url().endsWith('.js')) js.push(new URL(r.url()).pathname); });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(BASE + path);
  await page.locator('h1').first().waitFor();
  await page.waitForLoadState('networkidle');
  return { context, page, js, errors };
}
const viLoaded = (js) => js.some((f) => /\/vi(-[\w-]+)?\.js$/.test(f));

const runs = [];
for (let i = 0; i < RUNS; i++) {
  for (const path of PATHS) {
    for (const lang of [null, 'vi']) {
      const { context, page, js, errors } = await open(path, lang);
      const h1 = await page.evaluate(() => window.__h1);
      runs.push({
        run: i + 1, path, remembered: lang ?? 'none', viJsDownloaded: viLoaded(js), h1Texts: h1.map((x) => x.text),
        firstH1Ms: h1[0]?.ms ?? null, englishShown: h1.some((x) => x.text === EN[path]), lang: await page.evaluate(() => document.documentElement.lang),
        errors,
      });
      await context.close();
    }
  }
}

// The switch: English page, press VN, time until the heading is Vietnamese.
const switches = [];
for (let i = 0; i < RUNS; i++) {
  const { context, page, js, errors } = await open('/login', null);
  const before = viLoaded(js);
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Tiếng Việt' }).click();
  await page.locator('h1', { hasText: 'Đăng nhập' }).waitFor();
  switches.push({
    run: i + 1, viJsBeforeSwitch: before, viJsAfterSwitch: viLoaded(js), msToVietnamese: Date.now() - t0,
    viJsRequests: js.filter((f) => /\/vi(-[\w-]+)?\.js$/.test(f)).length, errors,
  });
  await context.close();
}
await browser.close();

const english = runs.filter((r) => r.remembered === 'none');
const vietnamese = runs.filter((r) => r.remembered === 'vi');
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const summary = {
  englishPages: english.length,
  englishPagesThatDownloadedViJs: english.filter((r) => r.viJsDownloaded).length,
  vietnamesePages: vietnamese.length,
  vietnamesePagesThatShowedEnglishH1: vietnamese.filter((r) => r.englishShown).length,
  vietnamesePagesNotInVietnamese: vietnamese.filter((r) => r.lang !== 'vi').length,
  medianFirstH1MsEnglish: median(english.map((r) => r.firstH1Ms)),
  medianFirstH1MsVietnamese: median(vietnamese.map((r) => r.firstH1Ms)),
  switches: switches.length,
  medianSwitchMs: median(switches.map((s) => s.msToVietnamese)),
  pageErrors: [...runs, ...switches].reduce((n, r) => n + r.errors.length, 0),
};
writeFileSync(OUT, JSON.stringify({
  method: `Chromium (Playwright), production build served by vite preview on localhost (no network delay), API answered 401 (anonymous); ${RUNS} runs each of ${PATHS.join(', ')} with nothing / Vietnamese remembered, and ${RUNS} EN -> VN switches on /login. Times are performance.now() in the page (from navigation start) and wall-clock ms for the switch.`,
  summary, runs, switches,
}, null, 2));
console.log(JSON.stringify(summary, null, 2));
