// Top 10 hybrid list with favourite cuisines (RecipeSummary.cuisines: all tags).
const fs = require('fs');
const output = process.argv[2];
const before = JSON.parse(fs.readFileSync('Report/report_assets/cuisine_tags_before_ch83.json', 'utf8'));
const seeds = before.hybridSeeds;
const post = async (path, body) => {
  const t = Date.now();
  const r = await fetch('http://127.0.0.1:8001' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  return { ms: Date.now() - t, items: Array.isArray(j) ? j : Object.values(j).find(Array.isArray) };
};
(async () => {
  const rows = [];
  const all = ['italian', 'mexican', 'chinese', 'indian', 'french', 'japanese', 'thai', 'mediterranean', 'american',
    'middle-eastern', 'spanish', 'greek', 'vietnamese', 'korean'];
  for (const cuisines of [...all.map((c) => [c]), ['vietnamese', 'korean'], ['vietnamese', 'korean', 'italian', 'mexican']]) {
    for (const excludedIngredients of [[], ['egg', 'nut', 'milk']]) {
      const plain = await post('/recommendations/hybrid', { userId: 'cuisine-probe', seedRecipeIds: seeds, limit: 10, excludedIngredients });
      const { ms, items } = await post('/recommendations/hybrid', { userId: 'cuisine-probe', seedRecipeIds: seeds, limit: 10, cuisines, excludedIngredients });
      const count = (list, c) => list.filter((i) => i.cuisines.includes(c)).length;
      rows.push({
        cuisines, excludedIngredients, ms, items: items.length, distinct: new Set(items.map((i) => i.id)).size,
        matchedWithoutChoice: plain.items.filter((i) => cuisines.some((c) => i.cuisines.includes(c))).length,
        matched: items.filter((i) => cuisines.some((c) => i.cuisines.includes(c))).length,
        perCuisine: Object.fromEntries(cuisines.map((c) => [c, count(items, c)])),
      });
      console.log(JSON.stringify(rows[rows.length - 1]));
    }
  }
  fs.writeFileSync(output, JSON.stringify({ seeds, limit: 10, note: 'one seed set; not an accuracy test', rows }, null, 2), { flag: 'wx' });
})().catch((e) => { console.error(e); process.exit(1); });
