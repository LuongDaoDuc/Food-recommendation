/**
 * Chapter 122: ingredient names of real dishes next to the blood type food the
 * matcher gives them, for checking by hand. The dishes are those of the plans
 * in a holdout result file (read-only: POST /recipes/batch of the ML service).
 *
 *   SOURCE=blood_type_dev_ch122.json OUTPUT_NAME=blood_type_names_ch122.json npx ts-node --transpile-only scripts/blood-type-name-sample.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bloodTypeRule } from '../src/meal-plans/blood-type-foods';

const ASSETS = join(__dirname, '..', '..', 'Report', 'report_assets');
const FILE = join(ASSETS, process.env.OUTPUT_NAME ?? '');
if (!process.env.OUTPUT_NAME || existsSync(FILE)) throw new Error('Set OUTPUT_NAME to a new file name.');

async function main() {
  const source = JSON.parse(readFileSync(join(ASSETS, process.env.SOURCE ?? ''), 'utf8'));
  const ids = [...new Set<number>(source.profiles.flatMap((p: any) => p.planRecipeIds))];
  const counts = new Map<string, number>();
  let read = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const res = await fetch('http://127.0.0.1:8001/recipes/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipeIds: ids.slice(i, i + 100) }),
    });
    const json: any = await res.json();
    for (const recipe of json.items ?? json.recipes ?? json) {
      read += 1;
      for (const name of new Set<string>(recipe.ingredients)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const names = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, dishes]) => ({ name, dishes, food: bloodTypeRule(name)?.food ?? null }));
  writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), source: process.env.SOURCE, dishes: read, names }, null, 1));
  const line = (n: { name: string; dishes: number; food: string | null }) => `${n.name}${n.food ? '→' + n.food : ''}`;
  console.log(read, 'dishes', names.length, 'names');
  console.log('MATCHED', names.filter((n) => n.food).map(line).join('; '));
  console.log('NOT', names.filter((n) => !n.food).map(line).join('; '));
}
main().catch((e) => { console.error(e); process.exit(1); });
