// Ch.119: screenshots of the home, profile and recipe pages (direction D+) with fake API data.
// No Backend, ML or database. Start the web first: npx vite --port 5199 --strictPort
//   node scripts/dplus-pages-shots.mjs <output folder>
import { chromium } from '@playwright/test';
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';
const OUT = process.argv[2];
if (!OUT) throw new Error('output folder required');

const HEALTH = {
  gender: 'male', age: 30, heightCm: 170, weightKg: 61.8, activityLevel: 'light', goal: 'maintain',
  targetDailyCalories: 2150, calorieFloorApplied: false, bmi: 21.4, bmiCategory: 'normal', bodyFatPercentage: 18.6,
  bmrKcal: 1536, tdeeKcal: 2150, weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 21.4, warning: null },
  macroTargets: { proteinG: { min: 81, max: 161 }, proteinUpperLimitG: 175, fatG: { min: 48, max: 84 }, carbohydrateG: { min: 242, max: 349 },
    saturatedFatMaxG: 24, sodiumMaxMg: 2300, fiberMinG: 30, sugarMaxG: 53 },
  updatedAt: '2026-12-17T00:00:00.000Z',
};
const PROFILE = { displayName: null, dietaryFlags: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], maxCookMinutes: null, updatedAt: '2026-12-17T00:00:00.000Z' };
const RECIPE = {
  id: 105, name: 'japanese chicken curry', minutes: 55, category: 'main_dish', calories: 840, servings: 4, ratingsCount: 12,
  nutritionPdv: { total_fat_pdv: 46, saturated_fat_pdv: 55, sodium_pdv: 48, carbohydrates_pdv: 32, protein_pdv: 92, sugar_pdv: 18 },
  dietary: {}, tags: [], description: 'A mild home-style curry with potato and carrot.', yieldText: null, catalogue: 'foodcom',
  nutrition: { source: 'foodcom_grams', proteinG: 46, fatG: 30, saturatedFatG: 11, carbohydrateG: 96, sugarG: 9, fiberG: 5, sodiumMg: 1150, cholesterolMg: 120 },
  ingredients: ['chicken thighs', 'potatoes', 'carrots', 'onion', 'curry roux', 'rice'],
  ingredientLines: ['600 g boneless chicken thighs', '4 small potatoes, cubed', '2 carrots, sliced', '1 onion, sliced', '1 box Japanese curry roux', '4 cups cooked rice'],
  ingredientLinesMayOmitChoices: false, otherIngredientNames: [], imageUrl: null,
  illustration: { url: '/dish-photos/curry.jpg', kind: 'dish_type', title: 'Curry', author: 'Example author', license: 'CC BY 2.0', licenseUrl: null, pageUrl: 'https://commons.wikimedia.org/wiki/File:Curry.jpg' },
  steps: ['Brown the chicken in a pot with a little oil, then add the onion.', 'Add potato, carrot and water to cover. Simmer for 20 minutes.', 'Stir in the curry roux until melted, simmer 5 more minutes and serve over rice.'],
  estimatedMicronutrients: null,
};
const PLAN = {
  id: 'p1', startDate: '2026-12-17', days: 1, mealsPerDay: 1, targetDailyCalories: 2150, goal: 'maintain', strategy: 'slot-greedy+macro', swapAvailable: true,
  nutritionTargets: null, createdAt: '2026-12-17T00:00:00.000Z', notes: [], noteCodes: [],
  dayPlans: [{ dayIndex: 1, date: '2026-12-18', targetCalories: 2150, totalCalories: 840, deviationPct: -61, withinTolerance: false, estimatedProteinG: null, nutrition: null,
    items: [{ id: 'x', position: 0, slot: 'lunch', targetCalories: 700, recipeId: 105, recipeName: 'japanese chicken curry', category: 'main_dish', calories: 840, caloriesPerServing: 840, servings: 1, score: 1 }] }],
};

const browser = await chromium.launch();
const errors = [];
async function shoot(role, path, name, widths, then) {
  for (const width of widths) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
      const url = new URL(route.request().url()).pathname;
      const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
      if (url.endsWith('/auth/refresh')) {
        return role === 'user'
          ? json({ accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role: 'user' } })
          : json({ error: { code: 'unauthorized', message: 'x', details: null } }, 401);
      }
      if (url.endsWith('/me/health-profile')) return json(HEALTH);
      if (url.endsWith('/me/profile')) return json(PROFILE);
      if (url.endsWith('/recipes/105/similar')) return json({ items: [] });
      if (url.endsWith('/recipes/105/rating')) return json({ recipeId: 105, rating: null, updatedAt: null });
      if (url.endsWith('/recipes/105')) return json(RECIPE);
      if (url.endsWith('/meal-plans/p1/photos')) return json({ items: [] });
      if (url.endsWith('/meal-plans/p1')) return json(PLAN);
      return json({ items: [] });
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e}`));
    await page.goto(`${BASE}${path}`);
    if (then) await then(page);
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${name}_${width}.png`, fullPage: true });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(name, width, 'overflowPx', over);
    await ctx.close();
  }
}
await shoot('anonymous', '/', 'home', [1280, 390]);
await shoot('user', '/profile', 'profile', [1280, 390], (p) => p.getByRole('heading', { name: /^Current targets/ }).waitFor());
await shoot('user', '/meal-plans/p1', 'recipe', [1280, 390], async (p) => {
  await p.getByRole('link', { name: 'japanese chicken curry' }).click();
  await p.getByRole('heading', { name: 'Steps' }).waitFor();
});
console.log('page errors', errors.length, errors.slice(0, 3));
await browser.close();
