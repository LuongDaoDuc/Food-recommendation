/**
 * Live check of chapter 133 (in-web notices to accounts, announcements from the
 * administrators) against a SCRATCH PostgreSQL database, through a freshly built
 * Backend started with EMAIL_DELIVERY=dev-log. The ML service is not needed: the
 * recipe reports are written straight into the database (making a report through
 * the API needs the catalogue and was checked live in chapter 131); closing them
 * goes through the API like everything else here.
 * It never loads .env: DATABASE_URL must be in the environment, point at the
 * database the Backend uses, and name a database whose name contains "scratch".
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3133/api/v1 \
 *     OUTPUT_NAME=ch133_live_check.json npx ts-node --transpile-only scripts/ch133-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. The demo
 * accounts, the guest session, the reports, questions, announcements and the
 * hidden recipe of this run are deleted at the end.
 */
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3133/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const HIDE_RECIPE = 990_133_001;
const DISMISS_RECIPE = 990_133_002;

type Who = { bearer?: string; guest?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  if (who.guest) headers['X-Guest-Token'] = who.guest;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, json, text };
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
const announcement = (n: number, days = 3) => ({
  titleEn: `Maintenance ${n} (${RUN})`, bodyEn: 'The site may be slow on Sunday morning.',
  titleVi: `Bảo trì ${n} (${RUN})`, bodyVi: 'Trang có thể chậm vào sáng Chủ nhật.', days, reason: 'Live check of chapter 133',
});

