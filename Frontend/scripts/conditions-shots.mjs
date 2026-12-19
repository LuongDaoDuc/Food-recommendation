// Ch.122: screenshots of health conditions on the meal plan page and in the profile form with fake API data (no Backend/ML).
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
  swapAvailable: true, healthConditions: process.env.CONDITIONS?.split(',') ?? ['hypertension', 'type2_diabetes', 'iron_deficiency', 'chronic_kidney_disease'], sideFoodShare: 0.1, createdAt: '2026-12-17T00:00:00.000Z', notes: [], noteCodes: [],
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

PHOTOS.bloodTypeFoods = { bloodType: 'A', items: [
  { recipeId: 101, recommended: ['Spinach', 'Onions'], avoid: ['Butter'] },
  { recipeId: 102, recommended: ['Romaine lettuce', 'Carrots'], avoid: [] },
  { recipeId: 103, recommended: ['Dark meat fish'], avoid: [] },
] };
// Ch.127: SHOT_CONDITIONS=a,b for the plan and the stored profile; foods to limit under two dishes.
if (process.env.SHOT_CONDITIONS) PLAN.healthConditions = process.env.SHOT_CONDITIONS.split(',');
PHOTOS.limitedFoods = PLAN.healthConditions.includes('gout')
  ? [{ recipeId: 102, condition: 'gout', foods: ['Beef', 'Alcohol'] }, { recipeId: 103, condition: 'gout', foods: ['Shellfish'] }] : null;
// Ch.129: a potassium limit on the plan page, one day of each result.
if (PLAN.healthConditions.includes('ckd_limit_potassium')) {
  PLAN.potassiumLimitMg = 2000;
  PHOTOS.micronutrients = [['within', 1840, 0], ['unknown', 1310, 1], ['above', 2260, 0]].map(([status, mg, dishesWithoutFigure], dayIndex) => ({
    dayIndex, dishes: 3, dishesWithEstimate: 3 - dishesWithoutFigure, sideFoods: 1, estimatedFromDishesWithEstimate: { potassium: mg },
    potassium: { limitMg: 2000, mg, dishesWithoutFigure, status },
  }));
}
const HEALTH = {
  gender: 'female', age: 28, heightCm: 160, weightKg: 55, activityLevel: 'moderate', goal: 'maintain', conditions: PLAN.healthConditions,
};
const HEALTH_METRICS = {
  ...HEALTH, bmi: 21.5, bmiCategory: 'Normal', bodyFatPercentage: 26.8, bodyFatCategory: 'Average', bmrKcal: 1249, tdeeKcal: 1936,
  targetDailyCalories: 1936, calorieFloorApplied: false, macroTargets: { ...PLAN.nutritionTargets, fiberMinG: 27, sugarMaxG: 48 },
  weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 21.5, warning: null }, updatedAt: '2026-12-01T00:00:00.000Z',
};
const PROFILE = { displayName: null, dietaryFlags: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], maxCookMinutes: null, bloodType: 'A', updatedAt: null };
let stored = false;
const browser = await chromium.launch();
for (const [w, h] of [[1280, 1400], [390, 2400]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const url = new URL(route.request().url()).pathname;
    const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
    if (url.endsWith('/auth/refresh')) return json({ accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role: 'user' } });
    if (url.endsWith('/meal-plans/p1/photos')) return json(PHOTOS);
    if (url.endsWith('/meal-plans/p1')) return json(PLAN);
    if (url.endsWith('/meal-plans')) return json({ items: [], page: 1, limit: 10, total: 0 });
    if (url.endsWith('/me/profile')) return json(PROFILE);
    if (url.endsWith('/me/health-profile')) return stored ? json(HEALTH_METRICS) : json({ code: 'health_profile_not_found', message: 'x' }, 404);
    if (url.includes('/translations') || url.endsWith('/recipe-translations')) return json({ items: [] });
    return json({});
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (process.env.UI_LANG === 'vi') await page.addInitScript(() => localStorage.setItem('frs_lang', 'vi'));
  await page.goto(`${BASE}/meal-plans/p1`);
  await page.locator('[data-plan-conditions]').waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${process.env.SHOT_TAG ?? "ch122"}_conditions_plan_${w}.png`, fullPage: true });
  console.log(w, 'plan overflowPx', await over(), 'errors', errors.length, errors.slice(0, 2));
  if (PLAN.potassiumLimitMg) {
    for (const i of [0, 1, 2]) {
      await page.locator(`#day-tab-${i}`).click();
      await page.locator(`#day-panel-${i} .day-label`).screenshot({ path: `${OUT}/${process.env.SHOT_TAG}_potassium_day${i}_${w}.png` });
    }
    stored = true;
    HEALTH_METRICS.potassiumLimitMg = 2000;
    await page.goto(`${BASE}/profile`);
    await page.locator('[data-potassium-limit]').first().waitFor();
    await page.locator('.profile-health').screenshot({ path: `${OUT}/${process.env.SHOT_TAG}_potassium_profile_${w}.png` });
    console.log(w, 'potassium overflowPx', await over(), 'errors', errors.length, errors.slice(0, 2));
    await ctx.close();
    stored = false;
    continue;
  }
  await page.goto(`${BASE}/profile`);
  await page.locator('[data-conditions-field]').scrollIntoViewIfNeeded();
  for (const i of [4, 7, 11]) await page.locator('[data-conditions-field] button').nth(i).click();
  await page.locator('[data-conditions-field]').locator('xpath=ancestor::form').screenshot({ path: `${OUT}/${process.env.SHOT_TAG ?? "ch122"}_conditions_form_${w}.png` });
  console.log(w, 'profile overflowPx', await over(), 'errors', errors.length, errors.slice(0, 2));
  if (process.env.SHOT_CONDITIONS) {
    await page.locator('.condition-subtypes select').last().selectOption('calcium_oxalate_stones');
    await page.locator('[data-blood-type-field]').locator('xpath=ancestor::form').screenshot({ path: `${OUT}/${process.env.SHOT_TAG}_blood_type_${w}.png` });
    stored = true;
    await page.goto(`${BASE}/meal-plans`);
    await page.locator('[data-doctor-consent]').waitFor({ timeout: 8000 });
    await page.locator('form.card').first().screenshot({ path: `${OUT}/${process.env.SHOT_TAG}_create_${w}.png` });
    console.log(w, 'create overflowPx', await over(), 'errors', errors.length, errors.slice(0, 2));
    stored = false;
  }
  await ctx.close();
}
await browser.close();
