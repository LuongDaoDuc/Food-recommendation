/**
 * Live check of chapter 131 (dish reports from accounts and guests, the
 * administrators' queue, hiding and unhiding a recipe) against a SCRATCH
 * PostgreSQL database and the real ML service, through a freshly built Backend.
 * It never loads .env: DATABASE_URL must be in the environment, point at the
 * database the Backend uses, and name a database whose name contains "scratch"
 * (the check needs an empty list of hidden recipes and reports).
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3131/api/v1 OUTPUT_NAME=ch131_live_check.json \
 *     npx ts-node --transpile-only scripts/ch131-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. The demo
 * accounts, the guest session and the reports of this run are deleted at the end.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3131/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;

type Who = { bearer?: string; guest?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  if (who.guest) headers['X-Guest-Token'] = who.guest;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, ms: Math.round(performance.now() - t0), json, text };
}
async function must(status: number, method: string, path: string, who: Who, body?: unknown) {
  const reply = await call(method, path, who, body);
  if (reply.status !== status) throw new Error(`${method} ${path}: ${reply.status} ${reply.code ?? ''} ${reply.text.slice(0, 200)}`);
  return reply;
}
const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};
const ids = (list: any[]) => list.map((r: any) => r.id as number);

async function main() {
  const prisma = createPrismaClient();
  const emails: string[] = [];
  let guestSessionId: string | null = null;
  let adminId: string | null = null;
  const ms: Record<string, number> = {};
  const account = async (kind: 'user' | 'admin', n: number) => {
    const email = `demo.${kind}.${RUN}${n}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: kind } as Parameters<typeof provisionAccount>[2]);
    const id = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id;
    const token = (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string;
    return { id, email, token };
  };
  try {
    if (await prisma.hiddenRecipe.count() > 0 || await prisma.recipeReport.count() > 0) {
      throw new Error('The scratch database already has hidden recipes or reports.');
    }
    const admin = await account('admin', 0);
    adminId = admin.id;
    const user = await account('user', 1);
    const other = await account('user', 2);
    const U = { bearer: user.token };
    const A = { bearer: admin.token };
    await must(200, 'PUT', '/me/health-profile', U, {
      gender: 'female', age: 30, heightCm: 165, weightKg: 60, activityLevel: 'light', goal: 'maintain',
    });
    const guestToken = (await must(201, 'POST', '/guest/sessions', {})).json.guestToken as string;
    const G = { guest: guestToken };

    // A plan first: the recipe to hide is one of its dishes.
    const today = new Date().toISOString().slice(0, 10);
    const planReply = await must(201, 'POST', '/meal-plans', U, { days: 2, startDate: today });
    ms.planBefore = planReply.ms;
    const plan = planReply.json;
    const item = plan.dayPlans[0].items[0];
    const hidden = { id: item.recipeId as number, name: item.recipeName as string };
    const words = hidden.name.split(/\s+/).filter((w) => w.length > 2).slice(0, 3).join(' ') || hidden.name;
    const searchPath = `/recipes?q=${encodeURIComponent(words)}&limit=50`;
    const searchBefore = await must(200, 'GET', searchPath, U);
    ms.searchPlain = searchBefore.ms;
    check('before: the dish is found by searching its name', ids(searchBefore.json.items).includes(hidden.id), { q: words });
    check('before: the recipe page has no hidden note', (await must(200, 'GET', `/recipes/${hidden.id}`, U)).json.hiddenByAdmin === false);

    // Reports.
    const mine = `/recipes/${hidden.id}/reports`;
    const noText = await call('POST', mine, U, { category: 'other' });
    check('"other" without a message is refused', noText.status === 400);
    const anonymous = await call('POST', mine, {}, { category: 'photo' });
    check('no account and no guest session: refused', anonymous.status === 401 || anonymous.status === 403, anonymous.status);
    const userReport = (await must(201, 'POST', mine, U, { category: 'ingredients', message: 'The steps use an ingredient the list leaves out.' })).json;
    const again = await call('POST', mine, U, { category: 'photo' });
    check('a second open report of the same dish is refused', again.status === 409 && again.code === 'report_already_open', again.code);
    const guestReport = (await must(201, 'POST', mine, G, { category: 'photo' })).json;
    guestSessionId = (await prisma.recipeReport.findUniqueOrThrow({ where: { id: guestReport.id } })).guestSessionId;
    check('the guest sees their own report', (await must(200, 'GET', `${mine}/mine`, G)).json.report?.id === guestReport.id);
    check('another account sees no report of that dish', (await must(200, 'GET', `${mine}/mine`, { bearer: other.token })).json.report === null);
    // A second dish, reported by the guest only, to be dismissed.
    const secondItem = plan.dayPlans[0].items[1];
    const dismissMe = (await must(201, 'POST', `/recipes/${secondItem.recipeId}/reports`, G, { category: 'nutrition' })).json;

    // The queue.
    const queue = await must(200, 'GET', '/admin/recipe-reports', A);
    const rows = queue.json.items as any[];
    check('the queue has the 3 open reports, oldest first, with who reported (account or guest) only',
      queue.json.open === 3 && rows.length === 3 && rows[0].id === userReport.id && rows[1].reporter === 'guest'
      && rows.find((r) => r.id === userReport.id).openForRecipe === 2,
      rows.map((r) => [r.reporter, r.category, r.openForRecipe]));
    check('no email, account id or guest session id in the queue',
      !queue.text.includes(user.email) && !queue.text.includes(user.id) && !queue.text.includes(guestSessionId ?? 'none'));
    check('a user cannot open the queue', (await call('GET', '/admin/recipe-reports', U)).status === 403);

    // Resolve + hide.
    const resolveBody = { status: 'resolved', hideRecipe: true, reply: 'Thank you, the recipe is hidden.', reason: 'Live check of chapter 131' };
    const noStep = await call('POST', `/admin/recipe-reports/${userReport.id}/resolve`, A, resolveBody);
    check('no step-up: refused', noStep.status === 403 && noStep.code === 'step_up_required');
    const stepped = (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string;
    const S = { bearer: stepped };
    const wrongHide = await call('POST', `/admin/recipe-reports/${dismissMe.id}/resolve`, S, { ...resolveBody, status: 'dismissed' });
    check('hiding with "dismissed" is refused', wrongHide.status === 409 && wrongHide.code === 'report_hide_needs_resolved', wrongHide.code);
    await must(200, 'POST', `/admin/recipe-reports/${userReport.id}/resolve`, S, resolveBody);
    const closed = await prisma.recipeReport.findMany({ where: { recipeId: hidden.id } });
    check('hiding closes every open report of the dish', closed.every((r) => r.status === 'resolved' && r.recipeHidden && r.resolvedAt), closed.map((r) => r.status));
    const twice = await call('POST', `/admin/recipe-reports/${userReport.id}/resolve`, S, resolveBody);
    check('a closed report cannot be resolved again', twice.status === 409 && twice.code === 'report_closed', twice.code);

    // Hidden everywhere new.
    const searchAfter = await must(200, 'GET', searchPath, U);
    ms.searchHidden = searchAfter.ms;
    check('after: search leaves the dish out', !ids(searchAfter.json.items).includes(hidden.id), { before: searchBefore.json.items.length, after: searchAfter.json.items.length });
    const guestSearch = await must(200, 'GET', searchPath, G);
    check('after: search as a guest leaves it out too', !ids(guestSearch.json.items).includes(hidden.id));
    check('after: the recipe page still opens, with the hidden note', (await must(200, 'GET', `/recipes/${hidden.id}`, U)).json.hiddenByAdmin === true);
    const recs = await must(200, 'GET', '/recommendations?limit=50', U);
    ms.recommendHidden = recs.ms;
    check('after: recommendations leave it out', !ids(recs.json.items).includes(hidden.id), { strategy: recs.json.strategy, n: recs.json.items.length });
    const guestRecs = await must(200, 'POST', '/recommendations/guest', G, { limit: 20 });
    check('after: guest recommendations leave it out', !ids(guestRecs.json.items).includes(hidden.id), guestRecs.json.items.length);
    const similarFrom = secondItem.recipeId as number;
    const similar = await must(200, 'GET', `/recipes/${similarFrom}/similar?limit=20`, U);
    check('after: similar recipes leave it out', !ids(similar.json.items ?? similar.json).includes(hidden.id));
    const saved = (await must(200, 'GET', `/meal-plans/${plan.id}`, U)).json;
    const savedItem = saved.dayPlans[0].items.find((i: any) => i.id === item.id);
    check('the saved plan keeps the dish, marked hidden; other dishes are not marked',
      savedItem?.recipeId === hidden.id && savedItem.hiddenByAdmin === true
      && saved.dayPlans.flatMap((d: any) => d.items).filter((i: any) => i.hiddenByAdmin).every((i: any) => i.recipeId === hidden.id));
    const newPlan = await must(201, 'POST', '/meal-plans', U, { days: 7, startDate: today });
    ms.planHidden = newPlan.ms;
    const newIds = newPlan.json.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId));
    check('a new 7-day plan leaves it out', !newIds.includes(hidden.id), newIds.length);
    const swap = await call('POST', `/meal-plans/${plan.id}/items/${item.id}/replace`, U, { recipeId: hidden.id });
    const swapped = (await must(200, 'GET', `/meal-plans/${plan.id}`, U)).json.dayPlans[0].items.find((i: any) => i.id === item.id);
    check('the hidden dish can be swapped, and the new dish is not hidden',
      swap.status < 300 ? swapped.recipeId !== hidden.id && swapped.hiddenByAdmin === false : swap.code === 'no_dish_keeps_targets',
      { status: swap.status, code: swap.code });

    // Dismiss with a reply; the guest reads it.
    await must(200, 'POST', `/admin/recipe-reports/${dismissMe.id}/resolve`, S, { status: 'dismissed', reply: 'The numbers match the source.', reason: 'Live check of chapter 131' });
    const guestList = (await must(200, 'GET', '/me/recipe-reports', G)).json;
    const byId = Object.fromEntries(guestList.items.map((r: any) => [r.id, r]));
    check('the guest sees both reports with their outcome and reply',
      guestList.total === 2 && byId[guestReport.id].status === 'resolved' && byId[guestReport.id].recipeHidden === true
      && byId[dismissMe.id].status === 'dismissed' && byId[dismissMe.id].reply === 'The numbers match the source.');
    const userList = (await must(200, 'GET', '/me/recipe-reports', U)).json;
    check('the account sees only its own report, with the reply', userList.total === 1 && userList.items[0].reply === resolveBody.reply);

    // The hidden list, unhide.
    const list = (await must(200, 'GET', '/admin/hidden-recipes', A)).json;
    check('the hidden list has the dish and the limit', list.total === 1 && list.items[0].recipeId === hidden.id && list.max === 1000, { max: list.max });
    const hideAgain = await call('POST', `/admin/hidden-recipes/${hidden.id}`, S, { reason: 'again' });
    check('hiding a hidden recipe again is refused', hideAgain.status === 409 && hideAgain.code === 'recipe_already_hidden', hideAgain.code);
    const noReason = await call('POST', `/admin/hidden-recipes/${hidden.id}/unhide`, S, {});
    check('unhiding needs a reason', noReason.status === 400);
    await must(204, 'POST', `/admin/hidden-recipes/${hidden.id}/unhide`, S, { reason: 'Live check of chapter 131' });
    const back = await must(200, 'GET', searchPath, U);
    check('after unhiding: search finds the dish again', ids(back.json.items).includes(hidden.id));
    check('after unhiding: the saved plan has no hidden mark',
      (await must(200, 'GET', `/meal-plans/${plan.id}`, U)).json.dayPlans.flatMap((d: any) => d.items).every((i: any) => i.hiddenByAdmin === false));
    const directHide = await must(204, 'POST', `/admin/hidden-recipes/${similarFrom}`, S, { reason: 'Hidden without a report' });
    check('a recipe can be hidden from the list without a report', directHide.status === 204 && await prisma.hiddenRecipe.count() === 1);
    await must(204, 'POST', `/admin/hidden-recipes/${similarFrom}/unhide`, S, { reason: 'Live check of chapter 131' });

    // Audit and data download.
    const events = await prisma.auditEvent.findMany({ where: { actorUserId: admin.id, eventType: { startsWith: 'admin.recipe' } } });
    const kinds = events.map((e) => e.eventType).sort();
    check('audit: 2 resolved, 2 hidden, 2 unhidden; none names a person as target',
      kinds.filter((k) => k === 'admin.recipe_report_resolved').length === 2 && kinds.filter((k) => k === 'admin.recipe_hidden').length === 2
      && kinds.filter((k) => k === 'admin.recipe_unhidden').length === 2 && events.every((e) => e.targetUserId === null), kinds);
    const file = await must(200, 'GET', '/me/data-export', U);
    check('the data download has the report, without the administrator',
      file.json.recipeReports?.length === 1 && !file.text.includes(admin.id) && !file.text.includes(admin.email));
    await must(204, 'POST', '/auth/delete-account', U, { currentPassword: PASSWORD });
    check('deleting the account deletes its reports', await prisma.recipeReport.count({ where: { id: userReport.id } }) === 0);
  } finally {
    if (adminId) await prisma.hiddenRecipe.deleteMany({ where: { hiddenBy: adminId } });
    await prisma.recipeReport.deleteMany({ where: guestSessionId ? { guestSessionId } : { id: 'none' } }).catch(() => undefined);
    if (guestSessionId) await prisma.guestSession.deleteMany({ where: { id: guestSessionId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    const left = { accounts: await prisma.user.count(), reports: await prisma.recipeReport.count(), hidden: await prisma.hiddenRecipe.count() };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch131', generatedAt: new Date().toISOString(), database: 'scratch PostgreSQL, every migration applied',
      passed, total: checks.length, left, ms, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, JSON.stringify(ms), 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
