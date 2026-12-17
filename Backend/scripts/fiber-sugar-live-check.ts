/**
 * Live check of chapter 98 (fibre and sugar; fibre a target since ch.99) on the real
 * PostgreSQL database and ML service, against a freshly built Backend on
 * PORT=3100. Uses one new Guest session; only its rows are read, and the
 * session is deleted at the end by exact id (its plans go with it).
 *
 *   OUTPUT_NAME=fiber_sugar_live_check_ch98.json npx ts-node --transpile-only scripts/fiber-sugar-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import { config } from 'dotenv';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };

async function call(method: string, path: string, guest?: string, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (guest) headers['X-Guest-Token'] = guest;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (res.status >= 300) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${res.status} ${json?.code ?? ''}`);
  return json;
}

const items = (plan: any): any[] => plan.dayPlans.flatMap((d: any) => d.items);
const r1 = (x: number) => Math.round(x * 10) / 10;

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  let guestId: string | null = null;
  try {
    // 1. The migration: columns and constraint (catalogue only, no rows).
    out.columns = await prisma.$queryRaw`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'meal_plan_items' AND column_name IN ('fiber_g', 'sugar_g')
      ORDER BY column_name`;
    out.constraint = await prisma.$queryRaw`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'meal_plan_items_fiber_sugar_check'`;

    // 2. A new plan stores and returns the values.
    const session = await call('POST', '/guest/sessions');
    const guest = String(session.guestToken);
    guestId = guest.split('.')[0];
    const plan = await call('POST', '/meal-plans', guest, { days: 3, health: HEALTH, preferences: {} });
    const rows = await prisma.mealPlanItem.findMany({
      where: { mealPlanId: plan.id, mealPlan: { guestSessionId: guestId } },
      select: { id: true, fiberG: true, sugarG: true, servings: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const mismatches = items(plan).filter((i) => {
      const row = byId.get(i.id)!;
      const expect = (v: number | null) => (v === null ? null : r1(v * row.servings));
      return expect(row.fiberG) !== i.fiberG || expect(row.sugarG) !== i.sugarG;
    }).length;
    const reread = await call('GET', `/meal-plans/${plan.id}`, guest);
    out.plan = {
      days: plan.dayPlans.length,
      items: rows.length,
      rowsWithFiber: rows.filter((r) => r.fiberG !== null).length,
      rowsWithSugar: rows.filter((r) => r.sugarG !== null).length,
      apiItemsMatchingRows: rows.length - mismatches,
      targetDailyCalories: plan.targetDailyCalories,
      fiberSugarByDay: plan.dayPlans.map((d: any) => d.fiberSugar),
      sameAfterRead: JSON.stringify(reread.dayPlans.map((d: any) => d.fiberSugar))
        === JSON.stringify(plan.dayPlans.map((d: any) => d.fiberSugar)),
      nutritionChecksUnchanged: plan.dayPlans.every((d: any) => d.nutrition === null || !('fiberG' in d.nutrition)),
      // ch.99: fibre is a target; recorded, then checked by the report's facts module.
      fiberMinG: plan.nutritionTargets?.fiberMinG ?? null,
      daysFiberOffTarget: plan.dayPlans.filter((d: any) =>
        (d.nutrition?.offTargets ?? []).some((o: any) => o.nutrient === 'fiber')).length,
      daysWithinTargets: plan.dayPlans.filter((d: any) => d.nutrition?.withinTargets === true).length,
      daysMoreFiberAdvice: plan.dayPlans.filter((d: any) => d.fiberSugar?.advice?.includes('more_fiber')).length,
    };
    if (mismatches) errors.push(`${mismatches} API items differ from the stored grams x servings`);

    // 3. A swapped dish gets its own values.
    const first = items(plan)[0];
    const swapped = await call('POST', `/meal-plans/${plan.id}/items/${first.id}/replace`, guest, { recipeId: first.recipeId });
    const now = items(swapped).find((i) => i.position === first.position && i.id === first.id) ?? items(swapped)[0];
    const row = await prisma.mealPlanItem.findFirst({
      where: { id: now.id, mealPlanId: plan.id }, select: { fiberG: true, sugarG: true, recipeId: true },
    });
    out.swap = { before: first.recipeId, after: row?.recipeId, fiberG: row?.fiberG ?? null, sugarG: row?.sugarG ?? null };

    // 4. The health metrics show the advice limits.
    const metrics = await call('POST', '/nutrition/calculate', guest, HEALTH).catch((e) => ({ error: String(e) }));
    out.metrics = { targetDailyCalories: metrics.targetDailyCalories, fiberMinG: metrics.macroTargets?.fiberMinG,
      sugarMaxG: metrics.macroTargets?.sugarMaxG };
  } catch (error) {
    errors.push((error as Error).message);
  } finally {
    const deleted = { guestSessions: 0 };
    if (guestId) deleted.guestSessions = (await prisma.guestSession.deleteMany({ where: { id: guestId } })).count;
    console.log('Deleted:', deleted);
    await prisma.$disconnect();
    writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), errors, ...out, deleted }, null, 2), 'utf8');
    console.log('Saved', OUTPUT_NAME, errors.length ? errors : 'no errors');
  }
  if (errors.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