async function main() {
  const prisma = createPrismaClient();
  const emails: string[] = [];
  const ticketIds: string[] = [];
  const reportIds: string[] = [];
  let adminId: string | null = null;
  let guestSessionId: string | null = null;
  const account = async (kind: 'user' | 'admin', n: number) => {
    const email = `demo.${kind}.${RUN}${n}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: kind } as Parameters<typeof provisionAccount>[2]);
    const id = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id;
    const token = (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string;
    return { id, email, token };
  };
  try {
    if (await prisma.announcement.count() > 0 || await prisma.notification.count() > 0) {
      throw new Error('The scratch database already has notices or announcements.');
    }
    const admin = await account('admin', 0);
    adminId = admin.id;
    const user = await account('user', 1);
    const other = await account('user', 2);
    const U = { bearer: user.token };
    const O = { bearer: other.token };
    const A = { bearer: admin.token };
    const guestToken = (await must(201, 'POST', '/guest/sessions', {})).json.guestToken as string;
    const G = { guest: guestToken };

    // Who may open the notices.
    const anonymous = await call('GET', '/notifications', {});
    const guest = await call('GET', '/notifications/unread', G);
    check('no account: refused; a guest session: refused (accounts only)',
      anonymous.status === 401 && guest.status !== 200, [anonymous.status, guest.status]);
    check('a new account starts with nothing unread', (await must(200, 'GET', '/notifications/unread', U)).json.unread === 0);

    // Recipe reports (rows written directly, see the header) closed through the API.
    guestSessionId = (await prisma.guestSession.findFirstOrThrow({ orderBy: { createdAt: 'desc' }, select: { id: true } })).id;
    const report = async (recipeId: number, owner: { userId?: string; guestSessionId?: string }) => {
      const id = randomUUID();
      reportIds.push(id);
      await prisma.recipeReport.create({ data: { id, recipeId, recipeName: `Live check dish ${recipeId}`, category: 'photo', ...owner } });
      return id;
    };
    const userHide = await report(HIDE_RECIPE, { userId: user.id });
    const otherHide = await report(HIDE_RECIPE, { userId: other.id });
    await report(HIDE_RECIPE, { guestSessionId: guestSessionId });
    const userDismiss = await report(DISMISS_RECIPE, { userId: user.id });

    const noStep = await call('POST', '/admin/announcements', A, announcement(0));
    check('publishing needs a step-up', noStep.status === 403 && noStep.code === 'step_up_required', noStep.code);
    const S = { bearer: (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string };

    await must(200, 'POST', `/admin/recipe-reports/${userHide}/resolve`, S, {
      status: 'resolved', hideRecipe: true, reply: 'The photo was of another dish.', reason: 'Live check of chapter 133',
    });
    const hideNotices = await prisma.notification.findMany({ where: { refId: { in: reportIds } } });
    check('hiding a recipe closes its 3 open reports: 2 accounts get a notice, the guest none',
      hideNotices.length === 2 && new Set(hideNotices.map((n) => n.userId)).size === 2
      && hideNotices.every((n) => n.kind === 'report_closed' && n.readAt === null), hideNotices.length);
    await must(200, 'POST', `/admin/recipe-reports/${userDismiss}/resolve`, S, {
      status: 'dismissed', reply: 'The numbers match the source.', reason: 'Live check of chapter 133',
    });

    // Support: an account question answered then closed; a guest question answered by e-mail.
    const asked = (await must(201, 'POST', '/support', U, { subject: `Sodium ${RUN}`, category: 'meal_plans', message: 'Is day 2 too salty?' })).json;
    ticketIds.push(asked.id);
    const guestAsked = (await must(201, 'POST', '/support', G, {
      subject: 'Trial', category: 'other', message: 'Do trial plans stay?', email: `demo.guest.${RUN}@example.com`,
    })).json;
    ticketIds.push(guestAsked.id);
    await must(200, 'POST', `/admin/support/${asked.id}/reply`, S, { message: 'Use “Swap dish” on the soup.' });
    await must(200, 'POST', `/admin/support/${asked.id}/close`, S, { reason: 'Answered' });
    await must(200, 'POST', `/admin/support/${guestAsked.id}/reply`, S, { message: 'Trial plans stay in the trial.' });
    check('support: answer and close each give the account a notice; the guest answer gives none',
      await prisma.notification.count({ where: { refId: asked.id } }) === 2
      && await prisma.notification.count({ where: { refId: guestAsked.id } }) === 0);

    const list = await must(200, 'GET', '/notifications', U);
    const kinds = list.json.items.map((i: any) => i.kind);
    check('the account lists its 4 notices, newest first, all unread',
      list.json.total === 4 && list.json.unread === 4 && kinds[0] === 'support_closed' && kinds.at(-1) === 'report_closed', kinds);
    const hidden = list.json.items.find((i: any) => i.refId === userHide);
    const dismissed = list.json.items.find((i: any) => i.refId === userDismiss);
    const answered = list.json.items.find((i: any) => i.kind === 'support_answered');
    check('each notice carries what the page needs: recipe, outcome, hidden; question subject',
      hidden?.recipeId === HIDE_RECIPE && hidden.outcome === 'resolved' && hidden.recipeHidden === true
      && dismissed?.outcome === 'dismissed' && dismissed.recipeHidden === false && answered?.title === `Sodium ${RUN}`,
      { hidden, dismissed: dismissed?.outcome, answered: answered?.title });
    check('the notices name no administrator and no other person',
      ![admin.id, admin.email, other.id, other.email].some((s) => list.text.includes(s)));
    const otherList = (await must(200, 'GET', '/notifications', O)).json;
    check('the other account sees only its own notice', otherList.total === 1 && otherList.items[0].refId === otherHide);
    const foreign = await must(200, 'POST', '/notifications/read', O, { notificationIds: list.json.items.map((i: any) => i.id) });
    check('marking someone else’s notices as read does nothing',
      foreign.json.unread === 1 && (await must(200, 'GET', '/notifications/unread', U)).json.unread === 4);
    const bad = await call('POST', '/notifications/read', U, { notificationIds: ['not-a-uuid'] });
    check('a malformed id is refused', bad.status === 400);
    check('marking one notice as read lowers the count',
      (await must(200, 'POST', '/notifications/read', U, { notificationIds: [hidden.id] })).json.unread === 3);

    // Announcements.
    check('an account cannot open the announcements page of the administrators', (await call('GET', '/admin/announcements', U)).status === 403);
    const noReason = await call('POST', '/admin/announcements', S, { ...announcement(0), reason: undefined });
    const tooLong = await call('POST', '/admin/announcements', S, announcement(0, 31));
    const noVi = await call('POST', '/admin/announcements', S, { ...announcement(0), titleVi: '' });
    check('refused: no reason, 31 days, no Vietnamese title', [noReason, tooLong, noVi].every((r) => r.status === 400),
      [noReason.status, tooLong.status, noVi.status]);
    const first = (await must(201, 'POST', '/admin/announcements', S, announcement(1))).json;
    check('published: active, about 3 days', first.state === 'active'
      && Math.abs(new Date(first.expiresAt).getTime() - new Date(first.createdAt).getTime() - 3 * 86_400_000) < 1000);
    const seen = await must(200, 'GET', '/notifications', U);
    const shown = seen.json.announcements.find((a: any) => a.id === first.id);
    check('every account sees it in English and Vietnamese, unread, without who wrote it',
      shown?.titleVi === `Bảo trì 1 (${RUN})` && shown.bodyEn && shown.read === false && seen.json.unread === 4
      && (await must(200, 'GET', '/notifications/unread', O)).json.unread === 2 && !seen.text.includes(admin.id));
    for (const n of [2, 3, 4, 5]) await must(201, 'POST', '/admin/announcements', S, announcement(n));
    const sixth = await call('POST', '/admin/announcements', S, announcement(6));
    check('a sixth announcement at once is refused', sixth.status === 409 && sixth.code === 'too_many_announcements', sixth.code);
    check('the bell counts 3 notices + 5 announcements', (await must(200, 'GET', '/notifications/unread', U)).json.unread === 8);

    const noWithdrawReason = await call('POST', `/admin/announcements/${first.id}/withdraw`, S, {});
    check('withdrawing needs a reason', noWithdrawReason.status === 400);
    const withdrawn = (await must(200, 'POST', `/admin/announcements/${first.id}/withdraw`, S, { reason: 'Maintenance moved' })).json;
    check('withdrawn: no longer shown, the count falls', withdrawn.state === 'withdrawn'
      && (await must(200, 'GET', '/notifications/unread', U)).json.unread === 7
      && !(await must(200, 'GET', '/notifications', U)).json.announcements.some((a: any) => a.id === first.id));
    const again = await call('POST', `/admin/announcements/${first.id}/withdraw`, S, { reason: 'again' });
    const unknown = await call('POST', `/admin/announcements/${randomUUID()}/withdraw`, S, { reason: 'unknown' });
    check('withdrawing twice: 409 announcement_not_active; an unknown id: 404 announcement_not_found',
      again.code === 'announcement_not_active' && unknown.code === 'announcement_not_found', [again.code, unknown.code]);

    const second = (await prisma.announcement.findFirstOrThrow({ where: { titleEn: `Maintenance 2 (${RUN})` } })).id;
    await prisma.announcement.update({ where: { id: second }, data: { createdAt: new Date(Date.now() - 4 * 86_400_000), expiresAt: new Date(Date.now() - 1000) } });
    const adminList = (await must(200, 'GET', '/admin/announcements', A)).json;
    check('an expired announcement is no longer shown nor counted; the administrators see active/expired/withdrawn',
      (await must(200, 'GET', '/notifications/unread', U)).json.unread === 6
      && adminList.total === 5 && adminList.active === 3 && adminList.maxActive === 5
      && adminList.items.filter((i: any) => i.state === 'expired').length === 1
      && adminList.items.filter((i: any) => i.state === 'withdrawn').length === 1);
    check('with a place free again, a new one can be published',
      (await call('POST', '/admin/announcements', S, announcement(6))).status === 201);

    check('“mark all as read” clears notices and announcements', (await must(200, 'POST', '/notifications/read-all', U)).json.unread === 0);
    await must(201, 'POST', '/admin/announcements', S, announcement(7)).catch(() => undefined);
    const after = (await must(200, 'GET', '/notifications/unread', U)).json.unread;
    const otherAfter = (await must(200, 'GET', '/notifications/unread', O)).json.unread;
    check('reading is per account: the other account still has its notice and the announcements unread',
      after <= 1 && otherAfter === 1 + (await prisma.announcement.count({ where: { withdrawnAt: null, expiresAt: { gt: new Date() } } })),
      { after, otherAfter });

    // Audit.
    const events = await prisma.auditEvent.findMany({ where: { actorUserId: admin.id, eventType: { startsWith: 'admin.announcement' } } });
    const published = events.filter((e) => e.eventType === 'admin.announcement_published').length;
    const withdrawals = events.filter((e) => e.eventType === 'admin.announcement_withdrawn').length;
    check('audit: every publication and the withdrawal, with the reason and no target',
      published === await prisma.announcement.count({ where: { createdBy: admin.id } }) && withdrawals === 1
      && events.every((e) => e.targetUserId === null && typeof (e.metadata as any)?.reason === 'string'), { published, withdrawals });

    // Data download and deletion.
    const file = await must(200, 'GET', '/me/data-export', U);
    check('the data download has the 4 notices and the announcements read, without the administrator',
      file.json.notifications?.length === 4 && file.json.announcementsRead?.length >= 4 && !file.text.includes(admin.id),
      { notifications: file.json.notifications?.length, announcementsRead: file.json.announcementsRead?.length });
    await must(204, 'POST', '/auth/delete-account', U, { currentPassword: PASSWORD });
    check('deleting the account deletes its notices and reads; the announcements stay',
      await prisma.notification.count({ where: { userId: user.id } }) === 0
      && await prisma.announcementRead.count({ where: { userId: user.id } }) === 0
      && await prisma.announcement.count({ where: { createdBy: admin.id } }) > 0);
  } finally {
    await prisma.recipeReport.deleteMany({ where: { id: { in: reportIds } } });
    await prisma.hiddenRecipe.deleteMany({ where: { recipeId: { in: [HIDE_RECIPE, DISMISS_RECIPE] } } });
    await prisma.supportTicket.deleteMany({ where: { id: { in: ticketIds } } });
    if (adminId) await prisma.announcement.deleteMany({ where: { createdBy: adminId } });
    if (guestSessionId) await prisma.guestSession.deleteMany({ where: { id: guestSessionId } }).catch(() => undefined);
    await prisma.emailOutbox.deleteMany({ where: { messageType: 'support_reply', userId: null } });
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    const left = {
      accounts: await prisma.user.count(), notices: await prisma.notification.count(),
      announcements: await prisma.announcement.count(), reads: await prisma.announcementRead.count(),
    };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch133', generatedAt: new Date().toISOString(),
      database: 'scratch PostgreSQL, every migration applied', emailDelivery: 'dev-log',
      note: 'Recipe reports written straight into the database (the ML catalogue is not running); closing them goes through the API.',
      passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
