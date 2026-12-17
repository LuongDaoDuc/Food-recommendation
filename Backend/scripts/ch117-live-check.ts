/**
 * Live check of chapter 117 with the real DeepL API Free, PostgreSQL and ML service, against a
 * freshly built Backend on PORT=3100: recipe translations on demand.
 *  - recipe page: GET /recipes/:id/translation for one recipe found by search (not in the plan)
 *  - meal plan: a guest plan (3 days, 4 meals), GET /recipe-translations polled until every dish is ready
 *  - asked again: nothing more is billed (DeepL /v2/usage before and after)
 *  - stored rows: characters per recipe, segments kept English (vi null), numbers kept
 * Only the guest session made by this run is deleted (by exact id). The translations stay in
 * app.recipe_translations: they are public recipe text and are what later views read.
 *
 *   OUTPUT_NAME=ch117_live_check.json npx ts-node --transpile-only scripts/ch117-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import { config } from 'dotenv';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { deeplUsage } from '../src/translation/deepl-client';
import { glossaryName } from '../src/translation/glossary';
import { parseContent, RecipeTranslationContent } from '../src/translation/recipe-segments';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);
const SEARCH = process.env.SEARCH ?? 'chicken soup';
const HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 58, activityLevel: 'light', goal: 'maintain' };

type Reply = { status: number; ms: number; json: any };

async function call(method: string, path: string, guest?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (guest) headers['X-Guest-Token'] = guest;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, ms: Math.round(performance.now() - t0), json: text ? JSON.parse(text) : null };
}

async function must(status: number, method: string, path: string, guest?: string, body?: unknown): Promise<Reply> {
  const reply = await call(method, path, guest, body);
  if (reply.status !== status) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.json?.error?.code ?? ''}`);
  return reply;
}

/** JSON with sorted keys: PostgreSQL JSONB does not keep the key order of the first answer. */
const canonical = (value: unknown): string => JSON.stringify(value, (_k, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
const digits = (text: string) => (text.match(/\d+/g) ?? []).sort().join();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function segmentsOf(c: RecipeTranslationContent) {
  return [
    ...[c.name, ...(c.description ? [c.description] : [])].map((s) => ({ kind: 'name/description', ...s })),
    ...c.ingredients.map((s) => ({ kind: 'ingredient', ...s })),
    ...(c.ingredientLines ?? []).map((s) => ({ kind: 'ingredient_line', ...s })),
    ...c.steps.map((s) => ({ kind: 'step', ...s })),
  ];
}

async function main() {
  const key = process.env.DEEPL_AUTH_KEY;
  if (!key) throw new Error('DEEPL_AUTH_KEY is not set');
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = { search: SEARCH, glossary: glossaryName() };
  const errors: string[] = [];
  let guestId: string | null = null;
  const usage0 = await deeplUsage(key);
  out.usageBefore = usage0;
  const rowsBefore = await prisma.recipeTranslation.count();
  out.rowsBefore = rowsBefore;
  const ids: number[] = [];
  try {
    // Recipe page: one recipe that is not translated yet.
    const found = (await must(200, 'GET', `/recipes?q=${encodeURIComponent(SEARCH)}&limit=20`)).json.items as { id: number }[];
    const stored = new Set((await prisma.recipeTranslation.findMany({
      where: { recipeId: { in: found.map((r) => r.id) } }, select: { recipeId: true },
    })).map((r) => r.recipeId));
    const detailId = found.find((r) => !stored.has(r.id))?.id;
    if (!detailId) throw new Error('every search result is already translated');
    ids.push(detailId);
    const first = await must(200, 'GET', `/recipes/${detailId}/translation?lang=vi`);
    const usage1 = await deeplUsage(key);
    const second = await must(200, 'GET', `/recipes/${detailId}/translation?lang=vi`);
    const usage2 = await deeplUsage(key);
    out.detail = {
      recipeId: detailId,
      first: { status: first.json.status, reason: first.json.reason, ms: first.ms },
      second: { status: second.json.status, ms: second.ms, sameContent: canonical(first.json) === canonical(second.json) },
      billedFirst: usage1.count - usage0.count, billedSecond: usage2.count - usage1.count,
    };
    console.log('[done] detail', out.detail);

    // Meal plan of a guest: its dishes are queued and translated in the background.
    const session = await must(201, 'POST', '/guest/sessions');
    const guest = String(session.json.guestToken);
    guestId = guest.split('.')[0];
    const plan = (await must(201, 'POST', '/meal-plans', guest, { days: 3, mealsPerDay: 4, health: HEALTH })).json;
    const planIds = [...new Set<number>(plan.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId)))];
    ids.push(...planIds);
    const usage3 = await deeplUsage(key);
    const t0 = Date.now();
    const polls: { s: number; ready: number; pending: number; unavailable: number }[] = [];
    let last: any = null;
    for (let i = 0; i < 60; i++) {
      last = (await must(200, 'GET', `/recipe-translations?lang=vi&ids=${planIds.join(',')}`)).json;
      const count = (s: string) => last.items.filter((x: any) => x.status === s).length;
      polls.push({ s: Math.round((Date.now() - t0) / 100) / 10, ready: count('ready'), pending: count('pending'), unavailable: count('unavailable') });
      if (count('pending') === 0) break;
      await sleep(3000);
    }
    const usage4 = await deeplUsage(key);
    await must(200, 'GET', `/recipe-translations?lang=vi&ids=${planIds.join(',')}`);
    const usage5 = await deeplUsage(key);
    out.plan = {
      dishes: plan.dayPlans.reduce((n: number, d: any) => n + d.items.length, 0), recipes: planIds.length,
      polls, secondsUntilDone: polls[polls.length - 1].s,
      reasons: last.items.filter((x: any) => x.status === 'unavailable').map((x: any) => x.reason),
      billed: usage4.count - usage3.count, billedAskedAgain: usage5.count - usage4.count,
    };
    console.log('[done] plan', { ...(out.plan as object), polls: polls.length });

    // Stored rows of this run's recipes.
    const rows = await prisma.recipeTranslation.findMany({ where: { recipeId: { in: ids }, glossary: glossaryName() } });
    const perRecipe = rows.map((row) => {
      const content = parseContent(row.content);
      const segs = content ? segmentsOf(content).filter((s) => s.en.trim() !== '') : [];
      return {
        recipeId: row.recipeId, chars: row.chars, segments: segs.length,
        keptEnglish: segs.filter((s) => s.vi === null).length,
        numbersChanged: segs.filter((s) => s.vi !== null && digits(s.vi) !== digits(s.en)).length,
        name: content ? content.name : null,
      };
    });
    const chars = perRecipe.map((r) => r.chars).sort((a, b) => a - b);
    out.stored = {
      rows: rows.length, parsed: perRecipe.filter((r) => r.segments > 0).length,
      charsTotal: chars.reduce((n, c) => n + c, 0),
      charsMean: Math.round(chars.reduce((n, c) => n + c, 0) / Math.max(chars.length, 1)),
      charsMedian: chars[Math.floor(chars.length / 2)] ?? null, charsMin: chars[0] ?? null, charsMax: chars[chars.length - 1] ?? null,
      segments: perRecipe.reduce((n, r) => n + r.segments, 0),
      keptEnglish: perRecipe.reduce((n, r) => n + r.keptEnglish, 0),
      numbersChanged: perRecipe.reduce((n, r) => n + r.numbersChanged, 0),
      billedTotal: (await deeplUsage(key)).count - usage0.count,
    };
    out.names = perRecipe.map((r) => ({ recipeId: r.recipeId, chars: r.chars, ...r.name }));
    console.log('[done] stored', out.stored);
  } catch (error) {
    errors.push((error as Error).message);
    console.log('[FAILED]', (error as Error).message);
  } finally {
    const deleted = { guestSessions: 0 };
    if (guestId) deleted.guestSessions = (await prisma.guestSession.deleteMany({ where: { id: guestId } })).count;
    out.usageAfter = await deeplUsage(key).catch(() => null);
    out.rowsAfter = await prisma.recipeTranslation.count();
    await prisma.$disconnect();
    writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), errors, ...out, deleted }, null, 2), 'utf8');
    console.log('Deleted:', deleted, 'Saved', OUTPUT_NAME);
  }
}

void main();
