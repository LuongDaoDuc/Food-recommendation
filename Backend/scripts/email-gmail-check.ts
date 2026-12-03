/**
 * One-off check of EMAIL_DELIVERY=smtp against the provider configured in the
 * root .env (e.g. Gmail). Never prints the SMTP user, password, recipient,
 * token or outbox key.
 *
 *   1. SMTP connect + login (nodemailer verify) with the .env settings.
 *   2. Starts dist/main.js on DEMO_PORT (default 3101, NODE_ENV=development,
 *      everything else from .env) and registers <local>+frs-test-<run>@<domain>
 *      derived from SMTP_USER, so the e-mail lands in the sender's own inbox
 *      and cannot collide with an existing account.
 *   3. Waits for the outbox row to become 'sent' (or a terminal failure).
 *   4. Deletes exactly the account created by this run (by id), unless
 *      KEEP_ACCOUNT=1 (then the link in the e-mail can be clicked).
 *
 * Writes Report/report_assets/email_smtp_provider_check_ch38.json (no addresses).
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { config } from 'dotenv';
import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTransport } from 'nodemailer';
import { validateEnvironment } from '../src/config/environment.validation';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const PORT = Number(process.env.DEMO_PORT ?? 3101);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const RUN = Date.now().toString(36);
const LOG_PATH = join(__dirname, '..', `email-provider-check-${RUN}.log`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const out: Record<string, unknown> = { generatedAt: new Date().toISOString() };
  const env = validateEnvironment({ ...process.env, NODE_ENV: 'development' });
  if (env.EMAIL_DELIVERY !== 'smtp') throw new Error('EMAIL_DELIVERY is not smtp in .env');
  const user = String(process.env.SMTP_USER ?? '');
  const at = user.lastIndexOf('@');
  if (at < 1) throw new Error('SMTP_USER is not an e-mail address; cannot derive the test recipient.');
  const recipient = `${user.slice(0, at).split('+')[0]}+frs-test-${RUN}${user.slice(at)}`;
  const domain = user.slice(at + 1).toLowerCase();
  out.provider = { host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE, senderDomain: domain };
  out.fromMatchesSmtpUser = String(env.EMAIL_FROM).toLowerCase().includes(user.toLowerCase());
  console.log(`SMTP ${env.SMTP_HOST}:${env.SMTP_PORT} secure=${env.SMTP_SECURE}`);

  // ---- 1. connect + login ----------------------------------------------------
  const transporter = createTransport({
    host: String(env.SMTP_HOST),
    port: Number(env.SMTP_PORT),
    secure: Boolean(env.SMTP_SECURE),
    requireTLS: !env.SMTP_SECURE,
    auth: { user, pass: String(process.env.SMTP_PASSWORD ?? '') },
    connectionTimeout: 15_000,
  });
  const t0 = performance.now();
  try {
    await transporter.verify();
    out.verify = { ok: true, ms: Math.round(performance.now() - t0) };
    console.log('1. SMTP login OK', out.verify);
  } catch (error) {
    const e = error as { code?: string; responseCode?: number };
    out.verify = { ok: false, code: e.code ?? null, responseCode: e.responseCode ?? null };
    console.log('1. SMTP login FAILED', out.verify);
    return out;
  } finally {
    transporter.close();
  }

  // ---- 2. real register through the Backend -----------------------------------
  const prisma = createPrismaClient();
  const log = createWriteStream(LOG_PATH);
  let backend: ChildProcess | null = null;
  let createdId: string | null = null;
  try {
    if (await prisma.user.findUnique({ where: { emailNormalized: recipient.toLowerCase() } })) {
      throw new Error('Test address already has an account; aborting (nothing deleted).');
    }
    backend = spawn(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    backend.stdout?.pipe(log);
    backend.stderr?.pipe(log);
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error('Backend did not start');
      await sleep(300);
    }

    const password = `${randomBytes(18).toString('base64url')}-1`;
    const res = await fetch(`${BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: recipient, password }),
    });
    const registeredAt = Date.now();
    console.log('2. POST /auth/register', res.status);
    const created = await prisma.user.findUnique({
      where: { emailNormalized: recipient.toLowerCase() },
      select: { id: true },
    });
    createdId = created?.id ?? null;

    let row = null;
    while (Date.now() - registeredAt < 90_000) {
      row = createdId ? await prisma.emailOutbox.findFirst({ where: { userId: createdId } }) : null;
      if (row && ['sent', 'dead_letter', 'expired', 'cancelled'].includes(row.status)) break;
      await sleep(500);
    }
    out.register = { status: res.status };
    out.outbox = row && {
      status: row.status,
      attemptCount: row.attemptCount,
      lastErrorCode: row.lastErrorCode,
      payloadPurged: row.payloadPurgedAt !== null,
      enqueueToSentMs: row.sentAt ? row.sentAt.getTime() - row.createdAt.getTime() : null,
    };
    console.log('3. outbox', out.outbox);
  } finally {
    backend?.kill();
    await sleep(500);
    if (createdId && process.env.KEEP_ACCOUNT !== '1') {
      await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: createdId }, { actorUserId: createdId }] } }),
        prisma.user.deleteMany({ where: { id: createdId } }),
      ]);
      out.cleanup = { deletedTestAccount: 1 };
    } else {
      out.cleanup = { deletedTestAccount: 0, kept: Boolean(createdId) };
    }
    await prisma.$disconnect();
    const text = readFileSync(LOG_PATH, 'utf8');
    out.serverLog = {
      containsRecipient: text.toLowerCase().includes(recipient.toLowerCase()),
      containsSmtpUser: text.toLowerCase().includes(user.toLowerCase()),
      outboxLines: text.split(/\r?\n/).filter((l) => l.includes('EmailOutbox')).map((l) => l.replace(/^.*\[EmailOutbox\]\s*/, '')),
    };
  }
  return out;
}

main()
  .then((out) => {
    const path = join(__dirname, '..', '..', 'Report', 'report_assets', 'email_smtp_provider_check_ch38.json');
    writeFileSync(path, JSON.stringify(out, null, 2));
    console.log(JSON.stringify({ ...out, generatedAt: undefined }, null, 2));
  })
  .catch((e) => {
    console.error(String(e));
    process.exitCode = 1;
  });
