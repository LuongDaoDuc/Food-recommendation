/**
 * Ch.126: response time of GET /recipes/by-ingredients over HTTP (Backend + real
 * ML service). 24 fixed questions of 1-15 ingredients, one at a time, each once.
 *   SMOKE_BASE_URL=http://127.0.0.1:3100/api/v1 OUTPUT_NAME=pantry_timing_ch126.json node scripts/pantry-timing.mjs
 */
import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const name = process.env.OUTPUT_NAME;
if (!name || basename(name) !== name) throw new Error('Set OUTPUT_NAME to a plain file name.');
const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'Report', 'report_assets', name);
if (existsSync(file)) throw new Error(`${name} exists.`);

const FOODS = ['chicken', 'rice', 'tomato', 'onion', 'garlic', 'egg', 'milk', 'butter', 'flour', 'sugar', 'potato', 'carrot',
  'beef', 'salmon', 'spinach', 'cheese', 'lemon', 'ginger', 'olive oil', 'mushroom', 'tofu', 'shrimp', 'bean', 'basil'];
const SIZES = [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 10, 10, 12, 12, 15, 15, 15];
const rows = [];
for (const [i, size] of SIZES.entries()) {
  const foods = Array.from({ length: size }, (_, k) => FOODS[(i + k) % FOODS.length]);
  const t0 = performance.now();
  const res = await fetch(`${BASE}/recipes/by-ingredients?limit=20&ingredients=${encodeURIComponent(foods.join(','))}`);
  const body = await res.json();
  const ms = Math.round(performance.now() - t0);
  if (res.status !== 200) throw new Error(`status ${res.status}`);
  rows.push({ ingredients: size, ms, total: body.total, withAll: body.withAll });
}
const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
const out = { generatedUtc: new Date().toISOString(), queries: rows.length,
  medianMs: (sorted[11] + sorted[12]) / 2, maxMs: sorted.at(-1), rows };
writeFileSync(file, JSON.stringify(out, null, 1));
console.log(out.queries, out.medianMs, out.maxMs);
