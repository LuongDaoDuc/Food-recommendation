// Chapter 52 live check (real Backend + PostgreSQL after migration 20261130090000):
// a guest plan stores servings, PATCH changes one item, invalid values are rejected,
// then the guest session is ended (its plans are deleted).
//   node scripts/portions-live-check.mjs http://127.0.0.1:3106 ../Report/report_assets/portions_live_check_ch52.json
import { writeFileSync } from 'node:fs';

const [base = 'http://127.0.0.1:3106', out] = process.argv.slice(2);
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
const g = { ...json, 'x-guest-token': session.guestToken };
if (!session.guestToken) throw new Error(`guest session: ${JSON.stringify(session)}`);
const result = { generatedUtc: new Date().toISOString(), base, steps: [] };
try {
  const t0 = Date.now();
  const res = await api('/meal-plans', {
    method: 'POST', headers: g,
    body: JSON.stringify({
      days: 3, mealsPerDay: 3, startDate: '2026-12-01',
      health: { gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' },
      preferences: { dietaryFlags: ['vegan'] },
    }),
  });
  const plan = await res.json();
  result.steps.push({ step: 'create', status: res.status, ms: Date.now() - t0, strategy: plan.strategy,
    servings: plan.dayPlans?.flatMap((d) => d.items.map((i) => i.servings)),
    consistent: plan.dayPlans?.every((d) => d.items.every((i) => Math.abs(i.calories - i.caloriesPerServing * i.servings) < 0.06)) });
  if (res.status !== 201) throw new Error(`create ${res.status}: ${JSON.stringify(plan)}`);
  const day = plan.dayPlans[0];
  const item = day.items[0];
  const next = item.servings === 1.5 ? 1 : 1.5;
  const p = await api(`/meal-plans/${plan.id}/items/${item.id}`, { method: 'PATCH', headers: g, body: JSON.stringify({ servings: next }) });
  const after = await p.json();
  const changed = after.dayPlans[0];
  result.steps.push({ step: 'patch', status: p.status, from: item.servings, to: changed.items[0].servings,
    dayTotalBefore: day.totalCalories, dayTotalAfter: changed.totalCalories,
    expectedDelta: Math.round(item.caloriesPerServing * (next - item.servings) * 10) / 10 });
  const reread = await (await api(`/meal-plans/${plan.id}`, { headers: g })).json();
  result.steps.push({ step: 'reread', persisted: reread.dayPlans[0].items[0].servings === next });
  for (const bad of [3, 1.25]) {
    const r = await api(`/meal-plans/${plan.id}/items/${item.id}`, { method: 'PATCH', headers: g, body: JSON.stringify({ servings: bad }) });
    result.steps.push({ step: `patch_invalid_${bad}`, status: r.status, code: (await r.json()).code });
  }
  const rep = await api(`/meal-plans/${plan.id}/items/${item.id}/replace`, { method: 'POST', headers: g });
  const repPlan = await rep.json();
  result.steps.push({ step: 'replace', status: rep.status, servings: repPlan.dayPlans?.[0].items[0].servings });
} finally {
  const d = await api('/guest/session', { method: 'DELETE', headers: g });
  result.steps.push({ step: 'end_guest_session', status: d.status });
}
console.log(JSON.stringify(result, null, 1));
if (out) writeFileSync(out, JSON.stringify(result, null, 2), 'utf8');
