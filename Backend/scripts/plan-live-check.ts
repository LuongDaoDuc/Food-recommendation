/**
 * Live check of the fixes of chapters 58-63 (report chapter 65) on the real
 * PostgreSQL database and ML service, against a freshly built Backend on
 * PORT=3100. Only rows of the guest session and the demo account created by
 * this run are read, changed and deleted (by exact id).
 *
 *   OUTPUT_NAME=plan_live_check_ch65.json npx ts-node scripts/plan-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };
const ROUNDS = 5;
const LATENCY_ROUNDS = 15;

type Auth = { bearer?: string; guest?: string };
type Reply = { status: number; code: string | null; ms: number; json: any };

async function call(method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
  if (auth.guest) headers['X-Guest-Token'] = auth.guest;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const json = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? null, ms, json };
}

async function must(status: number, method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  const reply = await call(method, path, auth, body);
  if (reply.status !== status) {
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.code ?? ''}`);
  }
  return reply;
}

const brief = (r: Reply) => ({ status: r.status, code: r.code, ms: r.ms });
const itemsOf = (plan: any): any[] => plan.dayPlans.flatMap((d: any) => d.items);
const uniqueDishes = (plan: any) => {
  const ids = itemsOf(plan).map((i) => i.recipeId);
  return new Set(ids).size === ids.length;
};

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { n: sorted.length, min: sorted[0], median: Math.round(median * 10) / 10, max: sorted[sorted.length - 1] };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  let guestId: string | null = null;
  let userId: string | null = null;

  /** One failing section must not hide the results of the others. */
  async function section(name: string, run: () => Promise<unknown>) {
    try {
      out[name] = await run();
      console.log(`[done] ${name}`);
    } catch (error) {
      errors.push(`${name}: ${(error as Error).message}`);
      console.log(`[FAILED] ${name}: ${(error as Error).message}`);
    }
  }

  try {
    await section('swapFilters_ch58', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      const a = await must(201, 'POST', '/meal-plans', { guest }, {
        days: 2, health: HEALTH, preferences: { excludedIngredients: ['egg'] },
      });
      const b = await must(201, 'POST', '/meal-plans', { guest }, { days: 1, health: HEALTH, preferences: {} });
      const stored = await prisma.mealPlan.findMany({
        where: { guestSessionId: guestId, id: { in: [a.json.id, b.json.id] } },
        select: { id: true, preferenceFilters: true },
      });
      const filtersOf = (id: string) => stored.find((row) => row.id === id)?.preferenceFilters ?? null;
      const guestRow = await prisma.guestSession.findUnique({ where: { id: guestId }, select: { preferences: true } });
      const swaps: unknown[] = [];
      for (const item of itemsOf(a.json)) {
        const reply = await must(200, 'POST', `/meal-plans/${a.json.id}/items/${item.id}/replace`, { guest });
        const now = itemsOf(reply.json).find((i) => i.id === item.id);
        const detail = await must(200, 'GET', `/recipes/${now.recipeId}`, { guest });
        swaps.push({
          from: item.recipeId,
          to: now.recipeId,
          // Plain substring, so "eggplant" would show up too; every hit is listed for reading.
          ingredientsContainingEgg: (detail.json.ingredients as string[]).filter((x) => /egg/i.test(x)),
        });
      }
      return {
        planAStored: filtersOf(a.json.id),
        planBStored: filtersOf(b.json.id),
        guestSessionPreferencesAfterPlanB: guestRow?.preferences ?? null,
        swapsInPlanA: swaps,
      };
    });

    // Demo account used by every section below.
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const uid = user.id;
    const login = await must(200, 'POST', '/auth/login', {}, { email: EMAIL, password: PASSWORD });
    const auth: Auth = { bearer: login.json.accessToken };
    await must(200, 'PUT', '/me/health-profile', auth, HEALTH);

    await section('concurrency_ch63', async () => {
      const plan = (await must(201, 'POST', '/meal-plans', auth, { days: 2 })).json;
      const url = `/meal-plans/${plan.id}`;
      const read = async () => (await must(200, 'GET', url, auth)).json;
      const replace = (id: string) => call('POST', `${url}/items/${id}/replace`, auth);
      const day = (p: any): any[] => p.dayPlans[0].items;

      const single: number[] = [];
      for (let i = 0; i < ROUNDS; i += 1) single.push((await replace(day(plan)[0].id)).ms);

      const sameDish: unknown[] = [];
      const sameDay: unknown[] = [];
      const allDishes: unknown[] = [];
      const swapAndServings: unknown[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const [x, y, z] = day(plan);
        const r1 = await Promise.all([replace(x.id), replace(x.id)]);
        sameDish.push({ replies: r1.map(brief), dishesUnique: uniqueDishes(await read()) });

        const r2 = await Promise.all([replace(x.id), replace(y.id)]);
        sameDay.push({ replies: r2.map(brief), dishesUnique: uniqueDishes(await read()) });

        const r3 = await Promise.all(itemsOf(plan).map((i) => replace(i.id)));
        allDishes.push({ replies: r3.map(brief), dishesUnique: uniqueDishes(await read()) });

        const before = itemsOf(await read()).find((i) => i.id === z.id);
        const wanted = before.servings === 2 ? 0.5 : 2;
        const [swap, servings] = await Promise.all([
          replace(z.id),
          call('PATCH', `${url}/items/${z.id}`, auth, { servings: wanted, recipeId: before.recipeId }),
        ]);
        const after = itemsOf(await read()).find((i) => i.id === z.id);
        swapAndServings.push({
          swap: brief(swap), servings: brief(servings),
          dishChanged: after.recipeId !== before.recipeId,
        });
      }

      // A tab that still shows the old dish sends its recipeId.
      const target = day(await read())[1];
      await replace(target.id);
      const stale = await call('PATCH', `${url}/items/${target.id}`, auth, { servings: 1, recipeId: target.recipeId });
      return {
        rounds: ROUNDS, singleSwapMs: summary(single), sameDish, sameDay, allDishes, swapAndServings,
        staleTabServings: brief(stale),
      };
    });

    await section('paging_ch62', async () => {
      const already = await prisma.mealPlan.count({ where: { userId: uid } });
      // Same created_at for every row: only the id tie-break keeps pages apart.
      const createdAt = new Date();
      await prisma.mealPlan.createMany({
        data: Array.from({ length: 45 }, () => ({
          id: randomUUID(), userId: uid, startDate: new Date('2026-12-01T00:00:00Z'), days: 1, mealsPerDay: 3,
          targetDailyCalories: 2000, goal: 'custom', strategy: 'live-check', createdAt,
        })),
      });
      const pages: any[] = [];
      for (const page of [1, 2, 3, 4]) {
        const reply = await must(200, 'GET', `/meal-plans?page=${page}&limit=20`, auth);
        pages.push({ page, items: reply.json.items.map((i: any) => i.id), total: reply.json.total, ms: reply.ms });
      }
      const ids = pages.flatMap((p) => p.items);
      const tableRows = await prisma.mealPlan.count();
      const explain = await prisma.$queryRaw<Array<Record<string, string>>>`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT * FROM "app"."meal_plans" WHERE "user_id" = ${uid}::uuid
        ORDER BY "created_at" DESC, "id" DESC LIMIT 20 OFFSET 20`;
      return {
        plansBefore: already,
        inserted: 45,
        pages: pages.map((p) => ({ page: p.page, count: p.items.length, total: p.total, ms: p.ms })),
        idsSeen: ids.length,
        idsDistinct: new Set(ids).size,
        tableRows,
        // The account id is replaced: it identifies nothing once deleted, but it is not needed either.
        explain: explain.map((row) => Object.values(row)[0].split(uid).join('<user>')),
      };
    });

    await section('hybridLatency_ch59', async () => {
      const found = await must(200, 'GET', '/recipes?q=chicken&limit=20', auth);
      const seeds = (found.json.items as any[]).map((r) => r.id);
      for (const id of seeds) await must(200, 'PUT', `/recipes/${id}/rating`, auth, { rating: 5 });
      const ms: Record<'plain' | 'calorieAware', number[]> = { plain: [], calorieAware: [] };
      const seen: Record<string, unknown> = {};
      for (const aware of [false, true]) await must(200, 'GET', `/recommendations?calorieAware=${aware}`, auth); // warm-up
      for (let i = 0; i < LATENCY_ROUNDS; i += 1) {
        // Alternate the order so that drift does not favour one variant.
        for (const aware of i % 2 ? [true, false] : [false, true]) {
          const reply = await must(200, 'GET', `/recommendations?calorieAware=${aware}`, auth);
          ms[aware ? 'calorieAware' : 'plain'].push(reply.ms);
          seen[aware ? 'calorieAware' : 'plain'] = {
            strategy: reply.json.strategy, targetCaloriesPerMeal: reply.json.targetCaloriesPerMeal,
            items: reply.json.items.length, calories: reply.json.items.map((r: any) => r.calories),
          };
        }
      }
      return {
        seeds: seeds.length, measuredAt: 'Backend HTTP response (Backend + PostgreSQL + ML)',
        plainMs: summary(ms.plain), calorieAwareMs: summary(ms.calorieAware), raw: ms, lastReply: seen,
      };
    });

    await section('ratingLookup_ch60', async () => {
      const oldId = 137739;
      await prisma.recipeRating.deleteMany({ where: { userId: uid } });
      const now = Date.now();
      // Synthetic ids for the newer rows: they only push the old rating out of the latest 200.
      await prisma.recipeRating.createMany({
        data: [
          { id: randomUUID(), userId: uid, recipeId: oldId, rating: 4, updatedAt: new Date(now - 86_400_000) },
          ...Array.from({ length: 249 }, (_, i) => ({
            id: randomUUID(), userId: uid, recipeId: 2_000_000_000 + i, rating: 3, updatedAt: new Date(now - i * 1000),
          })),
        ],
      });
      const list = await must(200, 'GET', '/me/ratings', auth);
      const one = await must(200, 'GET', `/recipes/${oldId}/rating`, auth);
      return {
        storedRatings: await prisma.recipeRating.count({ where: { userId: uid } }),
        listed: list.json.items.length,
        oldRatingInList: list.json.items.some((r: any) => r.recipeId === oldId),
        lookup: { ...brief(one), rating: one.json.rating },
      };
    });
  } finally {
    const deleted = { guestSessions: 0, users: 0 };
    if (guestId) deleted.guestSessions = (await prisma.guestSession.deleteMany({ where: { id: guestId } })).count;
    if (userId) {
      const id: string = userId;
      const [, users] = await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: id }, { actorUserId: id }] } }),
        prisma.user.deleteMany({ where: { id, emailNormalized: EMAIL } }),
      ]);
      deleted.users = users.count;
    }
    console.log('Deleted:', deleted);
    await prisma.$disconnect();
    writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), errors, ...out, deleted }, null, 2), 'utf8');
    console.log('Saved', OUTPUT_NAME);
  }
  if (errors.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
