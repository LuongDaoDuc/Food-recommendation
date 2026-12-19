// Ch.131: screenshots of recipe reports with fake API data (no Backend/ML): the report form on a recipe page,
// "Your reports", and the admin queue with one report under review plus the hidden list.
import { chromium } from '@playwright/test';
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';
const OUT = process.argv[2];
const RECIPE = {
  id: 7, name: 'lentil and spinach soup', minutes: 40, category: 'soup', calories: 310, nutritionPdv: {}, dietary: {},
  ingredients: ['lentils', 'spinach', 'onion'], tags: [], ratingsCount: 12, description: 'A thick soup for cold days.',
  steps: ['Rinse the lentils.', 'Simmer with onion for 25 minutes.', 'Stir in the spinach.'], yieldText: null,
  nutrition: null, ingredientLines: ['1 cup lentils', '2 cups spinach', '1 onion'], ingredientLinesMayOmitChoices: false,
  otherIngredientNames: [], estimatedMicronutrients: null, imageUrl: null, illustration: null, hiddenByAdmin: true,
};
const report = (id, name, category, message, extra = {}) => ({
  id, recipeId: 7, recipeName: name, category, message, status: 'open', recipeHidden: false, reply: null,
  createdAt: '2026-12-20T08:00:00.000Z', resolvedAt: null, reporter: 'guest', openForRecipe: 1, hiddenNow: false, ...extra,
});
const QUEUE = { page: 1, limit: 20, total: 2, open: 2, items: [
  report('r1', 'lentil and spinach soup', 'photo', 'The photo is a chocolate cake.', { reporter: 'account', openForRecipe: 2 }),
  report('r2', 'quick beef pho', 'translation', 'Bản dịch ghi "bò" thành "gà".'),
] };
const HIDDEN = { page: 1, limit: 20, total: 1, max: 1000, items: [
  { recipeId: 9, recipeName: 'easy chicken curry', reason: 'Ingredients list belongs to another recipe', hiddenAt: '2026-12-19T10:00:00.000Z' },
] };
const MINE = { page: 1, limit: 20, total: 2, items: [
  report('r1', 'lentil and spinach soup', 'photo', 'The photo is a chocolate cake.'),
  report('r3', 'easy chicken curry', 'ingredients', '', { status: 'resolved', recipeHidden: true, reply: 'Thank you. The ingredients were from another recipe, so we hid it.', resolvedAt: '2026-12-19T10:00:00.000Z' }),
] };
const browser = await chromium.launch();
for (const [w, h] of [[1280, 1300], [390, 2400]]) {
  for (const role of ['user', 'admin']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
      const url = new URL(route.request().url()).pathname;
      const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
      if (url.endsWith('/auth/refresh')) return json({ accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role } });
      if (url.endsWith('/recipes/7')) return json(RECIPE);
      if (url.endsWith('/recipes/7/reports/mine')) return json({ report: null });
      if (url.endsWith('/recipes/7/similar')) return json({ items: [] });
      if (url.endsWith('/recipes/7/rating')) return json({ recipeId: 7, rating: null, updatedAt: null });
      if (url.endsWith('/me/recipe-reports')) return json(MINE);
      if (url.endsWith('/admin/recipe-reports')) return json(QUEUE);
      if (url.endsWith('/admin/hidden-recipes')) return json(HIDDEN);
      return json({});
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (role === 'user') {
      await page.goto(`${BASE}/recipes/7`);
      await page.getByRole('button', { name: 'Report a problem' }).click();
      await page.getByLabel('The photo shows another dish').check();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}/ch131_recipe_report_${w}.png`, fullPage: true });
      await page.goto(`${BASE}/reports`);
      await page.locator('[data-report]').first().waitFor();
      await page.screenshot({ path: `${OUT}/ch131_my_reports_${w}.png`, fullPage: true });
    } else {
      await page.goto(`${BASE}/admin/reports`);
      await page.locator('[data-admin-report]').first().waitFor();
      await page.getByRole('button', { name: 'Review' }).first().click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${OUT}/ch131_admin_reports_${w}.png`, fullPage: true });
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    console.log(JSON.stringify({ w, role, overflow, errors }));
    await ctx.close();
  }
}
await browser.close();
