// Screenshots of recipe search + detail with Food.com photos, servings and gram
// nutrition (recipe_enrichment.csv). Needs ML :8001, Backend :3100, Vite :5173.
//   node scripts/recipe-enrichment-shots.mjs <outDir>
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'enrichment-shots';
mkdirSync(out, { recursive: true });
const base = process.env.UI_BASE ?? 'http://localhost:5173';
const browser = await chromium.launch();
const facts = {};
for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844]]) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(`${base}/recipes`);
  await page.getByRole('textbox').fill('chicken');
  await page.getByRole('button', { name: 'Tìm' }).click();
  await page.locator('article.recipe').first().waitFor();
  await page.waitForLoadState('networkidle');
  const cards = await page.locator('article.recipe').count();
  const thumbs = await page.locator('img.recipe-thumb').evaluateAll((els) =>
    els.map((e) => ({ loaded: e.complete && e.naturalWidth > 0 })));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  await page.screenshot({ path: join(out, `search_${name}.png`) });

  await page.goto(`${base}/recipes/38`);
  await page.getByRole('heading', { level: 2 }).waitFor();
  await page.waitForLoadState('networkidle');
  const photo = await page.locator('img.recipe-photo').evaluate((e) => e.complete && e.naturalWidth > 0).catch(() => false);
  const source = await page.locator('[data-nutrition-source]').getAttribute('data-nutrition-source');
  const meta = await page.locator('p.meta').first().textContent();
  const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  await page.screenshot({ path: join(out, `detail_${name}.png`), fullPage: true });
  facts[name] = {
    viewport: { width, height }, searchCards: cards, thumbnails: thumbs.length,
    thumbnailsLoaded: thumbs.filter((t) => t.loaded).length, searchHorizontalOverflow: overflow,
    detail: { recipeId: 38, photoLoaded: photo, nutritionSource: source, meta, horizontalOverflow: detailOverflow },
  };
  await page.close();
}
await browser.close();
writeFileSync(join(out, 'facts.json'), JSON.stringify({ generatedUtc: new Date().toISOString(), facts }, null, 2));
console.log(JSON.stringify(facts, null, 2));
