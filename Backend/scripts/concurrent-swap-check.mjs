/**
 * Swaps every dish of one meal plan at once (report chapter 69) through the
 * HTTP API only: a running Backend (PORT=3100), the real database and the
 * real ML service. It creates one guest session and ends it when done, which
 * deletes the plan made here. No .env, no direct database access.
 *
 *   OUTPUT_NAME=concurrent_swaps_ch69.json node scripts/concurrent-swap-check.mjs
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const { OUTPUT_NAME } = process.env;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const ROUNDS = 5;
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };

let guest;
async function call(method, path, body) {
  const headers = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (guest) headers['X-Guest-Token'] = guest;
  const start = performance.now();
  const response = await fetch(BASE + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : null;
  return { status: response.status, code: json?.error?.code ?? null, ms: Math.round(performance.now() - start), json };
}
async function must(status, method, path, body) {
  const reply = await call(method, path, body);
  if (reply.status !== status) throw new Error(`${method} ${path.slice(0, 20)}: ${reply.status} ${reply.code ?? ''}`);
  return reply.json;
}
const dishes = (plan) => plan.dayPlans.flatMap((day) => day.items);
const brief = ({ status, code, ms }) => ({ status, code, ms });

const out = { generatedAt: new Date().toISOString(), rounds: ROUNDS, allDishes: [], sameDish: [] };
guest = (await must(201, 'POST', '/guest/sessions')).guestToken;
try {
  const plan = await must(201, 'POST', '/meal-plans', { days: 2, health: HEALTH });
  out.swapAvailable = plan.swapAvailable;
  const url = `/meal-plans/${plan.id}`;
  const read = async () => dishes(await must(200, 'GET', url));
  const swap = (item) => call('POST', `${url}/items/${item.id}/replace`, { recipeId: item.recipeId });

  for (let round = 0; round < ROUNDS; round += 1) {
    const before = await read();
    const replies = await Promise.all(before.map(swap));
    const after = await read();
    out.allDishes.push({
      replies: replies.map(brief),
      dishesUnique: new Set(after.map((i) => i.recipeId)).size === after.length,
      dishesChanged: after.filter((item, i) => item.recipeId !== before[i].recipeId).length,
    });
    // Two clicks on the same dish: one swap, one refusal.
    const [first] = after;
    out.sameDish.push({ replies: (await Promise.all([swap(first), swap(first)])).map(brief) });
  }
} finally {
  out.guestSessionEnded = (await call('DELETE', '/guest/session')).status;
}
writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
const count = (rows) => rows.flatMap((r) => r.replies).reduce((all, r) => ({ ...all, [r.status]: (all[r.status] ?? 0) + 1 }), {});
console.log({
  swapAvailable: out.swapAvailable,
  allDishes: count(out.allDishes),
  slowestMs: Math.max(...out.allDishes.flatMap((r) => r.replies).map((r) => r.ms)),
  alwaysUnique: out.allDishes.every((r) => r.dishesUnique),
  changed: out.allDishes.map((r) => r.dishesChanged),
  sameDish: count(out.sameDish),
  guestSessionEnded: out.guestSessionEnded,
});
