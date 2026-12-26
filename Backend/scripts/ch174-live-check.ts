/**
 * Live check of chapter 174 on a SCRATCH PostgreSQL (127.0.0.1:5440 with a migrated food_rec_public database; never
 * the database of .env, which is not read):
 *   PART=before  the build made before ch.174, with the environment public-host.ts gave it (TRUST_PROXY=1);
 *   PART=after   the new build, started by "public-host.ts start --url".
 * It measures which addresses of this computer answer, whether a made-up X-Forwarded-For passes the login limit, and
 * what the VNPay IPN does with an unfinished payment. Nothing leaves this computer: the addresses called are its own,
 * the ML service and e-mail are off, and the IPN parameters are signed here with a random test secret.
 *
 *   PART=after OUTPUT_NAME=ch174_live_after.json DATABASE_URL="postgresql://postgres@127.0.0.1:5440/postgres?schema=auth" \
 *     npx ts-node --transpile-only scripts/ch174-live-check.ts
 */
import * as argon2 from 'argon2';
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { AUTH_RATE_LIMITS } from '../src/auth/auth.controller';
import { hmacSha512, signedQuery, vnpayDate } from '../src/payments/vnpay';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const PART = process.env.PART;
if (PART !== 'before' && PART !== 'after') throw new Error('Set PART to before or after.');
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);
const server = new URL(process.env.DATABASE_URL ?? 'postgresql://unset');
if (server.hostname !== '127.0.0.1' || server.port !== '5440') throw new Error('DATABASE_URL must be the scratch server 127.0.0.1:5440.');
const publicDb = new URL(server);
publicDb.pathname = '/food_rec_public';

const BACKEND = join(__dirname, '..');
const PORT = 3290;
const API = '/api/v1';
const SECRET = randomBytes(16).toString('hex');
const LOG = process.env.SERVER_LOG ?? join(tmpdir(), `ch174-${PART}.log`);
const LIMIT = AUTH_RATE_LIMITS.login.limit;
const TRIES = LIMIT + 5;

/** What public-host.ts reads from .env, with test values; payments are open but querydr goes nowhere. */
const base: NodeJS.ProcessEnv = {
  ...process.env, PUBLIC_NO_DOTENV: '1', JWT_SECRET: randomBytes(32).toString('hex'), EMAIL_DELIVERY: 'disabled', TRANSLATION: '0',
  VNPAY_TMN_CODE: 'TESTTMN1', VNPAY_HASH_SECRET: SECRET, VNPAY_RETURN_URL: 'https://app.example.com/account/payment-result',
  VNPAY_API_URL: 'http://127.0.0.1:9/none',
};

function startServer(): ChildProcess {
  const out = openSync(LOG, 'w');
  const [args, env] = PART === 'after'
    ? [[require.resolve('ts-node/dist/bin.js'), '--transpile-only', join(__dirname, 'public-host.ts'), 'start',
      '--url', 'https://app.example.com', '--no-ml', '--port', String(PORT)], base]
    : [[join(BACKEND, 'dist', 'main.js')],
      { ...base, NODE_ENV: 'production', PORT: String(PORT), DATABASE_URL: publicDb.toString(), APP_LOG_LEVEL: 'warn', TRUST_PROXY: '1' }];
  const child = spawn(process.execPath, args as string[], { cwd: BACKEND, env: env as NodeJS.ProcessEnv, stdio: ['ignore', out, out] });
  closeSync(out);
  return child;
}

/** HTTP status, or the network error code when nothing answers. */
async function answer(host: string): Promise<number | string> {
  try {
    return (await fetch(`http://${host}:${PORT}${API}/health`, { signal: AbortSignal.timeout(5000), headers: { Connection: 'close' } })).status;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as Error).name;
  }
}

