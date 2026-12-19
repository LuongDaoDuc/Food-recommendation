// Ch.124-126: screenshots of the new account pages with fake API data (no Backend/ML).
//   node scripts/user-features-shots.mjs <out dir> [en|vi]   (WEB_BASE, default http://localhost:5199)
import { chromium } from '@playwright/test';
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';
const OUT = process.argv[2];
const LANG = process.argv[3] ?? 'en';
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

PLAN.name = 'Week with more fish';
PLAN.note = 'Buy salmon on Saturday. The granola can be made on Sunday for three mornings.';
const ILL = (f) => ({ url: `/dish-photos/${f}.jpg`, kind: 'dish_type', title: f, author: 'x', license: 'CC BY', licenseUrl: null, pageUrl: null });
const mine = (recipeId, recipeName, f, calories, minutes, category, extra = {}) => ({ recipeId, recipeName, category, calories, minutes, imageUrl: null, illustration: ILL(f), since: '2026-12-18T08:00:00.000Z', marked: true, rating: null, note: null, ...extra });
const SAVED = [mine(103, 'baked salmon with herbs', 'salmon', 830, 35, 'main_dish', { note: 'Half the salt is enough. Lemon instead of vinegar works too.' }), mine(101, 'spinach and feta omelet', 'omelet', 486, 15, 'breakfast'), mine(105, 'japanese chicken curry', 'curry', 840, 50, 'main_dish')];
const BLOCKED = [mine(120, 'liver and onions', 'stir-fry', 410, 30, 'main_dish'), mine(121, 'cold beet soup', 'curry', 180, 45, 'soup', { marked: false, rating: 2 })];
const RATED = [[103, 'baked salmon with herbs', 5, 'main_dish', 830], [105, 'japanese chicken curry', 4, 'main_dish', 840], [121, 'cold beet soup', 2, 'soup', 180]].map(([recipeId, recipeName, rating, category, calories]) => ({ recipeId, recipeName, rating, category, calories, updatedAt: '2026-12-18T08:00:00.000Z' }));
const list = (items) => ({ items, page: 1, limit: 20, total: items.length });
const summary = (id, name, f, calories, minutes) => ({ id, name, minutes, category: 'main_dish', calories, nutritionPdv: {}, servings: 4, imageUrl: null, illustration: ILL(f), dietary: {}, ingredients: [], tags: [], ratingsCount: 120 });
const PANTRY = { offset: 0, limit: 20, total: 41230, withAll: 412, unknown: [], items: [
  { ...summary(201, 'chicken rice with tomato', 'stir-fry', 520, 35), matchedTerms: 3, atHand: ['chicken breast', 'long-grain rice', 'tomatoes'], toBuy: [], unlistedIngredients: 0 },
  { ...summary(202, 'one pot chicken and rice', 'curry', 610, 50), matchedTerms: 3, atHand: ['chicken thighs', 'rice', 'tomatoes'], toBuy: ['onion'], unlistedIngredients: 0 },
  { ...summary(203, 'spanish style chicken', 'chicken-salad', 480, 60), matchedTerms: 3, atHand: ['chicken', 'rice', 'diced tomatoes'], toBuy: ['green pepper', 'garlic', 'saffron'], unlistedIngredients: 1 },
  { ...summary(204, 'tomato rice soup with chicken', 'stir-fry', 330, 40), matchedTerms: 3, atHand: ['chicken', 'rice', 'tomatoes'], toBuy: ['chicken stock', 'celery'], unlistedIngredients: 0 },
] };
const RECIPE = { ...summary(103, 'baked salmon with herbs', 'salmon', 830, 35), description: 'A simple weekday dinner.', steps: ['Heat the oven to 200 C.', 'Put the salmon on a tray with the herbs.', 'Bake for 15 minutes.'], yieldText: null,
  ingredients: ['salmon', 'dill', 'lemon', 'olive oil'], ingredientLines: ['600 g salmon fillet', '2 tablespoons dill', '1 lemon', '1 tablespoon olive oil'], ingredientLinesMayOmitChoices: false, otherIngredientNames: [], estimatedMicronutrients: null,
  nutrition: { source: 'foodcom_grams', proteinG: 33, fatG: 15, carbohydrateG: 18, saturatedFatG: 3, sodiumMg: 480, fiberG: 2, sugarG: 3, cholesterolMg: 60 } };
const places = [[0, 'breakfast', 'a1', 'spinach and feta omelet', false], [0, 'lunch', 'a2', 'grilled chicken salad with lime', true], [1, 'lunch', 'b2', 'japanese chicken curry', true], [1, 'dinner', 'b3', 'beef and broccoli stir fry', true], [2, 'lunch', 'c2', 'ginger pork stir fry', false]]
  .map(([dayIndex, slot, itemId, recipeName, fits], i) => ({ itemId, dayIndex, slot, recipeId: 300 + i, recipeName, fits, servings: fits ? 1 : 0.5, dayCalories: 2090 + i * 12, caloriesOff: false, offTargets: fits ? [] : [{ nutrient: 'fiber', direction: 'below' }, { nutrient: 'fat', direction: 'above' }] }));
