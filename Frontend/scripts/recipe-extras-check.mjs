/**
 * Looks at recipe pages on the real stack (report chapters 72-74): ingredient
 * lines, the "or" warning, and both kinds of stand-in photo, at desktop and
 * phone width. Needs Vite on :5173 (VITE_API_PROXY -> a running Backend + ML).
 * Read-only: anonymous pages, no account or plan is created.
 *
 *   OUTPUT_NAME=recipe_extras_browser_ch74.json node scripts/recipe-extras-check.mjs <screenshot folder> \
 *     lines=<id> choices=<id> same_name=<id> dish_type=<id>
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import { chromium } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { OUTPUT_NAME } = process.env;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);
const [shots, ...cases] = process.argv.slice(2);

const browser = await chromium.launch();
const out = { generatedAt: new Date().toISOString(), chromium: browser.version(), pages: [] };
try {
  for (const width of [1280, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const problems = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
    for (const entry of cases) {
      const [name, id] = entry.split('=');
      problems.length = 0;
      await page.goto(`http://127.0.0.1:5173/recipes/${id}`);
      await page.getByRole('heading', { name: /^Ingredients \(/ }).waitFor();
      const photo = page.locator('[data-illustration] img');
      let photoWidth = null;
      if (await photo.count()) {
        await photo.scrollIntoViewIfNeeded();
        // Lazy image: wait until it has loaded (or failed and was removed).
        await page.waitForFunction(() => {
          const img = document.querySelector('[data-illustration] img');
          return !img || (img.complete && img.naturalWidth > 0);
        }, undefined, { timeout: 20_000 });
        photoWidth = await photo.count() ? await photo.evaluate((img) => img.naturalWidth) : 0;
      }
      const text = async (selector) => {
        const found = page.locator(selector);
        return await found.count() ? (await found.first().innerText()).replace(/\s+/g, ' ') : null;
      };
      out.pages.push({
        name, id: Number(id), width,
        ingredients: await page.getByRole('heading', { name: /^Ingredients \(/ }).innerText(),
        amountsNote: await text('[data-ingredient-amounts]'),
        choicesWarning: await text('[data-ingredient-choices]'),
        illustration: await page.locator('[data-illustration]').count()
          ? await page.locator('[data-illustration]').getAttribute('data-illustration') : null,
        caption: await text('[data-illustration] figcaption'),
        photoNaturalWidth: photoWidth,
        horizontalOverflow: await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth),
        problems: [...problems],
      });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(shots, `${name}-${width}.png`), fullPage: false });
      if (name === 'choices') {
        await page.locator('[data-ingredient-choices]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shots, `${name}-list-${width}.png`) });
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}
writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
for (const page of out.pages) console.log(page);
