/**
 * Live run of the B4 changes (report chapter 34) on the real PostgreSQL
 * database and ML service, against a Backend on PORT=3100:
 *   - plan start date in the user's time zone;
 *   - swapping every meal of a 3-day plan one after another (nutrition-aware);
 *   - "my ratings" with recipe names (one batch call).
 * One demo account (demo.user.<run>@example.com) is created and deleted.
 * Writes Report/report_assets/b4_flow_live.json.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { REPLACE_CANDIDATES, todayInTimeZone } from '../src/meal-plans/meal-plans.service';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HEALTH = { gender: 'male', age: 30, heightCm: 175, weightKg: 92, activityLevel: 'moderate', goal: 'lose_weight' };

async function call(method: string, path: string, token: string, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close', Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const text = await res.text();
  return { status: res.status, ms, json: text ? JSON.parse(text) : null };
}

async function cleanup(prisma: PrismaClient) {
  const users = await prisma.user.findMany({
    where: { emailNormalized: { startsWith: 'demo.user.', endsWith: '@example.com' } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return ids.length;
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = { replaceCandidatesInService: REPLACE_CANDIDATES };
  try {
    await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), { email: EMAIL, password: PASSWORD, role: 'user' });
    const login = await fetch(`${BASE}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    }).then((r) => r.json());
    const token = login.accessToken as string;
    await call('PUT', '/me/health-profile', token, HEALTH);

    // 1. Start date in the user's time zone
    const zones = ['Asia/Ho_Chi_Minh', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];
    const dates = [];
    for (const zone of zones) {
      const before = todayInTimeZone(zone);
      const r = await call('POST', '/meal-plans', token, { days: 1, timeZone: zone });
      dates.push({ timeZone: zone, startDate: r.json?.startDate, expectedLocalDate: before, utcDate: new Date().toISOString().slice(0, 10) });
    }
    out.startDates = dates;

    // 2. Swap every meal of a 3-day plan, one after another
    const plan = await call('POST', '/meal-plans', token, { days: 3, timeZone: 'Asia/Ho_Chi_Minh' });
    const planId = plan.json.id as string;
    const before = plan.json.dayPlans.map((d: any) => ({ within: d.nutrition?.withinTargets, deviationPct: d.deviationPct }));
    const swaps = [];
    let current = plan.json;
    for (const day of plan.json.dayPlans) {
      for (const item of day.items) {
        const r = await call('POST', `/meal-plans/${planId}/items/${item.id}/replace`, token);
        current = r.json;
        const d = current.dayPlans[day.dayIndex];
        swaps.push({
          day: day.dayIndex, slot: item.slot, status: r.status, ms: r.ms,
          from: item.recipeName, to: d.items.find((i: any) => i.position === item.position)?.recipeName,
          dayWithinTargetsAfter: d.nutrition?.withinTargets, dayDeviationPctAfter: d.deviationPct,
        });
      }
    }
    out.swap = {
      goal: HEALTH.goal,
      targetDailyCalories: plan.json.targetDailyCalories,
      daysBefore: before,
      swaps,
      swapsKeepingDayWithinTargets: swaps.filter((s) => s.dayWithinTargetsAfter).length,
      daysAfter: current.dayPlans.map((d: any) => ({ within: d.nutrition?.withinTargets, deviationPct: d.deviationPct })),
    };

    // 3. Ratings with recipe names
    const rated = current.dayPlans[0].items.map((i: any) => i.recipeId);
    for (const [k, id] of rated.entries()) await call('PUT', `/recipes/${id}/rating`, token, { rating: 5 - k });
    const ratings = await call('GET', '/me/ratings', token);
    out.ratings = {
      status: ratings.status,
      ms: ratings.ms,
      items: ratings.json.items.map((r: any) => ({ recipeId: r.recipeId, rating: r.rating, recipeName: r.recipeName, category: r.category })),
    };

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'b4_flow_live.json');
    writeFileSync(file, JSON.stringify({ generatedUtc: new Date().toISOString(), baseUrl: BASE, ...out }, null, 2), 'utf8');
    console.log(JSON.stringify(out.swap && { kept: (out.swap as any).swapsKeepingDayWithinTargets, total: swaps.length }), 'Saved', file);
  } finally {
    console.log('Deleted demo accounts:', await cleanup(prisma));
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
