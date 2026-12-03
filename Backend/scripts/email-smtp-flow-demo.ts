/**
 * Live run of the SMTP e-mail delivery (report chapter 38) on the real
 * PostgreSQL database. The script starts, by itself:
 *   - a local SMTP sink (smtp-server, 127.0.0.1:SMTP_SINK_PORT, no TLS/auth),
 *     which rejects RCPT for addresses containing "+reject" with 550;
 *   - the built Backend (dist/main.js) on PORT=3101 with EMAIL_DELIVERY=smtp
 *     pointing to that sink, a random EMAIL_OUTBOX_KEY and a 1 s poll.
 *
 * This proves the whole path register/forgot -> outbox -> SMTP -> link ->
 * verify/reset; it does NOT test a public provider (Gmail, Brevo …): that
 * needs the user's SMTP credentials in .env.
 *
 * Scenarios:
 *   1. SMTP down at register -> retry_wait (econnection), payload encrypted
 *      in the DB; sink started -> delivered on the next attempt.
 *   2. Register -> e-mail -> link token -> verify-email -> login.
 *   3. Forgot password -> e-mail -> reset-password -> login new / old.
 *   4. Recipient rejected with 550 -> dead_letter, payload purged.
 *   5. Forgot password for an unknown address -> no e-mail (same 202).
 *
 * Demo accounts (demo.user.<run>.*@example.com) are deleted at the end.
 * Passwords and tokens are random and never written out.
 * Writes Report/report_assets/email_smtp_flow_live_ch38.json (OUTPUT_NAME).
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SMTPServer } from 'smtp-server';
import { config } from 'dotenv';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const PORT = Number(process.env.DEMO_PORT ?? 3101);
const SINK_PORT = Number(process.env.SMTP_SINK_PORT ?? 2525);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const PUBLIC_URL = 'http://localhost:5173';
const RUN = Date.now().toString(36);
const EMAIL_A = `demo.user.${RUN}.a@example.com`;
const EMAIL_B = `demo.user.${RUN}.b@example.com`;
const EMAIL_REJECT = `demo.user.${RUN}+reject@example.com`;
const EMAIL_UNKNOWN = `demo.user.${RUN}.nobody@example.com`;
const PW1 = `${randomBytes(18).toString('base64url')}-1`;
const PW2 = `${randomBytes(18).toString('base64url')}-1`;
const OUTPUT = process.env.OUTPUT_NAME ?? 'email_smtp_flow_live_ch38.json';
const LOG_PATH = process.env.SERVER_LOG ?? join(__dirname, '..', `email-smtp-demo-${RUN}.log`);

const steps: Array<Record<string, unknown>> = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Captured {
  to: string[];
  subject: string;
  text: string;
  html: string;
  receivedAt: number;
  rawBytes: number;
}
const inbox: Captured[] = [];
const rejected: string[] = [];

// ---- minimal MIME helpers (nodemailer output: multipart/alternative, QP or base64)
function decodeQp(s: string): string {
  const bytes = Buffer.from(
    s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
    'latin1',
  );
  return bytes.toString('utf8');
}
/** RFC 2047: whitespace between adjacent encoded-words is dropped; bytes of one character may span words. */
function decodeWord(s: string): string {
  const joined = s.replace(/(\?=)\s+(=\?)/g, '$1$2');
  const out: Buffer[] = [];
  let rest = joined;
  const re = /=\?utf-8\?([bq])\?([^?]*)\?=/i;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    out.push(Buffer.from(rest.slice(0, m.index), 'utf8'));
    const [, enc, body] = m;
    out.push(
      enc.toLowerCase() === 'b'
        ? Buffer.from(body, 'base64')
        : Buffer.from(body.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'),
    );
    rest = rest.slice(m.index + m[0].length);
  }
  out.push(Buffer.from(rest, 'utf8'));
  return Buffer.concat(out).toString('utf8');
}
function parseMessage(raw: string): { subject: string; text: string; html: string } {
  const [head] = raw.split(/\r?\n\r?\n/);
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  const subject = decodeWord(/^Subject: (.*)$/im.exec(unfolded)?.[1] ?? '');
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(unfolded)?.[1];
  const parts = boundary ? raw.split(`--${boundary}`) : [raw];
  let text = '';
  let html = '';
  for (const part of parts) {
    const idx = part.search(/\r?\n\r?\n/);
    if (idx < 0) continue;
    const h = part.slice(0, idx).replace(/\r?\n[ \t]+/g, ' ');
    const body = part.slice(idx).trim();
    const cte = /Content-Transfer-Encoding: (\S+)/i.exec(h)?.[1]?.toLowerCase();
    const decoded =
      cte === 'quoted-printable' ? decodeQp(body) : cte === 'base64' ? Buffer.from(body, 'base64').toString('utf8') : body;
    if (/Content-Type: text\/plain/i.test(h)) text = decoded;
    if (/Content-Type: text\/html/i.test(h)) html = decoded;
  }
  return { subject, text, html };
}

