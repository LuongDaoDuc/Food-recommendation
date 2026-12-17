/**
 * Live check of chapter 113 (side-food table of 95 USDA foods: the 54 foods of
 * ch.112 + 41 picked from SR Legacy by a fixed rule, swordfish left out) on
 * the real PostgreSQL database and ML service, against a freshly built Backend
 * on PORT=3100:
 *   - every side food and every alternative is in the 95-food table
 *     (Report/report_assets/side_foods_ch113.json), swordfish never appears;
 *   - each day stays within ±5 % of its calories, no food on more than 2 days;
 *   - with fish and milk excluded, no fish/dairy food (by USDA kind, or by a
 *     fish/milk word in the USDA description, checked here, not by the app's
 *     filter) is offered, neither as side food nor as alternative;
 *   - /photos gives the 12 needs; also for a guest plan.
 * Only rows of the guest session and the demo account created by this run are
 * read, changed and deleted (by exact id).
 *
 *   OUTPUT_NAME=ch113_live_check.json npx ts-node scripts/ch113-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
// Two profiles, so more days have two side foods.
const HEALTH = [
  { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' },
  { gender: 'male', age: 40, heightCm: 178, weightKg: 92, activityLevel: 'moderate', goal: 'lose_weight' },
];
const TABLE: Array<{ key: string; kind: string; name: string; description: string }> = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'Report', 'report_assets', 'side_foods_ch113.json'), 'utf8').replace(/^\uFEFF/, ''),
).table;
const TABLE_KEYS = new Set(TABLE.map((f) => f.key));
const CH112_KEYS = new Set(['almonds', 'apple', 'avocado', 'banana', 'blueberries', 'broccoli', 'cantaloupe', 'carrot',
  'cashews', 'chia_seeds', 'cottage_cheese', 'dried_apricots', 'dried_figs', 'edamame', 'egg', 'grapes', 'greek_yogurt',
  'guava', 'hazelnuts', 'hummus', 'kiwi', 'mango', 'milk_2', 'milk_skim', 'mozzarella', 'orange', 'orange_juice_d',
  'papaya', 'peach', 'peanuts', 'pear', 'pineapple', 'prunes', 'pumpkin_seeds', 'red_pepper', 'salmon', 'sardines',
  'soymilk', 'strawberries', 'sunflower_seeds', 'sweet_potato', 'tofu', 'tomato', 'uv_mushrooms', 'walnuts',
  'watermelon', 'yogurt_lowfat', 'almond_milk', 'mackerel_canned', 'smoked_salmon', 'tilapia', 'trout', 'tuna_canned',
  'yogurt_d']);
const FISH_MILK = /fish|salmon|tuna|trout|tilapia|mackerel|sardine|herring|rockfish|sturgeon|conch|milk|cheese|yogurt|whey|cream|kefir/i;
const FORBIDDEN_NO_FISH_MILK = TABLE.filter((f) => f.kind === 'fish' || f.kind === 'dairy'
  || FISH_MILK.test(f.description) || FISH_MILK.test(f.name)).map((f) => f.key);
const TOLERANCE = 0.05;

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
  const ms = Math.round(performance.now() - t0);
  const json = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, ms, json };
}

async function must(status: number, method: string, path: string, auth: Auth = {}, body?: unknown): Promise<Reply> {
  const reply = await call(method, path, auth, body);
  if (reply.status !== status) {
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.code ?? ''}`);
  }
  return reply;
}

/** Side foods, alternatives and the check of every alternative that raises the other food. */
function describePlan(plan: any) {
  let sides = 0;
  let withAlternative = 0;
  let adjusted = 0;
  const adjustedChecks: Array<Record<string, unknown>> = [];
  const used: Record<string, number> = {};
  for (const day of plan.dayPlans) {
    for (const food of day.sideFoods) {
      sides += 1;
      used[food.key] = (used[food.key] ?? 0) + 1;
      if (food.alternatives.length > 0) withAlternative += 1;
      for (const alt of food.alternatives) {
        if (!alt.adjust) continue;
        adjusted += 1;
        const other = day.sideFoods.find((f: any) => f.key === alt.adjust.key);
        const total = day.totalCalories - food.calories - (other?.calories ?? 0) + alt.calories + alt.adjust.calories;
        const deviation = (total - day.targetCalories) / day.targetCalories;
        adjustedChecks.push({
          day: day.dayIndex, food: `${food.key}x${food.portions}`, alternative: `${alt.key}x${alt.portions}`,
          other: other ? `${other.key}x${other.portions}->${alt.adjust.portions}` : 'missing',
          otherRaised: !!other && alt.adjust.portions > other.portions,
          deviationPct: Math.round(deviation * 1000) / 10,
          withinTolerance: Math.abs(deviation) <= TOLERANCE + 0.002, // calories are rounded by the API
        });
      }
    }
  }
  return {
    days: plan.dayPlans.length,
    daysWithinTolerance: plan.dayPlans.filter((d: any) => d.withinTolerance).length,
    daysAllTargetsMet: plan.dayPlans.filter((d: any) => d.nutrition?.withinTargets === true).length,
    daysWithTwoSideFoods: plan.dayPlans.filter((d: any) => d.sideFoods.length === 2).length,
    sides, withAlternative, adjustedAlternatives: adjusted,
    adjustedAllOk: adjustedChecks.every((c) => c.otherRaised && c.withinTolerance),
    adjustedChecks,
    distinctFoods: Object.keys(used).length,
    maxDaysOneFood: Math.max(0, ...Object.values(used)),
    newFoodsUsed: Object.fromEntries(Object.entries(used).filter(([k]) => !CH112_KEYS.has(k))),
    outsideTable: [...allKeys(plan)].filter((k) => !TABLE_KEYS.has(k)),
    swordfish: [...allKeys(plan)].filter((k) => /swordfish/i.test(k)),
  };
}

