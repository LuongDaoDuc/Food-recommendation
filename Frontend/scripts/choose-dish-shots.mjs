// Ch.121: screenshots of "Choose own dish" on the meal plan page with fake API data (no Backend/ML).
// Plan data as in plan-dplus-shots.mjs (ch.119).
import { chromium } from '@playwright/test';
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';
const OUT = process.argv[2];
const n = (p, f, s, c, na) => ({ proteinG: p, fatG: f, saturatedFatG: s, carbohydrateG: c, sodiumMg: na });
const item = (id, pos, slot, recipeId, name, kcal, servings, nut, fiber) => ({
  id, position: pos, slot, targetCalories: 600, recipeId, recipeName: name, category: 'main_dish', calories: kcal,
  caloriesPerServing: Math.round(kcal / servings), servings, suggestedServings: servings, nutrition: nut, fiberG: fiber, sugarG: 8, score: 0.9,
});
const side = (key, name, portion, kcal, nut, fiber) => ({ key, fdcId: 1, name, portion, portions: 1, grams: 120, calories: kcal, ...nut, fiberG: fiber, sugarG: 3, alternatives: [] });
const day = (i, total, items, sides, nutrition, within = true) => ({
  dayIndex: i, date: `2026-12-${17 + i}`, targetCalories: 2150, totalCalories: total, deviationPct: Math.round((total / 2150 - 1) * 1000) / 10,
  withinTolerance: within, estimatedProteinG: null, nutrition, items, sideFoods: sides,
  fiberSugar: { fiberG: items.reduce((s, x) => s + x.fiberG, 0) + sides.reduce((s, x) => s + x.fiberG, 0), sugarG: 40, sugarPct: 7, fiberMinG: 30, sugarMaxG: 53, advice: [] },
});
const dn = (p, f, s, c, na, off = []) => ({ proteinG: p, fatG: f, saturatedFatG: s, carbohydrateG: c, sodiumMg: na, proteinPct: 20, fatPct: 30, carbohydratePct: 50, withinTargets: off.length === 0, offTargets: off });
const PLAN = {
  id: 'p1', startDate: '2026-12-17', days: 3, mealsPerDay: 3, targetDailyCalories: 2150, goal: 'maintain', strategy: 'slot-greedy+liked+macro+portions',
  swapAvailable: true, sideFoodShare: 0.1, createdAt: '2026-12-17T00:00:00.000Z', notes: [], noteCodes: [],
  nutritionTargets: { proteinG: { min: 81, max: 161 }, proteinUpperLimitG: 175, fatG: { min: 48, max: 84 }, carbohydrateG: { min: 242, max: 349 }, saturatedFatMaxG: 24, sodiumMaxMg: 2300, fiberMinG: 30 },
  dayPlans: [
    day(0, 2104, [
      item('a1', 0, 'breakfast', 101, 'spinach and feta omelet', 486, 1, n(31, 34, 12, 9, 620), 3),
      item('a2', 1, 'lunch', 102, 'grilled chicken salad with lime', 760, 1.5, n(48, 22, 5, 71, 540), 9),
      item('a3', 2, 'dinner', 103, 'baked salmon with herbs', 830, 1, n(33, 15, 3, 188, 480), 15),
    ], [side('apple', 'Apples, raw, with skin', '1 medium', 95, n(0.5, 0.3, 0.1, 25, 2), 4)], dn(113, 71, 20, 293, 1642)),
    day(1, 2066, [
      item('b1', 0, 'breakfast', 104, 'maple almond granola', 512, 1, n(14, 22, 3, 66, 180), 4),
      item('b2', 1, 'lunch', 105, 'japanese chicken curry', 840, 1, n(46, 30, 11, 96, 1150), 5),
      item('b3', 2, 'dinner', 106, 'beef and broccoli stir fry', 630, 1, n(38, 24, 8, 72, 720), 4),
    ], [side('almonds', 'Nuts, almonds', '1 oz (23 whole kernels)', 84, n(6, 14, 1, 6, 0), 4)], dn(104, 90, 23, 240, 2050, [{ nutrient: 'fat', direction: 'above' }, { nutrient: 'fiber', direction: 'below' }])),
    day(2, 2115, [
      item('c1', 0, 'breakfast', 107, 'herb omelet with tomatoes', 455, 1, n(28, 30, 10, 12, 560), 2),
      item('c2', 1, 'lunch', 108, 'ginger pork stir fry', 688, 1.25, n(44, 18, 5, 87, 820), 7),
      item('c3', 2, 'dinner', 109, 'salmon teriyaki bowl', 742, 1, n(49, 16, 3, 110, 820), 5),
    ], [side('atlantic_salmon_cooked', 'Fish, salmon, Atlantic, cooked', '3 oz', 230, n(18, 1, 0.3, 40, 4), 16)], dn(139, 65, 18, 249, 2204)),
  ],
};
const PHOTOS = { items: [
  [101, 'omelet'], [102, 'chicken-salad'], [103, 'salmon'], [104, 'granola'], [105, 'curry'], [106, 'stir-fry'], [107, 'omelet'], [108, 'stir-fry'], [109, 'salmon'],
].map(([id, f]) => ({ recipeId: id, imageUrl: null, illustration: { url: `/dish-photos/${f}.jpg`, kind: 'dish_type', title: f, author: 'x', license: 'CC BY', licenseUrl: null, source: null } })) };

