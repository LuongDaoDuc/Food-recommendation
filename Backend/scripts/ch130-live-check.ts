/**
 * Live check of chapter 130 (health data sharing, counts for administrators,
 * one person's view, data download) against a SCRATCH PostgreSQL database and
 * the real ML service, through a freshly built Backend.
 * It never loads .env: DATABASE_URL must be in the environment, point at the
 * database the Backend uses, and name a database whose name contains "scratch":
 * the counts are over all accounts, so the check needs a database of its own.
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3130/api/v1 OUTPUT_NAME=ch130_live_check.json \
 *     npx ts-node --transpile-only scripts/ch130-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. The demo
 * accounts of this run are deleted at the end (KEEP=1 keeps them, for pictures).
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3130/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

async function call(method: string, path: string, bearer: string, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? null, ms: Math.round(performance.now() - t0), json, text };
}
async function must(status: number, method: string, path: string, bearer: string, body?: unknown) {
  const reply = await call(method, path, bearer, body);
  if (reply.status !== status) throw new Error(`${method} ${path}: ${reply.status} ${reply.code ?? ''}`);
  return reply;
}
const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};

/** 14 people: 7 normal, 5 overweight, 2 obese; hypertension 6, gout 2. */
const PEOPLE = [
  ...Array.from({ length: 7 }, (_, i) => ({ heightCm: 165, weightKg: 58 + (i % 3), conditions: i === 0 ? ['gout', 'hypertension'] : [] as string[] })),
  ...Array.from({ length: 5 }, () => ({ heightCm: 165, weightKg: 75, conditions: ['hypertension'] })),
  ...Array.from({ length: 2 }, (_, i) => ({ heightCm: 165, weightKg: 90, conditions: i === 0 ? ['gout'] : [] as string[] })),
];
/** Accounts with a plan; from MIN_GROUP (5) on the nutrients are shown. */
const WITH_PLAN = 6;