/** Every side-food and alternative key of a plan (with the food an alternative raises). */
function allKeys(plan: any): Set<string> {
  const keys = new Set<string>();
  for (const day of plan.dayPlans) {
    for (const food of day.sideFoods) {
      keys.add(food.key);
      for (const alt of food.alternatives) {
        keys.add(alt.key);
        if (alt.adjust) keys.add(alt.adjust.key);
      }
    }
  }
  return keys;
}

/** /photos needs compared with the health profile's targets. */
function compareNeeds(needs: any[] | null, targets: any[] | null) {
  if (!needs) return { needs: null };
  const byKey = new Map((targets ?? []).map((t: any) => [t.nutrient, t]));
  const rows = needs.map((n) => {
    const t = byKey.get(n.nutrient) as any;
    return {
      nutrient: n.nutrient, need: n.need, kind: n.kind, upperLimit: n.upperLimit,
      profileAmount: t?.amount ?? null, profileUpperLimit: t?.upperLimit ?? null, scope: t?.upperLimitScope ?? null,
      needMatches: t ? t.amount === n.need : null,
      upperLimitRuleOk: t ? (t.upperLimitScope === 'total' ? n.upperLimit === t.upperLimit : n.upperLimit === null) : null,
    };
  });
  return {
    count: needs.length,
    allNeedsMatch: rows.every((r) => r.needMatches !== false),
    allUpperLimitsOk: rows.every((r) => r.upperLimitRuleOk !== false),
    rows,
  };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  let guestId: string | null = null;
  let userId: string | null = null;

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
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const login = await must(200, 'POST', '/auth/login', {}, { email: EMAIL, password: PASSWORD });
    const auth: Auth = { bearer: login.json.accessToken };

    for (const [k, health] of HEALTH.entries()) {
      await section(`accountPlan${k + 1}`, async () => {
        await must(200, 'PUT', '/me/health-profile', auth, health);
        const profile = (await must(200, 'GET', '/me/health-profile', auth)).json;
        const created = await must(201, 'POST', '/meal-plans', auth, { days: 7 });
        const photos = (await must(200, 'GET', `/meal-plans/${created.json.id}/photos`, auth)).json;
        return {
          createMs: created.ms,
          ...describePlan(created.json),
          needs: compareNeeds(photos.micronutrientNeeds, profile.micronutrientTargets?.targets ?? null),
          daysWithAmounts: photos.micronutrients.length,
        };
      });
    }

    await section('filters', async () => {
      await must(200, 'PUT', '/me/profile', auth, { excludedIngredients: ['fish', 'milk'] });
      const filtered = await must(201, 'POST', '/meal-plans', auth, { days: 7 });
      const keys = filtered.json.dayPlans.flatMap((d: any) => d.sideFoods.map((f: any) => f.key));
      const alternatives = filtered.json.dayPlans.flatMap((d: any) => d.sideFoods.flatMap((f: any) =>
        f.alternatives.flatMap((a: any) => [a.key, ...(a.adjust ? [a.adjust.key] : [])])));
      const plan = describePlan(filtered.json);
      return {
        forbiddenCount: FORBIDDEN_NO_FISH_MILK.length,
        daysWithinTolerance: plan.daysWithinTolerance, sides: plan.sides, withAlternative: plan.withAlternative,
        outsideTable: plan.outsideTable, maxDaysOneFood: plan.maxDaysOneFood,
        forbiddenSideFoods: keys.filter((k: string) => FORBIDDEN_NO_FISH_MILK.includes(k)),
        forbiddenAlternatives: alternatives.filter((k: string) => FORBIDDEN_NO_FISH_MILK.includes(k)),
      };
    });

    await section('guestPlan', async () => {
      const session = await must(201, 'POST', '/guest/sessions');
      const guest = String(session.json.guestToken);
      guestId = guest.split('.')[0];
      const guestPlan = await must(201, 'POST', '/meal-plans', { guest }, { days: 3, health: HEALTH[0] });
      const photos = (await must(200, 'GET', `/meal-plans/${guestPlan.json.id}/photos`, { guest })).json;
      const plan = describePlan(guestPlan.json);
      return {
        days: plan.days, daysWithinTolerance: plan.daysWithinTolerance, sides: plan.sides,
        adjustedAllOk: plan.adjustedAllOk, outsideTable: plan.outsideTable, swordfish: plan.swordfish,
        needs: photos.micronutrientNeeds ? photos.micronutrientNeeds.length : null,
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
  process.exitCode = 1;
});
