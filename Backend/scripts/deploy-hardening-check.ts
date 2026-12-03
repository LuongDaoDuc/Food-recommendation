/**
 * Live measurement for chapter 45 (deployment hardening: compression, Swagger
 * in production, favicon).
 *
 * Starts dist/main.js with NODE_ENV=production, WEB_DIST_DIR=Frontend/dist,
 * EMAIL_DELIVERY=disabled on CHECK_PORT (default 3104) and measures with raw
 * node:http (fetch would decompress transparently, hiding the wire size):
 *   - every file in Frontend/dist (index.html + assets) and a few API routes,
 *     once per Accept-Encoding (identity / gzip / br): status, Content-Encoding,
 *     Vary, Cache-Control, bytes on the wire, time to last byte;
 *   - /docs, /docs-json, /favicon.svg status;
 *   - a logged-in /auth/me and the login response (must NOT be compressed);
 *   - optional second start with SWAGGER_ENABLED=true (production opt-in).
 * Decompressed bodies are compared with the identity body (must be equal).
 *
 * CHECK_TAG names the output: Report/report_assets/deploy_hardening_<tag>.json.
 * Run once before the code change (CHECK_TAG=before_ch45) and once after
 * (CHECK_TAG=after_ch45). Needs `npm run build` here and in Frontend/.
 * One demo.user.<run> account is created for the auth probes and deleted.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { provisionAccount } from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const PORT = Number(process.env.CHECK_PORT ?? 3104);
const ROOT = resolve(__dirname, '..', '..');
const DIST = join(ROOT, 'Frontend', 'dist');
const ASSETS = join(ROOT, 'Report', 'report_assets');
const TAG = process.env.CHECK_TAG ?? 'after_ch45';
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const REPEAT = Number(process.env.CHECK_REPEAT ?? 5);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function prodEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['WEB_ORIGINS', 'AUTH_COOKIE_SECURE', 'APP_PUBLIC_URL', 'TRUST_PROXY', 'SWAGGER_ENABLED', 'HTTP_COMPRESSION']) delete env[k];
  return {
    ...env, NODE_ENV: 'production', PORT: String(PORT), EMAIL_DELIVERY: 'disabled',
    WEB_DIST_DIR: DIST, APP_LOG_LEVEL: 'warn', ...extra,
  };
}

function start(extra: Record<string, string> = {}): ChildProcess {
  const log = createWriteStream(join(__dirname, '..', `deploy-hardening-${RUN}.log`), { flags: 'a' });
  const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], { env: prodEnv(extra) });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

async function waitHealthy(): Promise<number> {
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    try {
      const r = await raw('GET', '/api/v1/health', { Accept: 'application/json' });
      if (r.status === 200) return Date.now() - t0;
    } catch { /* not up */ }
    await sleep(500);
  }
  throw new Error('Backend did not start');
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((r) => { child.once('exit', () => r()); child.kill(); });
}

type Raw = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; ms: number };

