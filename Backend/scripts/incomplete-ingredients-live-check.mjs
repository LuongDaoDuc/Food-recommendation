// Chapter 53 live check (real Backend + ML): Kaggle recipes whose ingredient
// list lost lines report missingIngredientLines, and a plan made with
// excludedIngredients contains none of them. A guest session is used and ended.
//   node scripts/incomplete-ingredients-live-check.mjs <base> <flaggedRecipeId> <out.json>
import { writeFileSync } from 'node:fs';

const [base = 'http://127.0.0.1:3106', flaggedId, out] = process.argv.slice(2);
if (!flaggedId) throw new Error('flaggedRecipeId is required');
const api = (path, init = {}) => fetch(`${base}/api/v1${path}`, init);
const json = { 'content-type': 'application/json' };

for (let i = 0; ; i += 1) {
  try {
    const r = await fetch(`${base}/api/v1/health/ready`);
    const ml = await fetch(process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001/health');
    if (r.ok && ml.ok && (await ml.json()).status === 'ready') break;
  } catch {}
  if (i > 90) throw new Error('backend/ML not ready');
  await new Promise((r) => setTimeout(r, 2000));
}

const session = await (await api('/guest/sessions', { method: 'POST' })).json();
if (!session.guestToken) throw new Error(`guest session: ${JSON.stringify(session)}`);
const g = { ...json, 'x-guest-token': session.guestToken };
const result = { generatedUtc: new Date().toISOString(), base, steps: [] };
const recipe = async (id) => {
  const r = await api(`/recipes/${id}`, { headers: g });
  return { status: r.status, body: await r.json() };
};
try {
  const flagged = await recipe(flaggedId);
  result.steps.push({ step: 'flagged_recipe_detail', id: Number(flaggedId), status: flagged.status,
    catalogue: flagged.body.catalogue, missingIngredientLines: flagged.body.missingIngredientLines,
    ingredientsListed: flagged.body.ingredients?.length });

  for (const excluded of [[], ['egg', 'nut', 'milk']]) {
    const t0 = Date.now();
    const res = await api('/meal-plans', {
      method: 'POST', headers: g,
      body: JSON.stringify({
        days: 3, mealsPerDay: 3, startDate: '2026-12-01',
        health: { gender: 'male', age: 30, heightCm: 175, weightKg: 72, activityLevel: 'moderate', goal: 'maintain' },
        preferences: { excludedIngredients: excluded },
      }),
    });
    const plan = await res.json();
    if (res.status !== 201) throw new Error(`create ${res.status}: ${JSON.stringify(plan)}`);
    const ids = plan.dayPlans.flatMap((d) => d.items.map((i) => i.recipeId));
    // One at a time: parallel detail calls were answered 503 by the busy ML service.
    const details = [];
    for (const id of ids) details.push(await recipe(id));
    result.steps.push({
      step: excluded.length ? 'plan_excluding_egg_nut_milk' : 'plan_without_exclusions',
      status: res.status, ms: Date.now() - t0, items: ids.length,
      kaggleItems: details.filter((d) => d.body.catalogue === 'foodcom_kaggle').length,
      itemsWithMissingLines: details.filter((d) => (d.body.missingIngredientLines ?? 0) > 0).length,
      detailStatuses: [...new Set(details.map((d) => d.status))],
    });
  }
} finally {
  const d = await api('/guest/session', { method: 'DELETE', headers: g });
  result.steps.push({ step: 'end_guest_session', status: d.status });
}
console.log(JSON.stringify(result, null, 1));
if (out) writeFileSync(out, JSON.stringify(result, null, 2), 'utf8');
