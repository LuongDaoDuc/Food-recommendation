/**
 * Live check of chapter 129 (the most potassium a day a doctor gave) against a
 * scratch PostgreSQL database and the real ML service. Runs like
 * ch128-live-check.ts: never loads .env, never overwrites OUTPUT_NAME, deletes
 * only its own demo account.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3124/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL.');
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
let bearer = '';

async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? null, ms: Math.round(performance.now() - t0), json };
}
async function must(status: number, method: string, path: string, body?: unknown) {
  let reply = await call(method, path, body);
  for (let i = 0; reply.status === 429 && i < 15; i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 5000); });
    reply = await call(method, path, body);
  }
  if (reply.status !== status) {
    throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, '<id>')}: ${reply.status} ${reply.code ?? ''}`);
  }
  return reply;
}

const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};
const HEALTH = { gender: 'female', age: 35, heightCm: 160, weightKg: 58, activityLevel: 'light', goal: 'maintain' };
const CONDITIONS = ['chronic_kidney_disease', 'ckd_stage_3_5', 'ckd_limit_potassium'];
const onTarget = (d: any) => d.withinTolerance && (d.nutrition?.withinTargets ?? false);

async function main() {
  const prisma = createPrismaClient();
  let userId = '';
  try {
    const account = await provisionAccount(prisma, (p) => argon2.hash(p), {
      email: EMAIL, password: PASSWORD, role: 'user',
    } as Parameters<typeof provisionAccount>[2]);
    userId = (account as any).id ?? (account as any).userId;
    bearer = (await must(200, 'POST', '/auth/login', { email: EMAIL, password: PASSWORD })).json.accessToken;
    const put = async (body: object) => (await must(200, 'PUT', '/me/health-profile', { ...HEALTH, ...body })).json;
    const potassium = async (id: string) => (await must(200, 'GET', `/meal-plans/${id}/photos`)).json.micronutrients.map((d: any) => d.potassium);
    for (const bad of [999, 5001, 2000.5, '2000']) {
      check(`limit ${JSON.stringify(bad)} is refused`, (await call('PUT', '/me/health-profile', { ...HEALTH, conditions: CONDITIONS, potassiumLimitMg: bad })).status === 400);
    }
    check('dropped without the advice of a doctor', (await put({ conditions: ['chronic_kidney_disease'], potassiumLimitMg: 2000 })).potassiumLimitMg === null);
    for (const limitMg of [2000, 2500]) {
      check(`${limitMg}: saved`, (await put({ conditions: CONDITIONS, potassiumLimitMg: limitMg })).potassiumLimitMg === limitMg
        && (await must(200, 'GET', '/me/health-profile')).json.potassiumLimitMg === limitMg);
      const reply = await must(201, 'POST', '/meal-plans', { days: 7 });
      const plan = reply.json;
      const days = await potassium(plan.id);
      check(`${limitMg}: every day within the limit, every dish with a figure`, days.length === 7 && days.every((d: any) => d.status === 'within' && d.limitMg === limitMg && d.mg <= limitMg),
        { mg: days.map((d: any) => d.mg), onTarget: plan.dayPlans.filter(onTarget).length, ms: reply.ms });
      check(`${limitMg}: calories within 5 % on every day`, plan.dayPlans.every((d: any) => d.withinTolerance));
      let latest = plan;
      for (let i = 0; i < 3; i += 1) {
        const item = latest.dayPlans[0].items[i % latest.dayPlans[0].items.length];
        const swapped = await call('POST', `/meal-plans/${plan.id}/items/${item.id}/replace`, {});
        if (swapped.status === 200) latest = swapped.json;
        check(`${limitMg}: swap ${i + 1} keeps the limit or is refused`, (swapped.status === 200 || swapped.status === 422) && (await potassium(plan.id))[0].status === 'within',
          { status: swapped.status, code: swapped.code });
      }
      const item = latest.dayPlans[1].items[1];
      const choices = (await must(200, 'GET', `/meal-plans/${plan.id}/items/${item.id}/choices`)).json.choices;
      if (choices.length > 0) {
        await must(200, 'POST', `/meal-plans/${plan.id}/items/${item.id}/replace`, { chosenRecipeId: choices.at(-1).recipeId });
      }
      check(`${limitMg}: a dish picked from the list keeps the limit`, (await potassium(plan.id))[1].status === 'within', { choices: choices.length });
      const keep = latest.dayPlans[2].items[0].id;
      const rebuilt = await must(200, 'POST', `/meal-plans/${plan.id}/rebuild`, { keepItemIds: [keep], dayIndex: 2 });
      check(`${limitMg}: a day made again around a kept dish keeps the limit`, (await potassium(plan.id))[2].status === 'within', { ms: rebuilt.ms });
      check(`${limitMg}: the plan remembers the limit`, (await must(200, 'GET', `/meal-plans/${plan.id}`)).json.potassiumLimitMg === limitMg);
    }
    check('kept when an older client does not send it', (await put({ conditions: CONDITIONS })).potassiumLimitMg === 2500);
    check('cleared with null', (await put({ conditions: CONDITIONS, potassiumLimitMg: null })).potassiumLimitMg === null);
    const advice = (await must(201, 'POST', '/meal-plans', { days: 3 })).json;
    check('without an amount no day is compared', (await potassium(advice.id)).every((d: any) => d === null) && advice.potassiumLimitMg === null);
  } finally {
    if (userId) await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  }
  writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), passed: checks.filter((c) => c.ok).length, total: checks.length, checks }, null, 2));
}
main().catch((error) => { console.error(String(error)); process.exitCode = 1; });
