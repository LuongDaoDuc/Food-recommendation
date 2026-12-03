/**
 * Live run of chapter 39 (same-origin deployment).
 *
 * Starts dist/main.js with NODE_ENV=production, WEB_DIST_DIR=Frontend/dist,
 * no WEB_ORIGINS (no CORS at all), AUTH_COOKIE_SECURE left to its production
 * default (true), EMAIL_DELIVERY=disabled, on PROD_PORT (default 3102), then:
 *   1. HTTP checks: index/deep link/assets/API/docs headers, JSON 404s, CORS;
 *   2. the cookie session flow over HTTP (login -> refresh -> logout);
 *   3. real Chromium (Frontend/playwright.prod.config.ts) on the same server;
 *   4. two start-ups that must be refused (AUTH_COOKIE_SECURE=false, bad WEB_DIST_DIR).
 *
 * Needs: `npm run build` here and in Frontend/. DB = the real PostgreSQL from
 * .env (loaded into the child's environment; never printed). The ML service is
 * not needed. The demo accounts demo.user.<run> and demo.admin.<run> are
 * deleted at the end.
 * Writes Report/report_assets/deploy_prod_live_<CHAPTER_TAG>.json (OUTPUT_NAME
 * overrides), deploy_prod_browser_<tag>.json, playwright_prod_<tag>.json and,
 * since ch.41, code_split_browser_<tag>.json (e2e-prod/code-split.spec.ts).
 * CHAPTER_TAG defaults to ch39 so older runs keep their file names.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const PORT = Number(process.env.PROD_PORT ?? 3102);
const ORIGIN = `http://localhost:${PORT}`;
const ROOT = resolve(__dirname, '..', '..');
const DIST = join(ROOT, 'Frontend', 'dist');
const ASSETS = join(ROOT, 'Report', 'report_assets');
const TAG = process.env.CHAPTER_TAG ?? 'ch39';
const OUTPUT = process.env.OUTPUT_NAME ?? `deploy_prod_live_${TAG}.json`;
const RUN = Date.now().toString(36);
const EMAIL = `demo.user.${RUN}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const ADMIN_EMAIL = `demo.admin.${RUN}@example.com`;
const ADMIN_PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const LOG = join(__dirname, '..', `deploy-prod-demo-${RUN}.log`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Environment of a production child: .env values + overrides, minus dev-only keys. */
function prodEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['WEB_ORIGINS', 'AUTH_COOKIE_SECURE', 'APP_PUBLIC_URL', 'TRUST_PROXY']) delete env[k];
  return {
    ...env,
    NODE_ENV: 'production',
    PORT: String(PORT),
    EMAIL_DELIVERY: 'disabled',
    WEB_DIST_DIR: DIST,
    APP_LOG_LEVEL: 'warn',
    ...extra,
  };
}

function startBackend(): ChildProcess {
  const log = createWriteStream(LOG);
  const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], { env: prodEnv() });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

async function waitHealthy(): Promise<number> {
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${ORIGIN}/api/v1/health`);
      if (r.ok) return Date.now() - t0;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`Backend did not start; see ${LOG}`);
}

function pick(res: Response, ...names: string[]) {
  return Object.fromEntries(names.map((n) => [n, res.headers.get(n)]));
}

async function get(path: string, accept = 'text/html') {
  const res = await fetch(ORIGIN + path, { headers: { Accept: accept } });
  const body = await res.text();
  return { res, body };
}

function cookieFlags(raw: string | undefined) {
  if (!raw) return null;
  const parts = raw.split(';').map((s) => s.trim());
  return {
    httpOnly: parts.includes('HttpOnly'),
    secure: parts.includes('Secure'),
    sameSite: parts.find((p) => p.startsWith('SameSite='))?.slice(9) ?? null,
    path: parts.find((p) => p.startsWith('Path='))?.slice(5) ?? null,
    maxAgeSeconds: Number(parts.find((p) => p.startsWith('Max-Age='))?.slice(8) ?? NaN),
  };
}

async function api(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Auth-Transport': 'cookie' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${ORIGIN}/api/v1${path}`, {
    method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('frs_refresh='));
  return { status: res.status, json, setCookie, cookieValue: setCookie?.split(';')[0] };
}

