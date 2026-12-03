// Per-cuisine counts from the first 15 tags the API returns: LOWER BOUNDS.
const fs = require('fs');
const [,, input, output] = process.argv;
const base = 'http://127.0.0.1:8001';
const post = async (path, body) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  return Array.isArray(j) ? j : (j.items ?? j.recommendations ?? j.recipes ?? Object.values(j).find(Array.isArray));
};
const has = (r, c) => (r.tags || []).some((t) => t.toLowerCase().includes(c.replace(/_/g, '-')));
const count = (rows, cuisines) => Object.fromEntries(cuisines.map((c) => [c, rows.filter((r) => has(r, c)).length]));
(async () => {
  const data = JSON.parse(fs.readFileSync(input, 'utf8'));
  const out = { note: 'Tags are the first 15 of each recipe: every count is a lower bound.', combos: [], american: [], hybrid: [] };
  for (const run of data.runs) {
    const combo = run.cuisines.length > 1;
    if (!combo && run.cuisines[0] !== 'american') continue;
    const rows = await post('/recipes/batch', { recipeIds: run.dishes.map((d) => d.id) });
    if (combo) out.combos.push({ profile: run.profile, cuisines: run.cuisines, planned: run.plannedItems, perCuisine: count(rows, run.cuisines) });
    else {
      const which = {};
      for (const r of rows) for (const t of r.tags) if (t.toLowerCase().includes('american')) which[t] = (which[t] || 0) + 1;
      out.american.push({ profile: run.profile, planned: run.plannedItems, matchingTags: which, alsoMexican: count(rows, ['mexican']).mexican, alsoCanadian: count(rows, ['canadian']).canadian });
    }
  }
  const none = data.runs.find((r) => r.profile === 'maintain' && r.cuisines.length === 0);
  const seeds = none.dishes.slice(0, 3).map((d) => d.id);
  out.hybridSeeds = seeds;
  for (const c of ['italian', 'mexican', 'chinese', 'vietnamese', 'korean', 'thai']) {
    const without = await post('/recommendations/hybrid', { userId: 'cuisine-probe', seedRecipeIds: seeds, limit: 20 });
    const withC = await post('/recommendations/hybrid', { userId: 'cuisine-probe', seedRecipeIds: seeds, cuisines: [c], limit: 20 });
    out.hybrid.push({ cuisine: c, limit: 20, without: without.filter((r) => has(r, c)).length, with: withC.filter((r) => has(r, c)).length });
  }
  fs.writeFileSync(output, JSON.stringify(out, null, 2), { flag: 'wx' });
  for (const k of ['combos', 'american', 'hybrid']) for (const row of out[k]) console.log(k, JSON.stringify(row));
})().catch((e) => { console.error(e); process.exit(1); });
