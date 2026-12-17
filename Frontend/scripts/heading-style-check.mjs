// Ch.105: the computed style of every heading on the main pages, in real
// Chromium, so that a change of heading levels (page title h2 -> h1, and every
// other heading one level up) can be checked to leave the look unchanged.
// Start the web first (npx vite --port 5199 --strictPort), then:
//   node scripts/heading-style-check.mjs ../Report/report_assets/<name>_ch105.json
//   node scripts/heading-style-check.mjs --compare <before.json> <after.json> <out.json>
// Every /api call is answered here (fake data): no Backend, ML or database.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

if (process.argv[2] === '--compare') {
  const [before, after, out] = process.argv.slice(3).map((p, i) => (i < 2 ? JSON.parse(readFileSync(p, 'utf8')) : p));
  if (existsSync(out)) throw new Error(`${out} exists: use another name`);
  const STYLE = ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'marginTop', 'marginBottom', 'textTransform', 'x', 'y', 'width', 'height'];
  const pages = [];
  for (const b of before.pages) {
    const a = after.pages.find((p) => p.name === b.name);
    const differences = [];
    if (!a || a.headings.length !== b.headings.length) {
      differences.push({ count: { before: b.headings.length, after: a?.headings.length ?? null } });
    } else {
      b.headings.forEach((hb, i) => {
        const ha = a.headings[i];
        if (ha.text !== hb.text) differences.push({ index: i, text: { before: hb.text, after: ha.text } });
        for (const key of STYLE) if (ha[key] !== hb[key]) differences.push({ index: i, text: hb.text, key, before: hb[key], after: ha[key] });
      });
    }
    pages.push({
      name: b.name, headings: b.headings.length,
      levels: b.headings.map((h, i) => `${h.tag}->${a?.headings[i]?.tag ?? '?'}`),
      h1Before: b.headings.filter((h) => h.tag === 'h1').length,
      h1After: a ? a.headings.filter((h) => h.tag === 'h1').length : null,
      differences,
    });
  }
  const summary = {
    pages: pages.length,
    headings: pages.reduce((n, p) => n + p.headings, 0),
    pagesWithDifferences: pages.filter((p) => p.differences.length).map((p) => p.name),
    pagesWithoutExactlyOneH1After: pages.filter((p) => p.h1After !== 1).map((p) => p.name),
  };
  writeFileSync(out, JSON.stringify({ method: before.method, summary, pages }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

const OUT = process.argv[2];
if (!OUT) throw new Error('output file required');
if (existsSync(OUT)) throw new Error(`${OUT} exists: use another name`);
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';

const METRICS = {
  bmi: 22.1, bmiCategory: 'normal', bodyFatPercentage: 27.5, bodyFatCategory: 'average', bmrKcal: 1297, tdeeKcal: 2011,
  targetDailyCalories: 2011, calorieFloorApplied: false,
  macroTargets: {
    proteinG: { min: 50, max: 93 }, proteinUpperLimitG: 176, fatG: { min: 45, max: 67 },
    carbohydrateG: { min: 226, max: 327 }, saturatedFatMaxG: 22, sodiumMaxMg: 2000,
  },
  weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 22.1, warning: null },
};
const HEALTH = {
  gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain',
  ...METRICS, updatedAt: '2026-12-01T00:00:00.000Z',
};
const PROFILE = {
  displayName: null, dietaryFlags: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [],
  maxCookMinutes: null, updatedAt: '2026-12-01T00:00:00.000Z',
};
const RECIPE = {
  id: 43, name: 'test stew', minutes: 30, category: 'main_dish', calories: 300,
  nutritionPdv: {}, dietary: {}, ingredients: ['beef', 'onion'], tags: [], ratingsCount: 0,
  description: 'A stew.', steps: ['Brown the beef.', 'Add the onion.'], yieldText: null, nutrition: null,
  ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
  estimatedMicronutrients: {
    source: 'usda_fdc_estimate',
    perServing: {
      vitaminA: 135, vitaminC: 0.0709, vitaminD: null, vitaminE: 0.87, vitaminB6: 0.0951, folate: 33.4,
      vitaminB12: 0.537, calcium: 118, iron: 1.43, magnesium: 41.2, zinc: 0.949, potassium: 262,
    },
  },
};
const SUMMARY = { id: 44, name: 'other stew', minutes: 20, category: 'main_dish', calories: 280, nutritionPdv: {}, dietary: {}, tags: [], ingredients: ['beef'], ratingsCount: 0 };
const DAY = {
  dayIndex: 0, date: '2026-12-01', targetCalories: 2000, totalCalories: 1950, deviationPct: -2.5,
  withinTolerance: true, estimatedProteinG: null, nutrition: null,
  items: [
    { id: 'a', position: 0, slot: 'breakfast', targetCalories: 500, recipeId: 1, recipeName: 'Oats',
      category: 'breakfast', calories: 450, caloriesPerServing: 300, servings: 1.5, score: 0.9 },
    { id: 'b', position: 1, slot: 'lunch', targetCalories: 800, recipeId: 2, recipeName: 'Stew',
      category: 'main_dish', calories: 800, caloriesPerServing: 800, servings: 1, score: 0.9 },
  ],
};
const PLAN = {
  id: 'plan-1', startDate: '2026-12-01', days: 1, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain',
  strategy: 'slot-greedy+macro+portions', nutritionTargets: null, swapAvailable: true,
  notes: ['A note about this plan.'], noteCodes: [], dayPlans: [DAY],
};
const PAGE = (items) => ({ items, page: 1, limit: 20, total: items.length });

function answer(url, role) {
  if (url.endsWith('/auth/refresh')) {
    if (role === 'anonymous') return [401, { error: { code: 'unauthorized', message: 'fake', details: null } }];
    return [200, {
      accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z',
      user: { email: 'demo.user@example.test', role },
    }];
  }
  if (url.endsWith('/me/health-profile')) return [200, HEALTH];
  if (url.endsWith('/nutrition/calculate')) return [200, METRICS];
  if (url.endsWith('/me/profile')) return [200, PROFILE];
  if (url.endsWith('/me/ratings')) return [200, PAGE([])];
  if (url.endsWith('/auth/sessions')) return [200, { items: [] }];
  if (url.endsWith('/meal-plans')) {
    return [200, PAGE([{ id: 'plan-1', startDate: '2026-12-01', days: 1, mealsPerDay: 2, targetDailyCalories: 2000, createdAt: '2026-12-01T00:00:00.000Z' }])];
  }
  if (url.endsWith('/meal-plans/plan-1/photos')) return [200, { items: [], micronutrients: [] }];
  if (url.endsWith('/meal-plans/plan-1')) return [200, PLAN];
  if (url.endsWith('/recipes/43/similar')) return [200, { items: [SUMMARY] }];
  if (url.endsWith('/recipes/43/rating')) return [200, { rating: null }];
  if (url.endsWith('/recipes/43')) return [200, RECIPE];
  if (url.endsWith('/recommendations')) return [200, { items: [SUMMARY], strategy: 'hybrid' }];
  if (url.includes('/admin/') && /\/(users|audit-events|email-outbox)$/.test(url)) return [200, PAGE([])];
  if (url.endsWith('/admin/stats')) {
    return [200, { users: 2, admins: 1, active: 2, disabled: 0, unverified: 0, lockedNow: 0, activeSessions: 1,
      mealPlans: 1, ratings: 0, auditEventsLast24h: 0, emailDeadLetter: 0 }];
  }
  if (url.endsWith('/admin/ml-status')) return [200, { status: 'ready', recipes: 517985, checkedAt: '2026-12-15T00:00:00.000Z' }];
  if (url.endsWith('/admin/email-outbox/summary')) {
    return [200, { byStatus: {}, deadLetterLast24h: 0, deadLetterErrors: [], oldestWaitingAt: null }];
  }
  return [200, {}];
}

const PAGES = [
  { name: 'home', role: 'anonymous', path: '/' },
  { name: 'login', role: 'anonymous', path: '/login' },
  { name: 'register', role: 'anonymous', path: '/register' },
  { name: 'forgot_password', role: 'anonymous', path: '/forgot-password' },
  { name: 'methods', role: 'anonymous', path: '/methods' },
  { name: 'not_found', role: 'anonymous', path: '/no-such-page' },
  { name: 'recipe_detail', role: 'anonymous', path: '/recipes/43' },
  { name: 'profile', role: 'user', path: '/profile', preview: true, info: true },
  { name: 'account', role: 'user', path: '/account' },
  { name: 'meal_plans', role: 'user', path: '/meal-plans' },
  { name: 'meal_plan_detail', role: 'user', path: '/meal-plans/plan-1', info: true },
  { name: 'recommendations', role: 'user', path: '/recommendations' },
  { name: 'admin', role: 'admin', path: '/admin' },
];

const browser = await chromium.launch();
const result = [];
for (const spec of PAGES) {
  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport: vp });
    await context.route((url) => url.pathname.startsWith('/api/'), (route) => {
      const [status, body] = answer(new URL(route.request().url()).pathname, spec.role);
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(BASE + spec.path);
    await page.locator('main h1, main h2').first().waitFor({ timeout: 20000 }).catch(async (e) => { throw new Error(spec.name + ': ' + e.message + ' ' + errors.join(' | ') + ' MAIN: ' + (await page.locator('body').innerText()).slice(0, 300)); });
    await page.waitForLoadState('networkidle');
    if (spec.preview) await page.getByRole('button', { name: 'Preview' }).click().then(() => page.getByText('Preview (not saved)').waitFor());
    if (spec.info) {
      await page.locator('main button.info-button, main button[data-info]').first().click({ timeout: 10000 }).catch(async (e) => {
        throw new Error(`${spec.name}: ${e.message} ${errors.join(' | ')} MAIN: ${(await page.locator('main').innerText()).slice(0, 400)}`);
      });
      await page.locator('.info-head').first().waitFor();
    }
    await page.waitForTimeout(300);
    const headings = await page.$$eval('body h1, body h2, body h3, body h4, body h5, body h6', (els) => els.map((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(), text: el.textContent.trim().slice(0, 80),
        fontSize: s.fontSize, fontWeight: s.fontWeight, lineHeight: s.lineHeight, letterSpacing: s.letterSpacing,
        marginTop: s.marginTop, marginBottom: s.marginBottom, textTransform: s.textTransform,
        x: Math.round(r.x), y: Math.round(r.y + window.scrollY), width: Math.round(r.width), height: Math.round(r.height),
      };
    }));
    result.push({ name: `${spec.name}_${vp.width}`, path: spec.path, role: spec.role, errors, headings });
    await context.close();
  }
}
await browser.close();
writeFileSync(OUT, JSON.stringify({
  method: 'Chromium (Playwright), Vite dev server, every /api call answered with fixed fake data; computed style and box of every h1-h6 on 13 pages at 1280 and 390 px',
  pages: result,
}, null, 2));
console.log(result.map((p) => `${p.name}: ${p.headings.length} headings, ${p.errors.length} errors`).join('\n'));
