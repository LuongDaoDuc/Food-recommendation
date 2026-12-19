/**
 * Live check of chapter 132 (support questions from accounts and guests, the
 * administrators' inbox, the e-mail answer to a guest through the outbox)
 * against a SCRATCH PostgreSQL database, through a freshly built Backend
 * started with EMAIL_DELIVERY=dev-log. The ML service is not needed.
 * It never loads .env: DATABASE_URL must be in the environment, point at the
 * database the Backend uses, and name a database whose name contains "scratch".
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3132/api/v1 SERVER_LOG=<backend stdout file> \
 *     OUTPUT_NAME=ch132_live_check.json npx ts-node --transpile-only scripts/ch132-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten. The demo
 * accounts, the guest session, the questions and the outbox row of this run are
 * deleted at the end.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3132/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
const SERVER_LOG = process.env.SERVER_LOG;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const GUEST_EMAIL = `demo.guest.${RUN}@example.com`;
const GUEST_ANSWER = `Trial plans stay in the trial (${RUN}); an account starts fresh.`;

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

async function main() {
  const prisma = createPrismaClient();
  const emails: string[] = [];
  const ticketIds: string[] = [];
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
    if (await prisma.supportTicket.count() > 0) throw new Error('The scratch database already has support questions.');
    const admin = await account('admin', 0);
    const user = await account('user', 1);
    const other = await account('user', 2);
    const U = { bearer: user.token };
    const A = { bearer: admin.token };
    const guestToken = (await must(201, 'POST', '/guest/sessions', {})).json.guestToken as string;
    const G = { guest: guestToken };

    // Asking.
    const anonymous = await call('POST', '/support', {}, { subject: 'Hello', category: 'other', message: 'Anyone there?' });
    check('no account and no guest session: refused', anonymous.status === 401, anonymous.status);
    const asked = (await must(201, 'POST', '/support', U, {
      subject: 'Sodium on day 2', category: 'meal_plans', message: 'Day 2 has 2,400 mg of sodium. Is that right?', email: 'ignored@example.com',
    })).json;
    ticketIds.push(asked.id);
    const row = await prisma.supportTicket.findUniqueOrThrow({ where: { id: asked.id } });
    check('an account question keeps no e-mail address', row.contactEmail === null && row.userId === user.id && asked.answerByEmail === false);
    const noEmail = await call('POST', '/support', G, { subject: 'Trial plans', category: 'other', message: 'Do trial plans stay?' });
    check('a guest without an e-mail address is refused', noEmail.status === 400 && noEmail.code === 'guest_email_required', noEmail.code);
    const guestAsked = (await must(201, 'POST', '/support', G, {
      subject: 'Trial plans', category: 'other', message: 'Do trial plans stay when I register?', email: GUEST_EMAIL, language: 'vi',
    })).json;
    ticketIds.push(guestAsked.id);
    const guestRow = await prisma.supportTicket.findUniqueOrThrow({ where: { id: guestAsked.id } });
    guestSessionId = guestRow.guestSessionId;
    check('a guest question keeps the address and the language until it is answered',
      guestRow.contactEmail === GUEST_EMAIL && guestRow.language === 'vi' && guestRow.userId === null && guestAsked.answerByEmail === true);
    check('the guest view does not echo the address', !JSON.stringify(guestAsked).includes(GUEST_EMAIL));
    const peek = [
      await call('GET', `/support/${asked.id}`, G),
      await call('GET', `/support/${asked.id}`, { bearer: other.token }),
      await call('GET', `/support/${guestAsked.id}`, U),
    ];
    check('someone else’s question is not found (guest, other account, account on a guest question)',
      peek.every((p) => p.status === 404 && p.code === 'support_ticket_not_found'), peek.map((p) => p.status));
    const second = (await must(201, 'POST', '/support', U, { subject: 'Password', category: 'account', message: 'How do I change my password?' })).json;
    const third = (await must(201, 'POST', '/support', U, { subject: 'Photos', category: 'recipes', message: 'Some photos show other dishes.' })).json;
    ticketIds.push(second.id, third.id);
    const fourth = await call('POST', '/support', U, { subject: 'More', category: 'other', message: 'One more question here.' });
    check('a fourth open question is refused', fourth.status === 409 && fourth.code === 'support_too_many_open', fourth.code);
    const list = (await must(200, 'GET', '/support', U)).json;
    check('the account lists its 3 questions, 3 open of at most 3', list.total === 3 && list.open === 3 && list.maxOpen === 3);

    // The inbox.
    const queue = await must(200, 'GET', '/admin/support', A);
    check('the inbox has the 4 waiting questions, as account or guest', queue.json.open === 4
      && queue.json.items.filter((i: any) => i.asker === 'guest').length === 1, queue.json.items.map((i: any) => i.asker));
    check('the inbox shows no account id, account e-mail or guest address',
      ![user.id, user.email, GUEST_EMAIL, guestSessionId ?? 'x'].some((s) => queue.text.includes(s)));
    const userCannot = await call('GET', '/admin/support', U);
    check('an account cannot open the inbox', userCannot.status === 403);
    const noStep = await call('POST', `/admin/support/${asked.id}/reply`, A, { message: 'Hello' });
    check('answering needs a step-up', noStep.status === 403 && noStep.code === 'step_up_required');
    const S = { bearer: (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string };

    // Answer to the account: on the web, no e-mail.
    const outboxBefore = await prisma.emailOutbox.count({ where: { messageType: 'support_reply' } });
    const answered = (await must(200, 'POST', `/admin/support/${asked.id}/reply`, S, {
      message: 'Your target is below 2,000 mg. Use “Swap dish” on the soup.',
    })).json;
    check('answering an account: status answered, no e-mail queued', answered.status === 'answered'
      && await prisma.emailOutbox.count({ where: { messageType: 'support_reply' } }) === outboxBefore);
    const seen = await must(200, 'GET', `/support/${asked.id}`, U);
    check('the account reads the answer; the administrator is not named',
      seen.json.messages.map((m: any) => m.author).join() === 'person,admin' && !seen.text.includes(admin.id) && !seen.text.includes(admin.email));
    check('the follow-up puts it back in the queue',
      (await must(200, 'POST', `/support/${asked.id}/messages`, U, { message: 'Thank you, that worked.' })).json.status === 'open');
    check('the account closes it', (await must(200, 'POST', `/support/${asked.id}/close`, U)).json.closedBy === 'person');
    const late = await call('POST', `/support/${asked.id}/messages`, U, { message: 'One more thing.' });
    check('a closed question takes no message', late.status === 409 && late.code === 'support_ticket_closed', late.code);

    // Answer to the guest: e-mail through the outbox, address deleted.
    const guestAnswer = (await must(200, 'POST', `/admin/support/${guestAsked.id}/reply`, S, { message: GUEST_ANSWER })).json;
    const guestAfter = await prisma.supportTicket.findUniqueOrThrow({ where: { id: guestAsked.id } });
    check('answering a guest closes the question and deletes the address',
      guestAnswer.status === 'closed' && guestAfter.contactEmail === null && guestAfter.closedBy === 'admin');
    const outbox = await prisma.emailOutbox.findMany({ where: { messageType: 'support_reply', createdAt: { gte: guestAfter.createdAt } } });
    check('one answer e-mail queued, without an account (dev-log: recorded as sent, payload purged)',
      outbox.length === 1 && outbox[0].userId === null && outbox[0].status === 'sent' && outbox[0].payloadCiphertext === null,
      outbox.map((o) => ({ status: o.status, userId: o.userId })));
    if (SERVER_LOG) {
      const log = readFileSync(SERVER_LOG, 'utf8');
      check('the server log names the outbox row but not the answer text',
        outbox.length === 1 && log.includes(`Support reply ${outbox[0].id}`) && !log.includes(GUEST_ANSWER));
    }
    const guestView = (await must(200, 'GET', `/support/${guestAsked.id}`, G)).json;
    check('the guest sees the answer and that it was e-mailed', guestView.status === 'closed' && guestView.answerByEmail === true
      && guestView.messages.at(-1)?.body === GUEST_ANSWER);
    const twice = await call('POST', `/admin/support/${guestAsked.id}/reply`, S, { message: 'Again' });
    check('a closed guest question cannot be answered again', twice.status === 409 && twice.code === 'support_ticket_closed');

    // Close without answering.
    const noReason = await call('POST', `/admin/support/${second.id}/close`, S, {});
    check('closing needs a reason', noReason.status === 400);
    check('an administrator closes with a reason',
      (await must(200, 'POST', `/admin/support/${second.id}/close`, S, { reason: 'Answered on the Account page' })).json.closedBy === 'admin');

    // Outbox view of the administrators.
    const adminOutbox = await must(200, 'GET', '/admin/email-outbox?type=support_reply', A);
    const mailRow = adminOutbox.json.items.find((i: any) => i.id === outbox[0]?.id);
    check('the administrators’ outbox lists the answer as a guest row without an address, not resendable',
      mailRow && mailRow.userId === null && mailRow.email === null && mailRow.resendable === false && !adminOutbox.text.includes(GUEST_EMAIL));

    // Audit.
    const events = await prisma.auditEvent.findMany({ where: { actorUserId: admin.id, eventType: { startsWith: 'admin.support' } } });
    const kinds = events.map((e) => e.eventType).sort();
    check('audit: 2 answers, 1 close; no target and no address',
      kinds.join() === 'admin.support_closed,admin.support_replied,admin.support_replied'
      && events.every((e) => e.targetUserId === null) && !JSON.stringify(events).includes(GUEST_EMAIL), kinds);

    // Data download and deletion.
    const file = await must(200, 'GET', '/me/data-export', U);
    check('the data download has the 3 questions with messages, without the administrator or an address',
      file.json.supportQuestions?.length === 3 && file.json.supportQuestions[0].messages.length === 3
      && !file.text.includes(admin.id) && !file.text.includes('contactEmail'));
    await must(204, 'POST', '/auth/delete-account', U, { currentPassword: PASSWORD });
    check('deleting the account deletes its questions and messages',
      await prisma.supportTicket.count({ where: { id: { in: [asked.id, second.id, third.id] } } }) === 0
      && await prisma.supportMessage.count({ where: { ticketId: asked.id } }) === 0);
    if (guestSessionId) await prisma.guestSession.delete({ where: { id: guestSessionId } });
    const orphan = await prisma.supportTicket.findUnique({ where: { id: guestAsked.id } });
    check('when the trial is cleaned up, the guest question stays without the session or an address',
      orphan !== null && orphan.guestSessionId === null && orphan.contactEmail === null);
  } finally {
    await prisma.supportTicket.deleteMany({ where: { id: { in: ticketIds } } });
    if (guestSessionId) await prisma.guestSession.deleteMany({ where: { id: guestSessionId } }).catch(() => undefined);
    await prisma.emailOutbox.deleteMany({ where: { messageType: 'support_reply', userId: null } });
    await prisma.user.deleteMany({ where: { emailNormalized: { in: emails } } });
    const left = {
      accounts: await prisma.user.count(), questions: await prisma.supportTicket.count(),
      supportEmails: await prisma.emailOutbox.count({ where: { messageType: 'support_reply' } }),
    };
    await prisma.$disconnect();
    const passed = checks.filter((c) => c.ok).length;
    writeFileSync(FILE, JSON.stringify({
      chapter: 'ch132', generatedAt: new Date().toISOString(),
      database: 'scratch PostgreSQL, every migration applied', emailDelivery: 'dev-log',
      passed, total: checks.length, left, checks,
    }, null, 1));
    console.log(`${passed}/${checks.length}`, 'left', JSON.stringify(left));
  }
}
main().catch((error) => { console.error(error.message); process.exit(1); });
