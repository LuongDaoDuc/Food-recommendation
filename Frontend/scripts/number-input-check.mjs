// Ch.64 (#7): what the number inputs show and what is sent to the API when a
// user empties them with the keyboard, in real Chromium.
// Start the web first (npx vite --port 5199 --strictPort), then:
//   node scripts/number-input-check.mjs ../Report/report_assets/<name>_ch64.json
// Every /api call is answered here (fake data): no Backend, ML or database.
// "sent" is therefore what the page sends, not how the Backend answers it.
import { existsSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const OUT = process.argv[2];
if (!OUT) throw new Error('output file required');
if (existsSync(OUT)) throw new Error(`${OUT} exists: use another name`);
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';

const HEALTH = {
  gender: 'female', age: 28, heightCm: 160, weightKg: 55, activityLevel: 'moderate', goal: 'maintain',
  targetDailyCalories: 2000, calorieFloorApplied: false, bmi: 21.5, bmiCategory: 'normal', bodyFatPercentage: 27,
  bmrKcal: 1300, tdeeKcal: 2000, weightProjection: {}, updatedAt: '2026-11-30T00:00:00.000Z',
  macroTargets: {
    proteinG: { min: 50, max: 100 }, fatG: { min: 40, max: 70 }, carbohydrateG: { min: 200, max: 300 },
    saturatedFatMaxG: 20, sodiumMaxMg: 2000,
  },
};
const PROFILE = {
  displayName: null, dietaryFlags: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [],
  maxCookMinutes: null, updatedAt: '2026-11-30T00:00:00.000Z',
};

// New text typed after the field is emptied: first keystroke, then the rest.
const FIELDS = {
  days: { role: 'user', path: '/meal-plans', label: 'Number of days', retype: '5' },
  mealsPerDay: { role: 'user', path: '/meal-plans', label: 'Meals per day', retype: '4' },
  age: { role: 'user', path: '/profile', label: 'Age (18–45)', retype: '30' },
  heightCm: { role: 'user', path: '/profile', label: 'Height (cm, 120–230)', retype: '170.5' },
  weightKg: { role: 'user', path: '/profile', label: 'Weight (kg, 30–300)', retype: '60.5' },
};
const ACTIONS = {
  '/meal-plans': [{ button: 'Create meal plan', method: 'POST', url: '/api/v1/meal-plans' }],
  '/profile': [
    { button: 'Save profile', method: 'PUT', url: '/api/v1/me/health-profile' },
    { button: 'Preview', method: 'POST', url: '/api/v1/nutrition/calculate' },
  ],
};

const browser = await chromium.launch();

async function open(path) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const sent = [];
  const pageErrors = [];
  await context.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const request = route.request();
    const url = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.endsWith('/auth/refresh')) {
      return json({
        accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z',
        user: { email: 'demo.user@example.test', role: 'user' },
      });
    }
    if (request.method() !== 'GET') {
      sent.push({ method: request.method(), url, body: request.postDataJSON() });
      return json({ error: { code: 'validation_error', message: 'fake', details: null } }, 400);
    }
    if (url.endsWith('/me/health-profile')) return json(HEALTH);
    if (url.endsWith('/me/profile')) return json(PROFILE);
    if (url.endsWith('/meal-plans')) return json({ items: [], page: 1, limit: 20, total: 0 });
    return json({});
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(BASE + path);
  return { context, page, sent, pageErrors };
}

/** Empty the field like a user does: focus, select all, Backspace. */
async function empty(page, label) {
  const input = page.getByLabel(label);
  await input.waitFor();
  await page.waitForTimeout(500); // stored data has arrived
  await input.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  return input;
}

const out = { generatedUtc: new Date().toISOString(), base: BASE, chromium: browser.version(), fields: {} };
try {
  for (const [name, field] of Object.entries(FIELDS)) {
    const result = { path: field.path, label: field.label, actions: {} };
    {
      const { context, page, pageErrors } = await open(field.path);
      const input = await empty(page, field.label);
      result.shownAfterEmpty = await input.inputValue();
      await page.keyboard.type(field.retype, { delay: 30 });
      result.retyped = field.retype;
      result.shownAfterRetype = await input.inputValue();
      result.pageErrors = pageErrors;
      await context.close();
    }
    for (const action of ACTIONS[field.path]) {
      const { context, page, sent } = await open(field.path);
      const input = await empty(page, field.label);
      await page.getByRole('button', { name: action.button, exact: true }).click();
      await page.waitForTimeout(500);
      const request = sent.find((r) => r.method === action.method && r.url === action.url);
      result.actions[action.button] = {
        sent: Boolean(request),
        sentValue: request ? request.body[name] ?? null : undefined,
        valid: await input.evaluate((el) => el.validity.valid),
        browserMessage: await input.evaluate((el) => el.validationMessage),
        focused: await input.evaluate((el) => el === document.activeElement),
      };
      await context.close();
    }
    out.fields[name] = result;
    console.log(name, JSON.stringify(result));
  }
} finally {
  await browser.close();
}
writeFileSync(OUT, JSON.stringify(out, null, 2));
