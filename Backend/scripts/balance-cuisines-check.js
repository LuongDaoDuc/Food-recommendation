// Recommendations without liked dishes (chapter 84, real ML service, whole catalogue):
// how many of 12 dishes match the favourite cuisines with and without balanceCuisines.
// Node script, repo root: node Backend/scripts/balance-cuisines-check.js <new file>.json
const fs = require('fs');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw new Error('Give the path of a new output file.');
const LIMIT = 12; // the list size of the web app
const ALL = ['italian', 'mexican', 'chinese', 'indian', 'french', 'japanese', 'thai', 'mediterranean', 'american',
  'middle-eastern', 'spanish', 'greek', 'vietnamese', 'korean'];
const CHOICES = [...ALL.map((c) => [c]), ['vietnamese', 'korean'], ['vietnamese', 'italian'],
  ['vietnamese', 'korean', 'italian', 'mexican'], ALL];
const SETTINGS = {
  none: {},
  target600: { targetCaloriesPerMeal: 600 },
  vegetarian: { dietary: ['vegetarian'] },
  eggNutMilk: { excludedIngredients: ['egg', 'nut', 'milk'] },
  max20: { maxCookMinutes: 20 },
};

const post = async (body) => {
  const started = Date.now();
  const r = await fetch('http://127.0.0.1:8001/recommendations/profile', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  const json = await r.json();
  return { ms: Date.now() - started, items: Array.isArray(json) ? json : Object.values(json).find(Array.isArray) };
};

(async () => {
  const rows = [];
  for (const [setting, extra] of Object.entries(SETTINGS)) {
    for (const cuisines of CHOICES) {
      const row = { setting, cuisines };
      for (const balance of [false, true]) {
        const { ms, items } = await post({
          ...extra, cuisines, limit: LIMIT, strict: true, ...(balance ? { balanceCuisines: true } : {}),
        });
        row[balance ? 'balanced' : 'plain'] = {
          ms, items: items.length, distinctIds: new Set(items.map((i) => i.id)).size,
          matched: items.filter((i) => cuisines.some((c) => i.cuisines.includes(c))).length,
          perCuisine: Object.fromEntries(cuisines.map((c) => [c, items.filter((i) => i.cuisines.includes(c)).length])),
          names: items.map((i) => i.name),
        };
      }
      rows.push(row);
      console.log(setting, cuisines.join('+').slice(0, 40), row.plain.matched, '->', row.balanced.matched,
        JSON.stringify(Object.values(row.balanced.perCuisine)));
    }
  }
  fs.writeFileSync(output, JSON.stringify({ generatedUtc: new Date().toISOString(), limit: LIMIT, settings: SETTINGS, rows }, null, 2), { flag: 'wx' });
})().catch((e) => { console.error(e); process.exit(1); });