async function main() {
  const prisma = createPrismaClient();
  const emails: string[] = [];
  const ms: Record<string, number> = {};
  const account = async (kind: 'user' | 'admin', n: number) => {
    const email = `demo.${kind}.${RUN}${n}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: kind } as Parameters<typeof provisionAccount>[2]);
    const id = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id;
    const token = (await must(200, 'POST', '/auth/login', '', { email, password: PASSWORD })).json.accessToken as string;
    return { id, email, token };
  };
  try {
    if (await prisma.user.count() > 0) throw new Error('The scratch database already has accounts.');
    const admin = await account('admin', 0);
    const people: Array<{ id: string; email: string; token: string }> = [];
    const overview = async () => (await must(200, 'GET', '/admin/health-overview', admin.token)).json;
    for (const [n, person] of PEOPLE.entries()) {
      const one = await account('user', n);
      people.push(one);
      await must(200, 'PUT', '/me/health-profile', one.token, {
        gender: 'female', age: 25 + n, activityLevel: 'light', goal: 'maintain', ...person,
      });
      if (n === 3) {
        const few = await overview();
        check('4 profiles: every number is hidden', few.profiles === null && few.withCondition === null
          && [...few.bmi, ...few.conditions].every((g: any) => g.count === null));
      }
    }
    const first = people[0];
    const admins = await call('GET', '/admin/health-overview', first.token);
    check('a user cannot open the counts', admins.status === 403 && admins.code === 'admin_required');

    // A1.
    const counts = await overview();
    const of = (list: any[]) => Object.fromEntries(list.map((g) => [g.key, g.count]));
    const bmi = of(counts.bmi);
    const conditions = of(counts.conditions);
    check('BMI: 7 normal shown; 2 obese, 0 underweight and the next smallest group hidden',
      counts.profiles === 14 && bmi.Normal === 7 && bmi.Overweight === null && bmi.Obese === null && bmi.Underweight === null, bmi);
    check('conditions: 6 with high blood pressure shown, 2 with gout hidden',
      conditions.hypertension === 6 && conditions.gout === null && counts.withCondition === 7 && counts.withoutCondition === 7,
      { withCondition: counts.withCondition, withoutCondition: counts.withoutCondition });

    const early = (await must(200, 'GET', '/admin/health-overview/nutrients', admin.token)).json;
    check('no plans yet: no nutrients', early.accounts === null && early.nutrients.length === 0);
    const today = new Date().toISOString().slice(0, 10);
    const plans: any[] = [];
    for (const one of people.slice(0, WITH_PLAN)) {
      plans.push((await must(201, 'POST', '/meal-plans', one.token, { days: 2, startDate: today })).json);
    }
    const nutrients = await must(200, 'GET', '/admin/health-overview/nutrients', admin.token);
    ms.planNutrients = nutrients.ms;
    check('nutrients: from 6 accounts, each nutrient from at least 5, never more short than counted',
      nutrients.json.accounts === WITH_PLAN && nutrients.json.nutrients.every((n: any) => n.accounts >= 5 && n.oftenShort <= n.accounts),
      nutrients.json);

    // U1 and A2.
    const view = `/admin/users/${first.id}/health-view`;
    const reason = { reason: 'Live check of chapter 130' };
    check('sharing is off for a new account', (await must(200, 'GET', '/me/health-sharing', first.token)).json.sharing === false);
    const before = await call('POST', view, admin.token, reason);
    check('no step-up: refused', before.status === 403 && before.code === 'step_up_required');
    const stepped = (await must(200, 'POST', '/auth/step-up', admin.token, { currentPassword: PASSWORD })).json.accessToken as string;
    const refused = await call('POST', view, stepped, reason);
    check('no consent: refused, and no health data in the answer', refused.status === 403 && refused.code === 'health_not_shared' && !/weight|bmi/i.test(refused.text));
    const { textVersion } = (await must(200, 'GET', '/me/health-sharing', first.token)).json;
    await must(200, 'PUT', '/me/health-sharing', first.token, { textVersion });
    await must(200, 'PUT', '/me/health-sharing', first.token, { textVersion });
    check('agreeing twice gives one consent', await prisma.healthSharingConsent.count({ where: { userId: first.id } }) === 1);
    const listed = (await must(200, 'GET', '/admin/users?sharesHealth=true', admin.token)).json;
    check('the list of people who share has only this person', listed.total === 1 && listed.items[0].id === first.id);
    const seen = await must(200, 'POST', view, stepped, reason);
    ms.healthView = seen.ms;
    check('the view has the metrics, conditions and plan summary',
      seen.json.health.weightKg === 58 && seen.json.health.conditions.includes('gout') && seen.json.plans.length === 1
      && seen.json.plans[0].days === 2 && Array.isArray(seen.json.shortNutrients), seen.json.plans);
    const onTarget = plans[0].dayPlans.filter((d: any) => d.withinTolerance && d.nutrition?.withinTargets !== false).length;
    check('days on target are those the person sees', seen.json.plans[0].daysOnTarget === onTarget, onTarget);
    const dishes = plans[0].dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeName));
    check('no dish name in the view', dishes.every((name: string) => !seen.text.includes(name)));
    const other = await call('POST', `/admin/users/${people[1].id}/health-view`, stepped, reason);
    check('another person stays closed', other.status === 403 && other.code === 'health_not_shared');
    const log = (await must(200, 'GET', '/me/health-sharing/views', first.token)).json;
    check('the person sees one view with the administrator and the reason; refused tries are not views',
      log.total === 1 && log.items[0].viewerEmail === admin.email && log.items[0].reason === reason.reason);
    check('someone else sees none of it', (await must(200, 'GET', '/me/health-sharing/views', people[1].token)).json.total === 0);

    // U8.
    const file = await must(200, 'GET', '/me/data-export', first.token);
    ms.dataExport = file.ms;
    const data = file.json;
    check('the file has the profile, the plan with its dishes, the consent and the view',
      data.account.email === first.email && data.healthProfile.weightKg === 58 && data.mealPlans.length === 1
      && data.mealPlans[0].items.length === dishes.length && data.healthSharingConsents.length === 1
      && data.accountActivity.some((e: any) => e.eventType === 'admin.health_viewed' && e.by === 'administrator'),
      { parts: Object.keys(data), kB: Math.round(file.text.length / 1024) });
    const hash = (await prisma.user.findUniqueOrThrow({ where: { id: first.id }, select: { passwordHash: true } })).passwordHash;
    check('no password, token or other person in the file',
      !file.text.includes(hash) && !/hash|token|ciphertext/i.test(file.text) && !file.text.includes(admin.email) && !file.text.includes(admin.id)
      && !file.text.includes(people[1].email));

    // Withdrawing.
    await must(204, 'DELETE', '/me/health-sharing', first.token);
    const after = await call('POST', view, stepped, reason);
    check('after stopping: refused at once, with the same password confirmation', after.status === 403 && after.code === 'health_not_shared');
    const consent = await prisma.healthSharingConsent.findMany({ where: { userId: first.id } });
    check('the withdrawn consent stays on record', consent.length === 1 && consent[0].withdrawnAt !== null && consent[0].textVersion === textVersion);
    const twice = await prisma.$executeRaw`INSERT INTO app.health_sharing_consents (id, user_id, text_version) VALUES
      (gen_random_uuid(), ${first.id}::uuid, 'x'), (gen_random_uuid(), ${first.id}::uuid, 'x')`.then(() => 'accepted', () => 'refused');
    check('the database refuses two open consents of one person', twice === 'refused');
    await must(204, 'POST', '/auth/delete-account', people[0].token, { currentPassword: PASSWORD });
    check('deleting the account deletes the consents', await prisma.healthSharingConsent.count({ where: { userId: first.id } }) === 0);
  } finally {
    if (process.env.KEEP !== '1') await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    const left = await prisma.user.count();
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch130', generatedAt: new Date().toISOString(), database: 'scratch PostgreSQL, every migration applied',
      passed, total: checks.length, accountsLeft: left, ms, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, JSON.stringify(ms), 'accounts left', left);
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