function raw(method: string, path: string, headers: Record<string, string>, body?: string): Promise<Raw> {
  return new Promise((resolvePromise, reject) => {
    const t0 = process.hrtime.bigint();
    const req = request({ host: '127.0.0.1', port: PORT, method, path, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolvePromise({
        status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks),
        ms: Number(process.hrtime.bigint() - t0) / 1e6,
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function decode(r: Raw): Buffer {
  const enc = r.headers['content-encoding'];
  if (enc === 'br') return brotliDecompressSync(r.body);
  if (enc === 'gzip') return gunzipSync(r.body);
  return r.body;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)] * 100) / 100; };

async function probe(path: string, accept: string, extraHeaders: Record<string, string> = {}) {
  const rows: Record<string, unknown> = {};
  let identityBody: Buffer | null = null;
  for (const enc of ['identity', 'gzip', 'br']) {
    const times: number[] = [];
    let last: Raw | null = null;
    for (let i = 0; i < REPEAT; i++) {
      last = await raw('GET', path, { Accept: accept, 'Accept-Encoding': enc, ...extraHeaders });
      times.push(last.ms);
    }
    const r = last!;
    const decoded = decode(r);
    if (enc === 'identity') identityBody = decoded;
    rows[enc] = {
      status: r.status,
      contentEncoding: r.headers['content-encoding'] ?? null,
      vary: r.headers.vary ?? null,
      cacheControl: r.headers['cache-control'] ?? null,
      wireBytes: r.body.length,
      decodedBytes: decoded.length,
      sameAsIdentity: identityBody ? decoded.equals(identityBody) : null,
      medianMs: median(times),
    };
  }
  return { path, ...rows };
}

async function login(): Promise<{ loginRow: unknown; token: string }> {
  const body = JSON.stringify({ email: EMAIL, password: PASSWORD });
  const r = await raw('POST', '/api/v1/auth/login', { Accept: 'application/json', 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip, br' }, body);
  const json = JSON.parse(decode(r).toString('utf8'));
  return {
    loginRow: { status: r.status, contentEncoding: r.headers['content-encoding'] ?? null, wireBytes: r.body.length },
    token: json.accessToken,
  };
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('Run "npm run build" in Frontend/ first.');
  if (!existsSync(join(__dirname, '..', 'dist', 'main.js'))) throw new Error('Run "npm run build" in Backend/ first.');
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  let child: ChildProcess | null = null;
  try {
    await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), { email: EMAIL, password: PASSWORD, role: 'user' });

    child = start();
    out.startupMs = await waitHealthy();

    const files = ['/', ...readdirSync(join(DIST, 'assets')).map((f) => `/assets/${f}`)];
    const staticRows = [];
    for (const f of files) staticRows.push(await probe(f, f === '/' ? 'text/html' : '*/*'));
    out.static = staticRows;

    out.api = [
      await probe('/api/v1/health', 'application/json'),
      await probe('/api/v1/no-such-route', 'application/json'),
    ];

    const { loginRow, token } = await login();
    out.auth = {
      login: loginRow,
      me: await probe('/api/v1/auth/me', 'application/json', { Authorization: `Bearer ${token}` }),
      profile: await probe('/api/v1/me/profile', 'application/json', { Authorization: `Bearer ${token}` }),
    };

    const docs = await raw('GET', '/docs', { Accept: 'text/html' });
    const docsJson = await raw('GET', '/docs-json', { Accept: 'application/json', 'Accept-Encoding': 'br' });
    const fav = await raw('GET', '/favicon.svg', { Accept: 'image/svg+xml,*/*' });
    const index = readFileSync(join(DIST, 'index.html'), 'utf8');
    out.swaggerDefault = { docsStatus: docs.status, docsJsonStatus: docsJson.status, docsJsonWireBytes: docsJson.body.length, docsJsonEncoding: docsJson.headers['content-encoding'] ?? null };
    out.favicon = {
      status: fav.status, contentType: fav.headers['content-type'] ?? null, bytes: fav.body.length,
      cacheControl: fav.headers['cache-control'] ?? null,
      linkedFromIndex: /<link[^>]+rel="icon"[^>]+href="\/favicon\.svg"/.test(index),
    };
    await stop(child);
    child = null;

    // Opt-in: SWAGGER_ENABLED=true in production keeps /docs reachable.
    child = start({ SWAGGER_ENABLED: 'true' });
    await waitHealthy();
    const docsOn = await raw('GET', '/docs', { Accept: 'text/html' });
    const docsJsonOn = await raw('GET', '/docs-json', { Accept: 'application/json', 'Accept-Encoding': 'identity' });
    const docsJsonOnBr = await raw('GET', '/docs-json', { Accept: 'application/json', 'Accept-Encoding': 'br' });
    out.swaggerOptIn = {
      env: 'SWAGGER_ENABLED=true', docsStatus: docsOn.status, docsJsonStatus: docsJsonOn.status,
      docsJsonIdentityBytes: docsJsonOn.body.length, docsJsonBrBytes: docsJsonOnBr.body.length,
      docsJsonBrEncoding: docsJsonOnBr.headers['content-encoding'] ?? null,
    };
    await stop(child);
    child = null;

    // HTTP_COMPRESSION=false (e.g. a reverse proxy compresses instead).
    child = start({ HTTP_COMPRESSION: 'false' });
    await waitHealthy();
    const entry = files.find((f) => /\/assets\/index-.*\.js$/.test(f))!;
    const off = await raw('GET', entry, { Accept: '*/*', 'Accept-Encoding': 'gzip, br' });
    out.compressionOff = { env: 'HTTP_COMPRESSION=false', path: entry, contentEncoding: off.headers['content-encoding'] ?? null, wireBytes: off.body.length };
  } finally {
    if (child) await stop(child);
    const users = await prisma.user.findMany({ where: { emailNormalized: EMAIL }, select: { id: true } });
    const ids = users.map((u) => u.id);
    await prisma.$transaction([
      prisma.session.deleteMany({ where: { userId: { in: ids } } }),
      prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
      prisma.user.deleteMany({ where: { id: { in: ids } } }),
    ]);
    out.cleanup = { demoUsersDeleted: ids.length };
    await prisma.$disconnect();
  }

  const file = join(ASSETS, `deploy_hardening_${TAG}.json`);
  writeFileSync(file, JSON.stringify({
    generatedUtc: new Date().toISOString(),
    tag: TAG,
    setup: `dist/main.js, NODE_ENV=production, WEB_DIST_DIR=Frontend/dist, EMAIL_DELIVERY=disabled, plain HTTP on 127.0.0.1:${PORT}, raw node:http (no transparent decompression), ${REPEAT} requests per row (median time, loopback, same machine)`,
    ...out,
  }, null, 2), 'utf8');
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