function startSink(): Promise<SMTPServer> {
  const server = new SMTPServer({
    secure: false,
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    logger: false,
    onRcptTo(address, _session, cb) {
      if (address.address.includes('+reject')) {
        rejected.push(address.address);
        const err = Object.assign(new Error('5.1.1 Mailbox does not exist'), { responseCode: 550 });
        return cb(err);
      }
      cb();
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        inbox.push({
          to: session.envelope.rcptTo.map((r) => r.address),
          ...parseMessage(raw),
          receivedAt: Date.now(),
          rawBytes: Buffer.byteLength(raw),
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
      EMAIL_FROM: 'Food Rec Demo <no-reply@example.com>',
      EMAIL_OUTBOX_KEY: randomBytes(32).toString('base64'),
      EMAIL_OUTBOX_KEY_ID: `demo-${RUN}`,
      APP_PUBLIC_URL: PUBLIC_URL,
      EMAIL_WORKER_INTERVAL_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

async function call(step: string, method: string, path: string, body?: unknown) {
  const t0 = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Connection: 'close' },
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
  const code = json?.code ?? json?.error?.code ?? null;
  steps.push({ step, request: `${method} /api/v1${path}`, status: res.status, ms, code });
  console.log(step, res.status, `${ms} ms`, code ?? '');
  return { status: res.status, json, code, at: Date.now() };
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

function mailFor(email: string, kind: 'verify' | 'reset', after = 0): Captured | undefined {
  return inbox.find(
    (m) => m.to.includes(email) && m.receivedAt >= after && m.text.includes(kind === 'verify' ? '/verify-email?token=' : '/reset-password?token='),
  );
}

function tokenFrom(mail: Captured): { token: string; link: string } {
  const link = /(https?:\/\/\S+\?token=[A-Za-z0-9_-]+)/.exec(mail.text)?.[1];
  if (!link) throw new Error('No link in e-mail');
  return { link, token: new URL(link).searchParams.get('token') as string };
}

function describeMail(mail: Captured, token: string) {
  return {
    subject: mail.subject,
    linkPrefix: tokenFrom(mail).link.split('?')[0],
    tokenLength: token.length,
    textMentionsValidity: /hiệu lực (24 giờ|30 phút)/.test(mail.text),
    htmlHasButtonLink: mail.html.includes(`token=${token}`),
    htmlLangVi: mail.html.includes('lang="vi"'),
    rawBytes: mail.rawBytes,
  };
}

async function outboxRows(prisma: PrismaClient, email: string) {
  const user = await prisma.user.findUnique({ where: { emailNormalized: email.toLowerCase() }, select: { id: true } });
  if (!user) return [];
  return prisma.emailOutbox.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } });
}

function rowSummary(r: Awaited<ReturnType<typeof outboxRows>>[number]) {
  return {
    messageType: r.messageType,
    status: r.status,
    attemptCount: r.attemptCount,
    maxAttempts: r.maxAttempts,
    lastErrorCode: r.lastErrorCode,
    payloadPresent: r.payloadCiphertext !== null,
    payloadPurged: r.payloadPurgedAt !== null,
    keyIdIsDemo: r.encryptionKeyId === `demo-${RUN}`,
    sendDelayMs: r.sentAt ? r.sentAt.getTime() - r.createdAt.getTime() : null,
  };
}

async function cleanup(prisma: PrismaClient) {
  const users = await prisma.user.findMany({
    // All demo.user.* accounts (also leftovers of an interrupted run), never others.
    where: { emailNormalized: { startsWith: 'demo.user.', endsWith: '@example.com' } },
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
      smtp: `local smtp-server sink 127.0.0.1:${SINK_PORT} (no TLS, no auth) — not a public provider`,
      backend: `dist/main.js on :${PORT}, NODE_ENV=development, EMAIL_DELIVERY=smtp, poll 1000 ms`,
      database: 'real PostgreSQL from .env',
    },
  };
  let backend: ChildProcess | null = null;
  let sink: SMTPServer | null = null;
  try {
    backend = startBackend();
    await waitFor('backend /health', async () => {
      try {
        return (await fetch(`${BASE}/health`)).ok ? true : undefined;
      } catch {
        return undefined;
      }
    }, 60_000);

    // ---- 1. SMTP down -> retry ------------------------------------------------
    const regB = await call('1. register B while SMTP is down', 'POST', '/auth/register', { email: EMAIL_B, password: PW1 });
    const pendingB = await waitFor('B retry_wait', async () => {
      const rows = await outboxRows(prisma, EMAIL_B);
      return rows[0]?.status === 'retry_wait' ? rows[0] : undefined;
    }, 15_000);
    const storedCiphertextB = Buffer.from(pendingB.payloadCiphertext as Uint8Array);
    const storedWrappedB = Buffer.from(pendingB.wrappedDataKey as Uint8Array);
    out.retryWhileDown = { registerStatus: regB.status, rowAfterFirstAttempt: rowSummary(pendingB), nextAttemptInMs: pendingB.nextAttemptAt.getTime() - Date.now() };

    sink = await startSink();
    console.log('SMTP sink listening');

    // ---- 2. Register -> verify -> login --------------------------------------
    const regA = await call('2. register A', 'POST', '/auth/register', { email: EMAIL_A, password: PW1 });
    const mailA = await waitFor('verification mail A', () => mailFor(EMAIL_A, 'verify'), 20_000);
    const { token: tokenA } = tokenFrom(mailA);
    const loginBefore = await call('2. login A before verify', 'POST', '/auth/login', { email: EMAIL_A, password: PW1 });
    const verifyA = await call('2. verify-email with token from e-mail', 'POST', '/auth/verify-email', { token: tokenA, password: PW1 });
    const verifyAgain = await call('2. verify-email again (one-time)', 'POST', '/auth/verify-email', { token: tokenA, password: PW1 });
    const loginA = await call('2. login A after verify', 'POST', '/auth/login', { email: EMAIL_A, password: PW1 });
    const rowsA = await outboxRows(prisma, EMAIL_A);
    out.registerVerify = {
      registerStatus: regA.status,
      registerToMailMs: mailA.receivedAt - regA.at,
      mail: describeMail(mailA, tokenA),
      loginBeforeVerify: { status: loginBefore.status, code: loginBefore.code },
      verifyStatus: verifyA.status,
      verifyAgain: { status: verifyAgain.status, code: verifyAgain.code },
      loginAfterVerify: loginA.status,
      outbox: rowsA.map(rowSummary),
    };

    // ---- 3. Forgot -> reset -> login -----------------------------------------
    const forgot = await call('3. forgot-password A', 'POST', '/auth/forgot-password', { email: EMAIL_A });
    const mailR = await waitFor('reset mail A', () => mailFor(EMAIL_A, 'reset'), 20_000);
    const { token: tokenR } = tokenFrom(mailR);
    const reset = await call('3. reset-password with token from e-mail', 'POST', '/auth/reset-password', { token: tokenR, newPassword: PW2 });
    const loginOld = await call('3. login with old password', 'POST', '/auth/login', { email: EMAIL_A, password: PW1 });
    const loginNew = await call('3. login with new password', 'POST', '/auth/login', { email: EMAIL_A, password: PW2 });
    out.forgotReset = {
      forgotStatus: forgot.status,
      forgotToMailMs: mailR.receivedAt - forgot.at,
      mail: describeMail(mailR, tokenR),
      resetStatus: reset.status,
      loginOldPassword: loginOld.status,
      loginNewPassword: loginNew.status,
      outbox: (await outboxRows(prisma, EMAIL_A)).map(rowSummary),
    };

    // ---- 4. Permanent rejection -----------------------------------------------
    const regX = await call('4. register address rejected with 550', 'POST', '/auth/register', { email: EMAIL_REJECT, password: PW1 });
    const deadX = await waitFor('dead_letter', async () => {
      const rows = await outboxRows(prisma, EMAIL_REJECT);
      return rows[0]?.status === 'dead_letter' ? rows[0] : undefined;
    }, 20_000);
    out.permanentRejection = {
      registerStatus: regX.status,
      sinkRejectedRcpt: rejected.includes(EMAIL_REJECT.toLowerCase()) || rejected.includes(EMAIL_REJECT),
      row: rowSummary(deadX),
      mailsDelivered: inbox.filter((m) => m.to.includes(EMAIL_REJECT)).length,
    };

    // ---- 5. Unknown address ---------------------------------------------------
    const forgotUnknown = await call('5. forgot-password unknown address', 'POST', '/auth/forgot-password', { email: EMAIL_UNKNOWN });
    await sleep(4000);
    out.unknownAddress = {
      status: forgotUnknown.status,
      sameStatusAsKnown: forgotUnknown.status === forgot.status,
      mailsDelivered: inbox.filter((m) => m.to.includes(EMAIL_UNKNOWN)).length,
    };

    // ---- 1 (cont.). Retry succeeds once SMTP is up ------------------------------
    const mailB = await waitFor('verification mail B (after backoff)', () => mailFor(EMAIL_B, 'verify'), 60_000);
    const { token: tokenB } = tokenFrom(mailB);
    const verifyB = await call('1. verify-email B (retried delivery)', 'POST', '/auth/verify-email', { token: tokenB, password: PW1 });
    const rowsB = await outboxRows(prisma, EMAIL_B);
    const tokenBytes = Buffer.from(tokenB, 'utf8');
    out.retryWhileDown = {
      ...(out.retryWhileDown as object),
      registerToMailMs: mailB.receivedAt - regB.at,
      verifyStatus: verifyB.status,
      rowAfterDelivery: rowSummary(rowsB[0]),
      storedPayloadContainedToken:
        storedCiphertextB.includes(tokenBytes) || storedWrappedB.includes(tokenBytes),
      storedPayloadContainedEmail:
        storedCiphertextB.includes(Buffer.from(EMAIL_B)) || storedWrappedB.includes(Buffer.from(EMAIL_B)),
      storedCiphertextBytes: storedCiphertextB.length,
    };

    // ---- Overall --------------------------------------------------------------
    const all = await prisma.emailOutbox.findMany({
      where: { user: { emailNormalized: { startsWith: `demo.user.${RUN}` } } },
    });
    out.summary = {
      outboxRows: all.length,
      byStatus: all.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {}),
      finishedRowsWithPayload: all.filter((r) => r.finishedAt !== null && r.payloadCiphertext !== null).length,
      mailsCaptured: inbox.length,
    };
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
    // The Backend log must contain neither the tokens nor the recipients.
    const log = readFileSync(LOG_PATH, 'utf8');
    const tokens = inbox.map((m) => /\?token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter((t): t is string => !!t);
    out.serverLog = {
      lines: log.split(/\r?\n/).filter(Boolean).length,
      outboxLines: log.split(/\r?\n/).filter((l) => l.includes('EmailOutbox')).length,
      containsAnyToken: tokens.some((t) => log.includes(t)),
      containsAnyRecipient: [EMAIL_A, EMAIL_B, EMAIL_REJECT].some((e) => log.toLowerCase().includes(e.toLowerCase())),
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