const NAMES = ['shrimp pad thai', 'lemon chicken orzo soup', 'black bean burrito bowl', 'tuna nicoise salad',
  'turkey and vegetable chili', 'chicken caesar wrap', 'lentil and spinach curry', 'teriyaki tofu rice bowl'];
const FILES = ['stir-fry', 'chicken-salad', 'curry', 'salmon', 'curry', 'chicken-salad', 'curry', 'stir-fry'];
const CHOICES = {
  itemId: 'a2', recipeId: 102, dayOnTarget: true,
  choices: NAMES.map((name, i) => ({
    recipeId: 201 + i, name, category: 'main_dish', minutes: 30, cuisines: [], caloriesPerServing: i === 2 ? 380 : 700 + 10 * i,
    servings: i === 2 ? 2 : 1, calories: i === 2 ? 760 : 700 + 10 * i, imageUrl: null,
    illustration: { url: `/dish-photos/${FILES[i]}.jpg`, kind: 'dish_type', title: FILES[i], author: 'x', license: 'CC BY', licenseUrl: null, source: null },
  })),
};

const browser = await chromium.launch();
for (const [w, h] of [[1280, 1400], [390, 2600]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const url = new URL(route.request().url()).pathname;
    const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
    if (url.endsWith('/auth/refresh')) return json({ accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role: 'user' } });
    if (url.endsWith('/meal-plans/p1/photos')) return json(PHOTOS);
    if (url.endsWith('/choices')) return json(CHOICES);
    if (url.endsWith('/meal-plans/p1')) return json(PLAN);
    if (url.includes('/translations')) return json({ items: [] });
    return json({});
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${BASE}/meal-plans/p1`);
  await page.getByRole('tab', { name: /Day 2/ }).waitFor();
  await page.getByRole('button', { name: /^Choose own dish: grilled chicken salad/ }).click();
  await page.locator('[data-dish-choice]').first().waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/ch121_choose_${w}_open.png`, fullPage: true });
  await page.getByRole('button', { name: /^Show \d+ more$/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/ch121_choose_${w}_all.png`, fullPage: true });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const small = await page.evaluate(() => [...document.querySelectorAll('.dish-choices button, .dish-actions button')]
    .map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0 && (r.height < 24 || r.width < 24)).length);
  console.log(w, 'overflowPx', over, 'smallTargets', small, 'listed', await page.locator('[data-dish-choice]').count(), 'errors', errors.length, errors.slice(0, 2));
  await ctx.close();
}
await browser.close();