/** Empty logins: the limit is counted before the body is checked, so 400 = let through and 429 = stopped. */
async function logins(host: string, forwardedFor: (i: number) => string) {
  const seen: Record<string, number> = {};
  for (let i = 0; i < TRIES; i += 1) {
    const res = await fetch(`http://${host}:${PORT}${API}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor(i) }, body: '{}',
    });
    seen[res.status] = (seen[res.status] ?? 0) + 1;
    await res.text();
  }
  return { tries: TRIES, letThrough: seen[400] ?? 0, stopped: seen[429] ?? 0, other: TRIES - (seen[400] ?? 0) - (seen[429] ?? 0) };
}

function listening(): string[] {
  const { stdout } = spawnSync('netstat', ['-ano'], { encoding: 'utf8' });
  return [...new Set(stdout.split(/\r?\n/).map((line) => line.trim().split(/\s+/))
    .filter((f) => f[0] === 'TCP' && f[3] === 'LISTENING' && f[1].endsWith(`:${PORT}`))
    .map((f) => f[1].slice(0, -`:${PORT}`.length)))].sort();
}

async function main() {
  const lan = Object.values(networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a!.address);
  if (lan.length === 0) throw new Error('This computer has no network address to test with.');
  if (typeof (await answer('127.0.0.1')) === 'number') throw new Error(`Port ${PORT} is in use.`);
  const prisma = createPrismaClient(publicDb.toString());
  const child = startServer();
  const result: Record<string, unknown> = { part: PART, measuredAt: new Date().toISOString(), loginLimitPerMinute: LIMIT };
  try {
    const until = Date.now() + 120_000;
    while ((await answer('127.0.0.1')) !== 200) {
      if (child.exitCode !== null || Date.now() > until) throw new Error(`The server did not start; see ${LOG}.`);
      await new Promise((r) => setTimeout(r, 1000));
    }

    // 1. Who can reach the port. The network addresses are this computer's own; they are counted, not written down.
    const fromNetwork = await Promise.all(lan.map(answer));
    result.listeningOn = listening();
    result.answers = { '127.0.0.1': await answer('127.0.0.1'), localhost: await answer('localhost') };
    result.networkAddresses = { tested: lan.length, answers: fromNetwork };

    // 2. The login limit. Straight to the port with another made-up address every time; then as the tunnel sends it: the
    //    visitor's own header first, the address Cloudflare saw last.
    const reachable = lan.find((_, i) => fromNetwork[i] === 200);
    result.madeUpAddressEachTime = reachable ? await logins(reachable, (i) => `198.51.100.${i + 1}`) : 'the port cannot be reached';
    const visitor = PART === 'before' ? '203.0.113.7' : '203.0.113.8';
    result.oneVisitorThroughTheTunnel = await logins('127.0.0.1', (i) => `198.51.100.${i + 101}, ${visitor}`);
    result.nextVisitorThroughTheTunnel = await logins('127.0.0.1', () => '203.0.113.77, 203.0.113.9').then((r) => r.letThrough);

    // 3. IPN: VNPay says "not finished", then "paid", then "not finished" once more.
    const email = `demo.user.ch174${Date.now().toString(36)}@example.com`;
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: `${randomBytes(18).toString('base64url')}-1`, role: 'user' });
    const user = await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } });
    const id = randomUUID();
    const now = new Date();
    const payment = {
      id, userId: user.id, txnRef: id.replace(/-/g, ''), planCode: 'premium_month', months: 1, listPriceVnd: 49000, amountVnd: 49000,
      gatewayCreateDate: vnpayDate(now), expiresAt: new Date(now.getTime() + 15 * 60_000),
    };
    await prisma.payment.create({ data: payment });
    const ipn = async (transactionStatus: string) => {
      const query = signedQuery({
        vnp_Amount: String(payment.amountVnd * 100), vnp_BankCode: 'NCB', vnp_OrderInfo: `Premium 1 month order ${payment.txnRef}`,
        vnp_PayDate: vnpayDate(now), vnp_ResponseCode: '00', vnp_TmnCode: 'TESTTMN1', vnp_TransactionNo: '14000001',
        vnp_TransactionStatus: transactionStatus, vnp_TxnRef: payment.txnRef,
      });
      const res = await fetch(`http://127.0.0.1:${PORT}${API}/payments/vnpay/ipn?${query}&vnp_SecureHash=${hmacSha512(SECRET, query)}`);
      const reply = (await res.json()) as { RspCode: string };
      const row = await prisma.payment.findUniqueOrThrow({ where: { id }, select: { status: true } });
      return {
        transactionStatus, answered: reply.RspCode, paymentIs: row.status,
        premiumPeriods: await prisma.subscription.count({ where: { userId: user.id } }),
      };
    };
    result.ipn = [await ipn('01'), await ipn('00'), await ipn('01')];
  } finally {
    // public-host.ts started the Backend itself, so the whole tree of our own process is ended.
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    await prisma.$disconnect();
  }

  if (PART === 'after') {
    const r = result as Record<string, any>;
    const checks = {
      'listens on 127.0.0.1 only': JSON.stringify(r.listeningOn) === '["127.0.0.1"]',
      'answers on 127.0.0.1 and localhost': r.answers['127.0.0.1'] === 200 && r.answers.localhost === 200,
      'no network address of this computer answers': r.networkAddresses.answers.every((a: unknown) => a === 'ECONNREFUSED'),
      'one visitor through the tunnel is stopped at the limit': r.oneVisitorThroughTheTunnel.letThrough === LIMIT && r.oneVisitorThroughTheTunnel.other === 0,
      'the next visitor has a limit of their own': r.nextVisitorThroughTheTunnel === LIMIT,
      'IPN 01: answered 99 and the payment still waits': r.ipn[0].answered === '99' && r.ipn[0].paymentIs === 'pending' && r.ipn[0].premiumPeriods === 0,
      'IPN 00 afterwards: answered 00, paid, one Premium period': r.ipn[1].answered === '00' && r.ipn[1].paymentIs === 'paid' && r.ipn[1].premiumPeriods === 1,
      'IPN 01 once paid: answered 02 and nothing changes': r.ipn[2].answered === '02' && r.ipn[2].paymentIs === 'paid' && r.ipn[2].premiumPeriods === 1,
    };
    result.checks = checks;
    result.passed = Object.values(checks).filter(Boolean).length;
    result.total = Object.keys(checks).length;
    if (result.passed !== result.total) process.exitCode = 1;
  }
  writeFileSync(FILE, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