/** A start-up that must fail: returns exit code and the matching error line. */
function refusedStartup(extra: Record<string, string>, pattern: RegExp) {
  const r = spawnSync(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], {
    env: prodEnv({ ...extra, PORT: String(PORT + 1) }), encoding: 'utf8', timeout: 60_000,
  });
  const line = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).find((l) => pattern.test(l)) ?? null;
  return { exitCode: r.status, errorLine: line?.trim().slice(0, 300) ?? null };
}

function bundleSizes() {
  const dir = join(DIST, 'assets');
  return readdirSync(dir).map((f) => ({ file: f, bytes: statSync(join(dir, f)).size }));
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('Run "npm run build" in Frontend/ first.');
  if (!existsSync(join(__dirname, '..', 'dist', 'main.js'))) throw new Error('Run "npm run build" in Backend/ first.');
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  let child: ChildProcess | null = null;
  try {
    child = startBackend();
    out.startupMs = await waitHealthy();

    // ---- 1. HTTP: one origin serves SPA + API ------------------------------
    const index = await get('/');
    const asset = readdirSync(join(DIST, 'assets')).find((f) => f.endsWith('.js'))!;
    const js = await get(`/assets/${asset}`, '*/*');
    const deep = await get('/meal-plans/some-id');
    const verify = await get('/verify-email?token=abc');
    const health = await get('/api/v1/health', 'application/json');
    const apiMissing = await get('/api/v1/no-such-route');
    const assetMissing = await get('/assets/missing.js');
    const postSpa = await fetch(`${ORIGIN}/meal-plans`, { method: 'POST', headers: { Accept: 'text/html' } });
    const docs = await fetch(`${ORIGIN}/docs`, { headers: { Accept: 'text/html' } });
    out.http = {
      index: { status: index.res.status, isIndexHtml: index.body === readFileSync(join(DIST, 'index.html'), 'utf8'),
        ...pick(index.res, 'content-security-policy', 'cache-control', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'cross-origin-opener-policy', 'strict-transport-security') },
      asset: { path: `/assets/${asset}`, status: js.res.status, ...pick(js.res, 'content-type', 'cache-control') },
      deepLink: { status: deep.res.status, isIndexHtml: deep.body === index.body },
      verifyLink: { status: verify.res.status, isIndexHtml: verify.body === index.body },
      health: { status: health.res.status, ...pick(health.res, 'content-type', 'content-security-policy', 'x-content-type-options') },
      apiMissingWithHtmlAccept: { status: apiMissing.res.status, contentType: apiMissing.res.headers.get('content-type'),
        code: JSON.parse(apiMissing.body)?.error?.code ?? null },
      assetMissing: { status: assetMissing.res.status, isIndexHtml: assetMissing.body === index.body },
      postToSpaPath: { status: postSpa.status },
      docs: { status: docs.status, csp: docs.headers.get('content-security-policy') },
    };

    const preflight = async (origin: string) => {
      const res = await fetch(`${ORIGIN}/api/v1/auth/refresh`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-auth-transport' },
      });
      return { origin, status: res.status, allowOrigin: res.headers.get('access-control-allow-origin'), allowCredentials: res.headers.get('access-control-allow-credentials') };
    };
    out.corsPreflight = [await preflight('http://localhost:5173'), await preflight('https://evil.example')];

    // ---- 2. Cookie session flow over HTTP ------------------------------------
    await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), { email: EMAIL, password: PASSWORD, role: 'user' });
    const login = await api('POST', '/auth/login', { body: { email: EMAIL, password: PASSWORD } });
    const refresh = await api('POST', '/auth/refresh', { cookie: login.cookieValue });
    const me = await api('GET', '/auth/me', { bearer: refresh.json?.accessToken });
    const logout = await api('POST', '/auth/logout', { cookie: refresh.cookieValue });
    const afterLogout = await api('POST', '/auth/refresh', { cookie: refresh.cookieValue });
    out.cookieFlow = {
      login: { status: login.status, bodyHasRefreshToken: 'refreshToken' in (login.json ?? {}), cookie: cookieFlags(login.setCookie) },
      refresh: { status: refresh.status, rotated: Boolean(refresh.cookieValue) && refresh.cookieValue !== login.cookieValue, cookie: cookieFlags(refresh.setCookie) },
      me: { status: me.status },
      logout: { status: logout.status, cookieCleared: cookieFlags(logout.setCookie)?.maxAgeSeconds === 0 },
      refreshAfterLogout: { status: afterLogout.status, code: afterLogout.json?.error?.code ?? null },
    };

    // ---- 3. Real Chromium on the production server -----------------------------
    const factsFile = join(ASSETS, `deploy_prod_browser_${TAG}.json`);
    const splitFile = join(ASSETS, `code_split_browser_${TAG}.json`);
    const pwJson = join(ASSETS, `playwright_prod_${TAG}.json`);
    await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, role: 'admin' });
    const pw = spawnSync('npx playwright test -c playwright.prod.config.ts', {
      cwd: join(ROOT, 'Frontend'), shell: true, encoding: 'utf8', timeout: 300_000,
      env: {
        ...process.env, PROD_BASE: ORIGIN, PROD_EMAIL: EMAIL, PROD_PASSWORD: PASSWORD,
        PROD_ADMIN_EMAIL: ADMIN_EMAIL, PROD_ADMIN_PASSWORD: ADMIN_PASSWORD,
        PROD_FACTS: factsFile, SPLIT_FACTS: splitFile, PW_JSON: pwJson,
      },
    });
    const pwReport = existsSync(pwJson) ? JSON.parse(readFileSync(pwJson, 'utf8')) : null;
    out.browser = {
      exitCode: pw.status,
      expected: pwReport?.stats?.expected ?? null,
      unexpected: pwReport?.stats?.unexpected ?? null,
      durationMs: pwReport?.stats?.duration ? Math.round(pwReport.stats.duration) : null,
      browser: 'Chromium (Playwright, Desktop Chrome)',
      facts: existsSync(factsFile) ? JSON.parse(readFileSync(factsFile, 'utf8')) : null,
      codeSplit: existsSync(splitFile) ? JSON.parse(readFileSync(splitFile, 'utf8')) : null,
    };
    console.log(pw.stdout.split(/\r?\n/).filter((l) => /passed|failed|✓|✘/.test(l)).join('\n'));

    // ---- 4. Start-ups that must be refused ------------------------------------
    child.kill();
    child = null;
    out.refusedStartups = {
      cookieSecureFalse: refusedStartup({ AUTH_COOKIE_SECURE: 'false' }, /AUTH_COOKIE_SECURE/),
      missingWebDist: refusedStartup({ WEB_DIST_DIR: join(ROOT, 'Frontend', 'no-such-dist') }, /WEB_DIST_DIR/),
    };
    out.bundle = bundleSizes();
  } finally {
    child?.kill();
    // Only the two demo.* accounts created above (CLAUDE.md: never touch real accounts).
    const users = await prisma.user.findMany({ where: { emailNormalized: { in: [EMAIL, ADMIN_EMAIL] } }, select: { id: true } });
    const ids = users.map((u) => u.id);
    await prisma.$transaction([
      prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
      prisma.user.deleteMany({ where: { id: { in: ids } } }),
    ]);
    out.cleanup = { demoUsersDeleted: ids.length };
    await prisma.$disconnect();
  }

  const file = join(ASSETS, OUTPUT);
  writeFileSync(file, JSON.stringify({
    generatedUtc: new Date().toISOString(),
    origin: ORIGIN,
    setup: 'dist/main.js, NODE_ENV=production, WEB_DIST_DIR=Frontend/dist, no WEB_ORIGINS, AUTH_COOKIE_SECURE default, EMAIL_DELIVERY=disabled; real PostgreSQL; ML service not used; plain HTTP on localhost (no TLS proxy)',
    ...out,
  }, null, 2), 'utf8');
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
