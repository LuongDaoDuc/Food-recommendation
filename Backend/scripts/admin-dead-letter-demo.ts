/**
 * Live run of the admin e-mail outbox view (report chapter 42) on the real
 * PostgreSQL database. The script starts, by itself:
 *   - a local SMTP sink (smtp-server, 127.0.0.1:SMTP_SINK_PORT) that first
 *     answers every RCPT with 550 (a broken mail setup), then is "fixed";
 *   - the built Backend (dist/main.js) on DEMO_PORT (3103) with
 *     EMAIL_DELIVERY=smtp pointing to that sink and a 1 s worker poll.
 *
 * Scenarios:
 *   1. While SMTP is broken: register U (verify_email), forgot-password for a
 *      verified V (password_reset), register W -> all three dead_letter.
 *   2. Admin: stats / summary / list (dead_letter) -> metadata only.
 *   3. Access + validation: user 403, missing reason 400.
 *   4. SMTP fixed. Admin resends U -> new mail -> verify-email -> login.
 *      Resending the same failed row again -> 409 outbox_superseded.
 *   5. Admin resends V -> reset mail -> reset-password -> login with new password.
 *   6. W disabled by the admin -> resend -> 409 outbox_recipient_ineligible.
 *   7. Resend of a sent row -> 409 outbox_not_resendable.
 *   8. audit_events admin.email_resent; server log has no token / recipient.
 *
 * Accounts: demo.user.<run>.* and demo.admin.<run>@example.com, deleted at the
 * end (all demo.user.* / demo.admin.* leftovers too, never other accounts).
 * Passwords and tokens are random and never written out.
 * Needs `npm run build` first. Writes Report/report_assets/<OUTPUT_NAME>
 * (default admin_dead_letter_live_ch42.json).
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SMTPServer } from 'smtp-server';
import { provisionAccount } from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const PORT = Number(process.env.DEMO_PORT ?? 3103);
const SINK_PORT = Number(process.env.SMTP_SINK_PORT ?? 2526);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const RUN = Date.now().toString(36);
const EMAIL_U = `demo.user.${RUN}.u@example.com`;
const EMAIL_V = `demo.user.${RUN}.v@example.com`;
const EMAIL_W = `demo.user.${RUN}.w@example.com`;
const ADMIN_EMAIL = `demo.admin.${RUN}@example.com`;
const PW = `${randomBytes(18).toString('base64url')}-1`;
const PW_NEW = `${randomBytes(18).toString('base64url')}-1`;
const ADMIN_PW = `${randomBytes(18).toString('base64url')}-1`;
const OUTPUT = process.env.OUTPUT_NAME ?? 'admin_dead_letter_live_ch42.json';
const LOG_PATH = process.env.SERVER_LOG ?? join(__dirname, '..', `admin-dead-letter-demo-${RUN}.log`);

const steps: Array<Record<string, unknown>> = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (p: string) => argon2.hash(p, { type: argon2.argon2id });

interface Captured { to: string[]; text: string; receivedAt: number }
const inbox: Captured[] = [];
let smtpBroken = true;
let rejectedRcpt = 0;

function decodeQp(s: string): string {
  return Buffer.from(
    s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
    'latin1',
  ).toString('utf8');
}

function plainText(raw: string): string {
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' '))?.[1];
  for (const part of boundary ? raw.split(`--${boundary}`) : [raw]) {
    const idx = part.search(/\r?\n\r?\n/);
    if (idx < 0) continue;
    const h = part.slice(0, idx);
    if (!/Content-Type: text\/plain/i.test(h)) continue;
    const body = part.slice(idx).trim();
    const cte = /Content-Transfer-Encoding: (\S+)/i.exec(h)?.[1]?.toLowerCase();
    return cte === 'quoted-printable' ? decodeQp(body) : cte === 'base64' ? Buffer.from(body, 'base64').toString('utf8') : body;
  }
  return '';
}

function startSink(): Promise<SMTPServer> {
  const server = new SMTPServer({
    secure: false,
    authOptional: true,
    // The child gets throw-away SMTP credentials (process.env wins over the
    // user's .env, whose real provider is never contacted); the sink accepts them.
    allowInsecureAuth: true,
    disabledCommands: ['STARTTLS'],
    onAuth(_auth, _session, cb) {
      cb(null, { user: 'demo' });
    },
    logger: false,
    onRcptTo(_address, _session, cb) {
      if (smtpBroken) {
        rejectedRcpt += 1;
        return cb(Object.assign(new Error('5.7.1 Sender not authorized (demo: broken mail setup)'), { responseCode: 550 }));
      }
      cb();
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        inbox.push({
          to: session.envelope.rcptTo.map((r) => r.address),
          text: plainText(Buffer.concat(chunks).toString('utf8')),
          receivedAt: Date.now(),
        });
        cb();
      });
    },
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(SINK_PORT, '127.0.0.1', () => resolve(server));
  });
}

function startBackend(): ChildProcess {
  const log = createWriteStream(LOG_PATH);
  const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'development',
      EMAIL_DELIVERY: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(SINK_PORT),
      SMTP_SECURE: 'false',
      SMTP_USER: 'demo-sink',
      SMTP_PASSWORD: randomBytes(12).toString('base64url'),
      EMAIL_FROM: 'Food Rec Demo <no-reply@example.com>',
      EMAIL_OUTBOX_KEY: randomBytes(32).toString('base64'),
      EMAIL_OUTBOX_KEY_ID: `demo-${RUN}`,
      APP_PUBLIC_URL: 'http://localhost:5173',
      EMAIL_WORKER_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

async function call(step: string, method: string, path: string, body?: unknown, token?: string) {
  const t0 = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Connection: 'close',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const code = json?.error?.code ?? null;
  steps.push({ step, request: `${method} /api/v1${path.replace(/[0-9a-f-]{36}/g, ':id')}`, status: res.status, ms, code });
  console.log(step, res.status, `${ms} ms`, code ?? '');
  return { status: res.status, json, code, text, at: Date.now() };
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined> | T | undefined, timeoutMs: number): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v !== undefined) return v;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function rowsOf(prisma: PrismaClient, email: string) {
  return prisma.emailOutbox.findMany({
    where: { user: { emailNormalized: email } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, status: true, messageType: true, lastErrorCode: true, payloadPurgedAt: true, sentAt: true, createdAt: true },
  });
}

const deadRowOf = (prisma: PrismaClient, email: string) =>
  waitFor(`dead_letter for ${email}`, async () => (await rowsOf(prisma, email)).find((r) => r.status === 'dead_letter'), 20_000);

const mailTo = (email: string, after: number, kind: 'verify' | 'reset') =>
  inbox.find((m) => m.to.includes(email) && m.receivedAt >= after && m.text.includes(kind === 'verify' ? '/verify-email?token=' : '/reset-password?token='));

const tokenOf = (mail: Captured) => /\?token=([A-Za-z0-9_-]+)/.exec(mail.text)?.[1] as string;

async function cleanup(prisma: PrismaClient) {
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { emailNormalized: { startsWith: 'demo.user.', endsWith: '@example.com' } },
        { emailNormalized: { startsWith: 'demo.admin.', endsWith: '@example.com' } },
      ],
    },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return { users: ids.length };
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    environment: {
      smtp: `local smtp-server sink 127.0.0.1:${SINK_PORT}; phase 1 answers every RCPT with 550, phase 2 accepts — not a public provider`,
      backend: `dist/main.js on :${PORT}, NODE_ENV=development, EMAIL_DELIVERY=smtp, poll 1000 ms`,
      database: 'real PostgreSQL from .env',
    },
  };
  let backend: ChildProcess | null = null;
  let sink: SMTPServer | null = null;
  try {
    sink = await startSink();
    backend = startBackend();
    await waitFor('backend /health', async () => {
      try {
        return (await fetch(`${BASE}/health`)).ok ? true : undefined;
      } catch {
        return undefined;
      }
    }, 60_000);
    await provisionAccount(prisma, hash, { email: ADMIN_EMAIL, password: ADMIN_PW, role: 'admin' });
    await provisionAccount(prisma, hash, { email: EMAIL_V, password: PW, role: 'user' });
    const deadBefore = await prisma.emailOutbox.count({ where: { status: 'dead_letter' } });

    // ---- 1. broken SMTP -> dead_letter ---------------------------------------
    await call('1. register U (SMTP broken)', 'POST', '/auth/register', { email: EMAIL_U, password: PW });
    await call('1. forgot-password V (SMTP broken)', 'POST', '/auth/forgot-password', { email: EMAIL_V });
    await call('1. register W (SMTP broken)', 'POST', '/auth/register', { email: EMAIL_W, password: PW });
    const deadU = await deadRowOf(prisma, EMAIL_U);
    const deadV = await deadRowOf(prisma, EMAIL_V);
    const deadW = await deadRowOf(prisma, EMAIL_W);
    out.brokenSmtp = {
      rejectedRcpt,
      rows: [deadU, deadV, deadW].map((r) => ({
        messageType: r.messageType, status: r.status, lastErrorCode: r.lastErrorCode, payloadPurged: r.payloadPurgedAt !== null,
      })),
    };

    // ---- 2. admin view ---------------------------------------------------------
    const adminLogin = await call('2. admin login', 'POST', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PW });
    // Ch.46: admin changes need a step-up made at most 5 minutes earlier.
    const stepUp = await call('2. admin step-up (ch.46)', 'POST', '/auth/step-up', { currentPassword: ADMIN_PW },
      adminLogin.json.accessToken as string);
    const admin = stepUp.json.accessToken as string;
    const stats = await call('2. GET admin/stats', 'GET', '/admin/stats', undefined, admin);
    const summary = await call('2. GET admin/email-outbox/summary', 'GET', '/admin/email-outbox/summary', undefined, admin);
    const list = await call('2. GET admin/email-outbox?status=dead_letter', 'GET', '/admin/email-outbox?status=dead_letter&limit=100', undefined, admin);
    const ours = (list.json.items as any[]).filter((i) => [deadU.id, deadV.id, deadW.id].includes(i.id));
    out.adminView = {
      deadLetterInDbBeforeRun: deadBefore,
      statsEmailDeadLetter: stats.json.emailDeadLetter,
      statsMatchesDb: stats.json.emailDeadLetter === (await prisma.emailOutbox.count({ where: { status: 'dead_letter' } })),
      summary: summary.json,
      listTotal: list.json.total,
      demoRowsListed: ours.length,
      demoRows: ours.map((i) => ({
        messageType: i.messageType, status: i.status, attempts: `${i.attemptCount}/${i.maxAttempts}`,
        lastErrorCode: i.lastErrorCode, payloadPurged: i.payloadPurged, resendable: i.resendable,
      })),
      itemFields: ours[0] ? Object.keys(ours[0]).sort() : [],
      responseMentionsPayloadOrToken: /ciphertext|nonce|wrapped|token/i.test(list.text),
    };

    // ---- 3. access + validation -------------------------------------------------
    const userLogin = await call('3. user V login', 'POST', '/auth/login', { email: EMAIL_V, password: PW });
    const asUser = await call('3. user GET admin/email-outbox', 'GET', '/admin/email-outbox', undefined, userLogin.json.accessToken);
    const noAuth = await call('3. anonymous GET admin/email-outbox', 'GET', '/admin/email-outbox');
    const noReason = await call('3. resend without reason', 'POST', `/admin/email-outbox/${deadU.id}/resend`, {}, admin);
    out.accessAndValidation = {
      user: { status: asUser.status, code: asUser.code },
      anonymous: { status: noAuth.status, code: noAuth.code },
      missingReason: { status: noReason.status, code: noReason.code, fields: (noReason.json?.error?.details ?? []).map((d: any) => d.field) },
    };

    // ---- 4. fix SMTP, resend U -> verify -> login -----------------------------
    smtpBroken = false;
    const resendU = await call('4. resend U (verify_email)', 'POST', `/admin/email-outbox/${deadU.id}/resend`, { reason: 'SMTP sender fixed (demo)' }, admin);
    const mailU = await waitFor('verify mail U', () => mailTo(EMAIL_U, resendU.at - 2000, 'verify'), 20_000);
    const verifyU = await call('4. verify-email with the new link', 'POST', '/auth/verify-email', { token: tokenOf(mailU), password: PW });
    const loginU = await call('4. login U', 'POST', '/auth/login', { email: EMAIL_U, password: PW });
    const againU = await call('4. resend the same failed row again', 'POST', `/admin/email-outbox/${deadU.id}/resend`, { reason: 'second click (demo)' }, admin);
    const listU = await call('4. list U after resend', 'GET', `/admin/email-outbox?userId=${(await prisma.user.findUniqueOrThrow({ where: { emailNormalized: EMAIL_U } })).id}`, undefined, admin);
    out.resendVerify = {
      status: resendU.status,
      newOutboxStatusInResponse: resendU.json?.outbox?.status,
      newOutboxIdDiffers: resendU.json?.outbox?.id !== deadU.id,
      resendToMailMs: mailU.receivedAt - resendU.at,
      verifyStatus: verifyU.status,
      loginStatus: loginU.status,
      secondResend: { status: againU.status, code: againU.code, newerStatus: againU.json?.error?.details?.newerStatus },
      rowsAfter: (listU.json.items as any[]).map((i) => ({ status: i.status, resendable: i.resendable })),
    };

    // ---- 5. resend V (password_reset) -> reset -> login ------------------------
    const resendV = await call('5. resend V (password_reset)', 'POST', `/admin/email-outbox/${deadV.id}/resend`, { reason: 'user still locked out (demo)' }, admin);
    const mailV = await waitFor('reset mail V', () => mailTo(EMAIL_V, resendV.at - 2000, 'reset'), 20_000);
    const resetV = await call('5. reset-password with the new link', 'POST', '/auth/reset-password', { token: tokenOf(mailV), newPassword: PW_NEW });
    const loginV = await call('5. login V with new password', 'POST', '/auth/login', { email: EMAIL_V, password: PW_NEW });
    out.resendReset = {
      status: resendV.status, resendToMailMs: mailV.receivedAt - resendV.at, resetStatus: resetV.status, loginNewPassword: loginV.status,
    };

    // ---- 6. ineligible ---------------------------------------------------------
    const wId = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: EMAIL_W } })).id;
    const disable = await call('6. admin disables W', 'PATCH', `/admin/users/${wId}/status`, { isActive: false, reason: 'spam sign-up (demo)' }, admin);
    const resendW = await call('6. resend W (disabled account)', 'POST', `/admin/email-outbox/${deadW.id}/resend`, { reason: 'try anyway (demo)' }, admin);
    out.ineligible = { disableStatus: disable.status, status: resendW.status, code: resendW.code, details: resendW.json?.error?.details };

    // ---- 7. not resendable -------------------------------------------------------
    const sentRow = (await rowsOf(prisma, EMAIL_U)).find((r) => r.status === 'sent');
    const resendSent = await call('7. resend a sent row', 'POST', `/admin/email-outbox/${sentRow?.id}/resend`, { reason: 'wrong row (demo)' }, admin);
    const unknown = await call('7. resend unknown id', 'POST', `/admin/email-outbox/00000000-0000-4000-8000-000000000000/resend`, { reason: 'typo (demo)' }, admin);
    out.notResendable = {
      sent: { status: resendSent.status, code: resendSent.code, details: resendSent.json?.error?.details },
      unknown: { status: unknown.status, code: unknown.code },
    };

    // ---- 8. audit --------------------------------------------------------------
    const adminId = (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: ADMIN_EMAIL } })).id;
    const audits = await prisma.auditEvent.findMany({
      where: { actorUserId: adminId, eventType: 'admin.email_resent' },
      orderBy: { occurredAt: 'asc' },
    });
    out.audit = {
      emailResentEvents: audits.length,
      metadataKeys: audits[0] ? Object.keys(audits[0].metadata as object).sort() : [],
      messageTypes: audits.map((a) => (a.metadata as any).messageType),
      previousErrorCodes: audits.map((a) => (a.metadata as any).previousErrorCode),
      metadataMentionsRecipient: audits.some((a) => JSON.stringify(a.metadata).includes('@')),
    };
    out.mailsCaptured = inbox.length;
  } catch (error) {
    out.error = String(error);
    throw error;
  } finally {
    out.steps = steps;
    out.cleanup = await cleanup(prisma).catch((e) => ({ error: String(e) }));
    await prisma.$disconnect();
    backend?.kill();
    await sleep(500);
    await new Promise<void>((r) => (sink ? sink.close(() => r()) : r()));
    const log = readFileSync(LOG_PATH, 'utf8');
    const tokens = inbox.map(tokenOf).filter(Boolean);
    out.serverLog = {
      lines: log.split(/\r?\n/).filter(Boolean).length,
      deadLetterLines: log.split(/\r?\n/).filter((l) => l.includes('dead_letter')).length,
      containsAnyToken: tokens.some((t) => log.includes(t)),
      containsAnyRecipient: [EMAIL_U, EMAIL_V, EMAIL_W].some((e) => log.toLowerCase().includes(e)),
    };
    const path = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT);
    writeFileSync(path, JSON.stringify(out, null, 2));
    console.log(`Wrote ${path}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