const OVERVIEW = { date: '2026-12-19', today: { planId: 'p1', planName: PLAN.name, days: 3, day: PLAN.dayPlans[0], nutritionTargets: PLAN.nutritionTargets }, latestPlan: { id: 'p1', name: PLAN.name, startDate: PLAN.startDate, days: 3 }, checklist: { healthProfile: true, preferences: false, mealPlan: true, taste: false } };
const SHORT = { plans: 3, days: 8, nutrients: [{ nutrient: 'vitaminE', shortDays: 7, days: 8 }, { nutrient: 'potassium', shortDays: 6, days: 8 }, { nutrient: 'vitaminD', shortDays: 4, days: 8 }, { nutrient: 'iron', shortDays: 1, days: 8 }] };
const HEALTH = { gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain', conditions: [], bmi: 22.1, bmiCategory: 'Normal', bodyFatPercentage: 27.5, bodyFatCategory: 'Average', bmrKcal: 1297, tdeeKcal: 2011, targetDailyCalories: 2011, calorieFloorApplied: false, macroTargets: PLAN.nutritionTargets, weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 22.1, warning: null }, updatedAt: '2026-12-01T00:00:00.000Z' };
let overview = OVERVIEW;
const answer = (path, query, method) => {
  if (path.endsWith('/auth/refresh')) return { accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role: 'user' } };
  if (path.endsWith('/me/overview/nutrients')) return SHORT;
  if (path.endsWith('/me/overview')) return overview;
  if (path.endsWith('/me/health-profile')) return HEALTH;
  if (path.endsWith('/me/ratings')) return list(RATED);
  if (path.endsWith('/me/recipes')) return list(query.get('kind') === 'blocked' ? BLOCKED : SAVED);
  if (path.includes('/me/recipes/')) return { recipeId: 103, mark: 'favourite', note: SAVED[0].note };
  if (path.endsWith('/recipes/by-ingredients')) return PANTRY;
  if (path.endsWith('/recipe-translations')) return { items: [] };
  if (path.endsWith('/recipes/103/translation')) return { id: 103, language: 'vi', status: 'unavailable', reason: 'not_configured', content: null };
  if (path.endsWith('/recipes/103/rating')) return { recipeId: 103, rating: 5, updatedAt: null };
  if (path.endsWith('/recipes/103/similar')) return { items: [] };
  if (path.endsWith('/recipes/103')) return RECIPE;
  if (path.endsWith('/meal-plans/p1/photos')) return PHOTOS;
  if (path.endsWith('/meal-plans/p1/places')) return { recipeId: 103, refusal: null, places };
  if (path.endsWith('/meal-plans/p1/reuse')) return { plan: { ...PLAN, id: 'p2' }, keptDishes: 8, servingsChanged: 2, replaced: [{ dayIndex: 1, slot: 'lunch', from: 'japanese chicken curry', to: 'lentil curry', reason: 'restrictions' }] };
  if (path.endsWith('/meal-plans/p2')) return { ...PLAN, id: 'p2' };
  if (path.endsWith('/meal-plans/p2/photos')) return PHOTOS;
  if (path.endsWith('/meal-plans/p1')) return PLAN;
  if (path.endsWith('/meal-plans')) return list([{ ...PLAN, dayPlans: undefined }, { id: 'p0', startDate: '2026-12-10', days: 7, mealsPerDay: 4, targetDailyCalories: 2150, createdAt: '2026-12-10T03:00:00.000Z', name: null }]);
  return {};
};
const PAGES = [
  ['home', '/', async () => {}],
  ['home-empty', '/', async () => {}, { ...OVERVIEW, today: null, latestPlan: null, checklist: { healthProfile: false, preferences: false, mealPlan: false, taste: false } }],
  ['saved', '/recipes/saved', async () => {}],
  ['rated', '/recipes/rated', async () => {}],
  ['blocked', '/recipes/not-suggested', async () => {}],
  ['pantry', '/recipes?by=ingredients&have=chicken,%20rice,%20tomato', async () => {}],
  ['recipe', '/recipes/103', async () => {}],
  ['recipe-add', '/recipes/103', async (page) => { await page.locator('.recipe-actions button[aria-expanded]').click(); await page.locator('.places').waitFor(); }],
  ['plan', '/meal-plans/p1', async () => {}],
  ['plan-rebuild', '/meal-plans/p1', async (page) => { await page.locator('[data-plan-tool=rebuild]').click(); await page.locator('.keep-dish input').first().check(); }],
  ['plan-reuse', '/meal-plans/p1', async (page) => { await page.locator('[data-plan-tool=reuse]').click(); }],
  ['plan-reused', '/meal-plans/p1', async (page) => { await page.locator('[data-plan-tool=reuse]').click(); await page.locator('[data-plan-panel=reuse] button[type=submit]').click(); await page.locator('[data-reuse-note] summary').click(); }],
  ['plan-describe', '/meal-plans/p1', async (page) => { await page.locator('[data-plan-tool=describe]').click(); }],
  ['plans', '/meal-plans', async () => {}],
  ['conditions', '/conditions', async () => {}],
  ['account', '/account', async () => {}],
];
const only = process.env.ONLY?.split(',');
const browser = await chromium.launch();
for (const [w, h] of [[1280, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  await ctx.addInitScript((lang) => { try { localStorage.setItem('frs_lang', lang); } catch { /* no storage */ } }, LANG);
  await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer(url.pathname, url.searchParams, route.request().method())) });
  });
  for (const [name, path, act, data] of PAGES) {
    if (only && !only.includes(name)) continue;
    overview = data ?? OVERVIEW;
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(BASE + path);
    await page.locator('main h1').waitFor();
    await page.waitForTimeout(400);
    await act(page);
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const small = await page.evaluate(() => [...document.querySelectorAll('main a, main button, main input, main select, main summary')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.height < 23.5 || r.width < 23.5) && !el.closest('p, li p, dd'); })
      .map((el) => (el.textContent || el.getAttribute('aria-label') || el.tagName).slice(0, 30)));
    await page.screenshot({ path: `${OUT}/${name}_${w}_${LANG}.png`, fullPage: true });
    console.log(name, w, 'overflow', overflow, small.length ? 'small ' + JSON.stringify([...new Set(small)].slice(0, 6)) : '', errors.join(' | '));
    await page.close();
  }
  await ctx.close();
}
await browser.close();
