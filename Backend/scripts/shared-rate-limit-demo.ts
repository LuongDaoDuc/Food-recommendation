/**
 * Live measurement for chapter 47 (rate limit shared through PostgreSQL).
 *
 * For each store in STORE_MODES (default "memory,postgres") it starts TWO
 * Backend processes (dist/main.js, NODE_ENV=development, EMAIL_DELIVERY=disabled)
 * on ports 3105 and 3106 against the same database, with RATE_LIMIT_STORE set
 * to that store, and then:
 *   1. sequential: 30 POST /auth/login alternating A, B, A, B ...;
 *   2. parallel: after the window is reset, 40 logins at once (20 per instance);
 *   3. the latency of 429 answers (the guard alone: no password hashing runs).
 * The login rule is 10 per minute per IP (AUTH_RATE_LIMITS.login).
 *
 * Logins use an address that has no account (demo.user.<run>.none@example.com),
 * so no account is locked and nothing has to be deleted afterwards. Buckets
 * of auth.login for the loopback addresses are deleted before each phase so
 * a run does not inherit a previous window.
 *
 * Output: Report/report_assets/shared_rate_limit_<CHECK_TAG>.json
 * (CHECK_TAG default "after_ch47"). Needs `npm run build` first.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { config } from 'dotenv';
import { ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve } from 'node:path';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const PORTS = [3105, 3106];
const ROOT = resolve(__dirname, '..', '..');
const ASSETS = join(ROOT, 'Report', 'report_assets');
const TAG = process.env.CHECK_TAG ?? 'after_ch47';
const MODES = (process.env.STORE_MODES ?? 'memory,postgres').split(',').map((m) => m.trim()).filter(Boolean);
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}.none@example.com`;
const LOGIN_LIMIT = 10;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const prisma = createPrismaClient();
const LOOPBACK_KEYS = ['127.0.0.1', '::ffff:127.0.0.1', '::1'];

function start(port: number, store: string): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['WEB_DIST_DIR', 'TRUST_PROXY', 'SWAGGER_ENABLED']) delete env[k];
  const log = createWriteStream(join(__dirname, '..', `shared-rate-limit-${RUN}.log`), { flags: 'a' });
  const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], {
    env: { ...env, NODE_ENV: 'development', PORT: String(port), EMAIL_DELIVERY: 'disabled', APP_LOG_LEVEL: 'warn', RATE_LIMIT_STORE: store },
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((r) => { child.once('exit', () => r()); child.kill(); });
}

type Answer = { port: number; status: number; retryAfter: number | null; code: string | null; ms: number };

function login(port: number): Promise<Answer> {
  const body = JSON.stringify({ email: EMAIL, password: 'not-the-password-123' });
  return new Promise((resolvePromise, reject) => {
    const t0 = process.hrtime.bigint();
    const req = request({
      host: '127.0.0.1', port, method: 'POST', path: '/api/v1/auth/login',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        let code: string | null = null;
        // Error body is { statusCode, error: { code, message, details }, timestamp }.
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error?: { code?: string } };
          code = parsed.error?.code ?? null;
        } catch { code = null; }
        const ra = res.headers['retry-after'];
        resolvePromise({
          port, status: res.statusCode ?? 0, code,
          retryAfter: typeof ra === 'string' ? Number(ra) : null,
          ms: Number(process.hrtime.bigint() - t0) / 1e6,
        });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function waitHealthy(port: number): Promise<number> {
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    const ok = await new Promise<boolean>((r) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/v1/health', headers: { Accept: 'application/json' } }, (res) => { res.resume(); r(res.statusCode === 200); });
      req.on('error', () => r(false));
      req.end();
    });
    if (ok) return Date.now() - t0;
    await sleep(500);
  }
  throw new Error(`Backend :${port} did not start`);
}

const hash = (k: string) => createHash('sha256').update(k, 'utf8').digest();

async function resetLoginBuckets(): Promise<string> {
  try {
    const n = await prisma.$executeRaw`DELETE FROM "auth"."rate_limit_buckets" WHERE "name" = 'auth.login' AND "key_hash" = ANY(${LOOPBACK_KEYS.map(hash)}::bytea[])`;
    return `deleted ${n}`;
  } catch (e) {
    return `table unavailable (${e instanceof Error ? e.message.split('\n').pop()?.slice(0, 120) : 'error'})`;
  }
}

async function tableSnapshot(): Promise<unknown> {
  try {
    const rows = await prisma.$queryRaw<{ name: string; key_bytes: number; count: number; window_left_s: number; key_matches_loopback: string | null }[]>`
      SELECT "name", octet_length("key_hash")::int AS key_bytes, "count",
             ROUND(EXTRACT(EPOCH FROM ("window_ends_at" - clock_timestamp())))::int AS window_left_s,
             CASE "key_hash" WHEN ${hash('127.0.0.1')} THEN 'sha256(127.0.0.1)'
                             WHEN ${hash('::ffff:127.0.0.1')} THEN 'sha256(::ffff:127.0.0.1)'
                             WHEN ${hash('::1')} THEN 'sha256(::1)' END AS key_matches_loopback
      FROM "auth"."rate_limit_buckets" WHERE "name" = 'auth.login'`;
    return rows;
  } catch (e) {
    return { error: e instanceof Error ? e.message.split('\n').pop()?.slice(0, 160) : 'error' };
  }
}

function summarise(answers: Answer[]) {
  const byPort = Object.fromEntries(PORTS.map((p) => [p, {
    allowed: answers.filter((a) => a.port === p && a.status !== 429).length,
    limited: answers.filter((a) => a.port === p && a.status === 429).length,
  }]));
  const statuses: Record<string, number> = {};
  for (const a of answers) statuses[a.status] = (statuses[a.status] ?? 0) + 1;
  return {
    total: answers.length,
    allowed: answers.filter((a) => a.status !== 429).length,
    limited: answers.filter((a) => a.status === 429).length,
    statuses,
    byPort,
    limitedCodes: [...new Set(answers.filter((a) => a.status === 429).map((a) => a.code))],
    retryAfterRange: (() => {
      const v = answers.map((a) => a.retryAfter).filter((x): x is number => x !== null);
      return v.length ? [Math.min(...v), Math.max(...v)] : null;
    })(),
  };
}

function stats(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: +q(0.5).toFixed(2), p90: +q(0.9).toFixed(2), max: +s[s.length - 1].toFixed(2) };
}

async function runMode(store: string) {
  const children = PORTS.map((p) => start(p, store));
  try {
    const startupMs = await Promise.all(PORTS.map(waitHealthy));
    const resetSequential = await resetLoginBuckets();
    const sequential: Answer[] = [];
    for (let i = 0; i < 30; i++) sequential.push(await login(PORTS[i % 2]));
    const afterSequential = await tableSnapshot();

    // Parallel phase needs a fresh window: new processes reset memory buckets.
    await Promise.all(children.map(stop));
    const children2 = PORTS.map((p) => start(p, store));
    children.splice(0, children.length, ...children2);
    await Promise.all(PORTS.map(waitHealthy));
    const resetParallel = await resetLoginBuckets();
    const parallel = await Promise.all(Array.from({ length: 40 }, (_, i) => login(PORTS[i % 2])));
    const afterParallel = await tableSnapshot();

    // Latency of 429 answers: only the guard runs (no Argon2 verification).
    const extra: Answer[] = [];
    for (let i = 0; i < 100; i++) extra.push(await login(PORTS[i % 2]));
    const limitedMs = extra.filter((a) => a.status === 429).map((a) => a.ms);

    return {
      store,
      startupMs,
      sequential: { reset: resetSequential, ...summarise(sequential), order: sequential.map((a) => `${a.port === PORTS[0] ? 'A' : 'B'}:${a.status}`), table: afterSequential },
      parallel: { reset: resetParallel, ...summarise(parallel), table: afterParallel },
      limitedLatencyMs: limitedMs.length ? stats(limitedMs) : null,
      limitedLatencySample: limitedMs.length,
    };
  } finally {
    await Promise.all(children.map(stop));
  }
}

async function main() {
  const startedAt = new Date().toISOString();
  const results = [];
  for (const mode of MODES) {
    console.log(`--- RATE_LIMIT_STORE=${mode}`);
    const r = await runMode(mode);
    console.log(JSON.stringify({ store: r.store, seq: [r.sequential.allowed, r.sequential.limited], par: [r.parallel.allowed, r.parallel.limited], lat: r.limitedLatencyMs }));
    results.push(r);
  }
  await resetLoginBuckets();
  const out = {
    chapter: 47,
    tag: TAG,
    startedAt,
    finishedAt: new Date().toISOString(),
    setup: {
      instances: PORTS.map((p) => `127.0.0.1:${p}`),
      nodeEnv: 'development',
      rule: { name: 'auth.login', limit: LOGIN_LIMIT, windowSeconds: 60 },
      loginEmail: 'demo.user.<run>.none@example.com (no such account)',
      network: 'loopback, same machine as PostgreSQL',
    },
    results,
  };
  const file = join(ASSETS, `shared_rate_limit_${TAG}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`wrote ${file}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
