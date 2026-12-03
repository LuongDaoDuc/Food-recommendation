/**
 * Live run of chapter 36 (B5): the web client's HTTP flow on the real
 * PostgreSQL database and the real ML service, sent THROUGH the Vite dev
 * server (WEB_BASE, default http://127.0.0.1:5173) exactly as the browser
 * does: same origin, /api proxied to the Backend, refresh token only in the
 * HttpOnly cookie (a small cookie jar honours Path), "X-Auth-Transport: cookie".
 *
 * Needs: ML service on 8001, Backend on 3100 (NODE_ENV=development,
 * EMAIL_DELIVERY=dev-log, stdout in SERVER_LOG), Vite with
 * VITE_API_PROXY=http://127.0.0.1:3100.
 *
 * This is an HTTP-level run of the client's calls, not a headless-browser UI
 * test. Demo rows (demo.user.<run>, demo.admin.<run>, the guest session) are
 * deleted at the end; passwords are random and never written out.
 * Writes Report/report_assets/web_flow_live_ch36.json.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const WEB = process.env.WEB_BASE ?? 'http://127.0.0.1:5173';
const BACKEND = process.env.BACKEND_BASE ?? 'http://127.0.0.1:3100';
const SERVER_LOG = process.env.SERVER_LOG as string;
const RUN = Date.now().toString(36);
const USER_EMAIL = `demo.user.${RUN}@example.com`;
const ADMIN_EMAIL = `demo.admin.${RUN}@example.com`;
const USER_PW = `${randomBytes(18).toString('base64url')}-1`;
const ADMIN_PW = `${randomBytes(18).toString('base64url')}-1`;
const steps: Array<Record<string, unknown>> = [];
const guestIds: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minimal browser cookie jar for one origin: name -> {value, path}. */
class CookieJar {
  private cookies = new Map<string, { value: string; path: string }>();
  readonly seen: string[] = [];
  store(res: Response) {
    for (const raw of res.headers.getSetCookie()) {
      this.seen.push(raw);
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const [name, ...v] = pair.split('=');
      const value = v.join('=');
      const path = attrs.find((a) => a.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
      const maxAge = attrs.find((a) => a.toLowerCase().startsWith('max-age='));
      if (value === '' || maxAge === 'Max-Age=0') this.cookies.delete(name);
      else this.cookies.set(name, { value, path });
    }
  }
  header(path: string): string | undefined {
    const list = [...this.cookies].filter(([, c]) => path.startsWith(c.path)).map(([n, c]) => `${n}=${c.value}`);
    return list.length ? list.join('; ') : undefined;
  }
  get(name: string) {
    return this.cookies.get(name)?.value;
  }
  set(name: string, value: string, path: string) {
    this.cookies.set(name, { value, path });
  }
}

interface CallOptions {
  body?: unknown;
  bearer?: string;
  guest?: string;
  jar?: CookieJar;
  /** default true: what the web client sends on every call */
  cookieTransport?: boolean;
  base?: string;
  quiet?: boolean;
}

async function call(step: string, method: string, path: string, opts: CallOptions = {}) {
  const url = (opts.base ?? WEB) + '/api/v1' + path;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.cookieTransport !== false) headers['X-Auth-Transport'] = 'cookie';
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.guest) headers['X-Guest-Token'] = opts.guest;
  const cookie = opts.jar?.header('/api/v1' + path);
  if (cookie) headers.Cookie = cookie;
  const t0 = performance.now();
  const res = await fetch(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  opts.jar?.store(res);
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const record = {
    step, request: `${method} /api/v1${path}`, status: res.status, ms,
    code: json?.error?.code ?? null, sentCookie: Boolean(cookie),
  };
  if (!opts.quiet) steps.push(record);
  console.log(step, res.status, `${ms} ms`, json?.error?.code ?? '');
  return { status: res.status, json, res };
}

function verificationTokenFromLog(email: string): string | undefined {
  return readFileSync(SERVER_LOG, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.includes('[DEV ONLY') && l.includes('Verification for') && l.includes(email))
    .map((l) => /"token":"([A-Za-z0-9_-]{43})"/.exec(l)?.[1])
    .filter((t): t is string => typeof t === 'string')
    .pop();
}

function cookieFlags(raw: string | undefined) {
  if (!raw) return null;
  const parts = raw.split(';').map((s) => s.trim());
  return {
    name: parts[0].split('=')[0],
    httpOnly: parts.includes('HttpOnly'),
    sameSite: parts.find((p) => p.startsWith('SameSite='))?.slice(9) ?? null,
    path: parts.find((p) => p.startsWith('Path='))?.slice(5) ?? null,
    maxAgeSeconds: Number(parts.find((p) => p.startsWith('Max-Age='))?.slice(8) ?? NaN),
    secure: parts.includes('Secure'),
  };
}

function planStats(plan: any) {
  const days = plan?.dayPlans ?? [];
  return {
    days: days.length,
    mealsPerDay: plan?.mealsPerDay,
    targetDailyCalories: plan?.targetDailyCalories,
    strategy: plan?.strategy,
    hasNutritionTargets: plan?.nutritionTargets !== null && plan?.nutritionTargets !== undefined,
    daysWithinCalorieTolerance: days.filter((d: any) => d.withinTolerance).length,
    daysWithinAllTargets: days.filter((d: any) => d.nutrition?.withinTargets === true).length,
    deviationPct: days.map((d: any) => d.deviationPct),
  };
}

async function cleanup(prisma: PrismaClient) {
  const g = await prisma.guestSession.deleteMany({ where: { id: { in: guestIds } } });
  const users = await prisma.user.findMany({
    where: { emailNormalized: { in: [USER_EMAIL, ADMIN_EMAIL] } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  await prisma.$transaction([
    prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
    prisma.mealPlan.deleteMany({ where: { userId: { in: ids } } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  return { guestSessions: g.count, users: ids.length };
}

async function main() {
  if (!SERVER_LOG) throw new Error('Set SERVER_LOG to the Backend stdout file.');
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {};
  try {
    // ---- 0. The SPA is served by Vite, the API through its proxy -------------
    const index = await fetch(WEB + '/');
    const deep = await fetch(WEB + '/meal-plans/some-id');
    out.spa = {
      indexStatus: index.status,
      indexIsHtml: (index.headers.get('content-type') ?? '').includes('text/html'),
      deepLinkStatus: deep.status,
      deepLinkIsHtml: (deep.headers.get('content-type') ?? '').includes('text/html'),
    };
    await call('health through the Vite proxy', 'GET', '/health');

    // ---- 1. Guest trial with the real ML service ---------------------------
    const guest = await call('guest: start trial', 'POST', '/guest/sessions');
    const guestToken = guest.json.guestToken as string;
    guestIds.push(guestToken.split('.')[0]);
    await call('guest: GET /guest/session', 'GET', '/guest/session', { guest: guestToken });
    const prefs = { cuisines: ['italian'], excludedIngredients: ['peanut'], maxCookMinutes: 60 };
    const recs = await call('guest: recommendations (preferences)', 'POST', '/recommendations/guest',
      { guest: guestToken, body: { ...prefs, limit: 10 } });
    out.guestRecommendations = { strategy: recs.json?.strategy ?? null, items: recs.json?.items?.length ?? 0 };
    const health = { gender: 'female', age: 28, heightCm: 160, weightKg: 55, activityLevel: 'moderate', goal: 'maintain' };
    const gPlan = await call('guest: create 3-day plan', 'POST', '/meal-plans',
      { guest: guestToken, body: { health, preferences: prefs, days: 3, mealsPerDay: 3, timeZone: 'Asia/Ho_Chi_Minh' } });
    out.guestPlan = planStats(gPlan.json);
    const firstItem = gPlan.json?.dayPlans?.[0]?.items?.[0];
    if (firstItem) {
      const swapped = await call('guest: replace one item', 'POST', `/meal-plans/${gPlan.json.id}/items/${firstItem.id}/replace`,
        { guest: guestToken });
      out.guestReplace = {
        status: swapped.status,
        changedRecipe: swapped.json?.dayPlans?.[0]?.items?.[0]?.recipeId !== firstItem.recipeId,
      };
    }
    await call('guest: /me/profile is account-only', 'GET', '/me/profile', { guest: guestToken });

    // ---- 2. Register + verify (dev-log) ------------------------------------
    await call('register', 'POST', '/auth/register', { body: { email: USER_EMAIL, password: USER_PW } });
    await sleep(500);
    const verifyToken = verificationTokenFromLog(USER_EMAIL);
    out.verificationTokenFoundInLog = Boolean(verifyToken);
    await call('verify-email', 'POST', '/auth/verify-email', { body: { token: verifyToken, password: USER_PW } });

    // ---- 3. Login with the guest token, cookie transport -------------------
    const jar = new CookieJar();
    const login = await call('login (X-Guest-Token, X-Auth-Transport: cookie)', 'POST', '/auth/login',
      { jar, guest: guestToken, body: { email: USER_EMAIL, password: USER_PW } });
    const userId = (await prisma.user.findUnique({ where: { emailNormalized: USER_EMAIL }, select: { id: true } }))!.id;
    out.loginCookieMode = {
      bodyHasRefreshToken: Object.prototype.hasOwnProperty.call(login.json ?? {}, 'refreshToken'),
      bodyHasAccessToken: typeof login.json?.accessToken === 'string',
      cookie: cookieFlags(jar.seen.find((c) => c.startsWith('frs_refresh='))),
      guestClaim: login.json?.guestClaim ?? null,
    };
    let bearer = login.json.accessToken as string;
    await call('GET /auth/me', 'GET', '/auth/me', { bearer });
    const userPlans = await call('user: GET /meal-plans (claimed plan)', 'GET', '/meal-plans', { bearer });
    const profile = await call('user: GET /me/profile (copied preferences)', 'GET', '/me/profile', { bearer });
    out.afterClaim = {
      plans: userPlans.json?.items?.length ?? null,
      profileCuisines: profile.json?.cuisines ?? null,
      profileExcluded: profile.json?.excludedIngredients ?? null,
      guestSessionRowLeft: await prisma.guestSession.count({ where: { id: guestIds[0] } }),
    };

    // ---- 4. Account features with ML -------------------------------------
    await call('user: PUT /me/health-profile', 'PUT', '/me/health-profile', { bearer, body: health });
    const uPlan = await call('user: create 3-day plan from health profile', 'POST', '/meal-plans',
      { bearer, body: { days: 3, mealsPerDay: 3, timeZone: 'Asia/Ho_Chi_Minh' } });
    out.userPlan = planStats(uPlan.json);
    const before = await call('user: GET /recommendations (no ratings yet)', 'GET', '/recommendations?limit=10', { bearer });
    const rated = uPlan.json?.dayPlans?.flatMap((d: any) => d.items.map((i: any) => i.recipeId)).slice(0, 3) ?? [];
    for (const id of rated) await call(`user: rate recipe ${id} = 5`, 'PUT', `/recipes/${id}/rating`, { bearer, body: { rating: 5 } });
    const after = await call('user: GET /recommendations (after 3 ratings)', 'GET', '/recommendations?limit=10', { bearer });
    const ratings = await call('user: GET /me/ratings', 'GET', '/me/ratings', { bearer });
    out.recommendations = {
      strategyBeforeRatings: before.json?.strategy ?? null,
      strategyAfterRatings: after.json?.strategy ?? null,
      itemsAfter: after.json?.items?.length ?? 0,
      ratingsWithName: (ratings.json?.items ?? []).filter((r: any) => typeof r.recipeName === 'string').length,
    };
    await call('user: GET /admin/stats (not admin)', 'GET', '/admin/stats', { bearer });

    // ---- 5. Refresh through the cookie --------------------------------------
    const c0 = jar.get('frs_refresh')!;
    await call('refresh with cookie but without X-Auth-Transport', 'POST', '/auth/refresh', { jar, cookieTransport: false });
    jar.set('frs_refresh', c0, '/api/v1/auth'); // that 401 cleared the cookie; the session itself is untouched
    const r1 = await call('refresh with cookie (web client)', 'POST', '/auth/refresh', { jar });
    const c1 = jar.get('frs_refresh');
    out.refreshCookieMode = {
      bodyHasRefreshToken: Object.prototype.hasOwnProperty.call(r1.json ?? {}, 'refreshToken'),
      cookieRotated: Boolean(c1) && c1 !== c0,
      sameSession: c1?.split('.')[0] === c0.split('.')[0],
    };
    bearer = r1.json.accessToken;
    await call('GET /auth/me with the refreshed access token', 'GET', '/auth/me', { bearer });

    // Why the client refreshes single-flight: two parallel refreshes with one cookie.
    const parallel = await Promise.all([
      call('parallel refresh A (same cookie)', 'POST', '/auth/refresh', { jar: cloneJar(jar) }),
      call('parallel refresh B (same cookie)', 'POST', '/auth/refresh', { jar: cloneJar(jar) }),
    ]);
    const sid = c0.split('.')[0];
    const afterParallel = await prisma.session.findUnique({ where: { id: sid }, select: { revokeReason: true } });
    out.parallelRefresh = {
      statuses: parallel.map((p) => p.status).sort(),
      sessionRevokeReason: afterParallel?.revokeReason ?? null,
    };
    await call('GET /auth/me after the parallel refresh', 'GET', '/auth/me', { bearer });

    // ---- 6. Login again, logout through the cookie -------------------------
    const jar2 = new CookieJar();
    const login2 = await call('login again (cookie)', 'POST', '/auth/login', { jar: jar2, body: { email: USER_EMAIL, password: USER_PW } });
    const logout = await call('logout (cookie)', 'POST', '/auth/logout', { jar: jar2 });
    out.logout = {
      status: logout.status,
      cookieCleared: cookieFlags(logout.res.headers.getSetCookie().find((c) => c.startsWith('frs_refresh=')))?.maxAgeSeconds === 0,
      cookieLeftInJar: jar2.get('frs_refresh') !== undefined,
    };
    await call('GET /auth/me with the logged-out access token', 'GET', '/auth/me', { bearer: login2.json.accessToken });

    // ---- 7. Admin through the web client -------------------------------------
    await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: ADMIN_EMAIL, password: ADMIN_PW, role: 'admin' });
    const jarA = new CookieJar();
    const adminLogin = await call('admin login (cookie)', 'POST', '/auth/login', { jar: jarA, body: { email: ADMIN_EMAIL, password: ADMIN_PW } });
    // Ch.46: admin changes need a step-up made at most 5 minutes earlier.
    const adminStepUp = await call('admin step-up (ch.46)', 'POST', '/auth/step-up',
      { jar: jarA, bearer: adminLogin.json.accessToken as string, body: { currentPassword: ADMIN_PW } });
    const adminBearer = adminStepUp.json.accessToken as string;
    const jarU = new CookieJar();
    const userLogin = await call('user login (to be disabled)', 'POST', '/auth/login', { jar: jarU, body: { email: USER_EMAIL, password: USER_PW } });
    const stats = await call('admin: GET /admin/stats', 'GET', '/admin/stats', { bearer: adminBearer });
    const list = await call('admin: GET /admin/users?q=<demo user>', 'GET', `/admin/users?q=${encodeURIComponent(USER_EMAIL)}`, { bearer: adminBearer });
    await call('admin: GET /admin/users/:id', 'GET', `/admin/users/${userId}`, { bearer: adminBearer });
    await call('admin: disable without reason', 'PATCH', `/admin/users/${userId}/status`, { bearer: adminBearer, body: { isActive: false } });
    await call('admin: disable with reason', 'PATCH', `/admin/users/${userId}/status`,
      { bearer: adminBearer, body: { isActive: false, reason: 'B5 web flow demo' } });
    await call('disabled user: GET /auth/me', 'GET', '/auth/me', { bearer: userLogin.json.accessToken });
    await call('disabled user: refresh (cookie)', 'POST', '/auth/refresh', { jar: jarU });
    await call('admin: enable again', 'PATCH', `/admin/users/${userId}/status`,
      { bearer: adminBearer, body: { isActive: true, reason: 'B5 web flow demo done' } });
    const audit = await call('admin: GET /admin/audit-events?userId', 'GET', `/admin/audit-events?userId=${userId}&limit=50`, { bearer: adminBearer });
    out.admin = {
      statsKeys: stats.json ? Object.keys(stats.json).length : 0,
      listFoundDemoUser: (list.json?.items ?? []).some((u: any) => u.email.toLowerCase() === USER_EMAIL),
      auditEventTypesForUser: [...new Set((audit.json?.items ?? []).map((e: any) => e.eventType))].sort(),
    };
    await call('admin logout (cookie)', 'POST', '/auth/logout', { jar: jarA });

    // ---- 8. Direct cross-origin access to the Backend (no proxy) ------------
    const preflight = async (origin: string) => {
      const res = await fetch(BACKEND + '/api/v1/auth/refresh', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-auth-transport' },
      });
      return {
        origin,
        status: res.status,
        allowOrigin: res.headers.get('access-control-allow-origin'),
        allowCredentials: res.headers.get('access-control-allow-credentials'),
      };
    };
    out.corsPreflight = [await preflight('http://localhost:5173'), await preflight('https://evil.example')];

    // ---- DB state of the demo user ------------------------------------------
    const sessions = await prisma.session.groupBy({ by: ['revokeReason'], where: { userId }, _count: { _all: true } });
    out.sessionsByRevokeReason = Object.fromEntries(sessions.map((s) => [s.revokeReason ?? 'active', s._count._all]));

    const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'web_flow_live_ch36.json');
    writeFileSync(file, JSON.stringify({
      generatedUtc: new Date().toISOString(), webBase: WEB, backendBase: BACKEND,
      notes: 'HTTP-level run of the web client calls through the Vite dev proxy (not a headless-browser UI test); real PostgreSQL and ML service; demo rows deleted afterwards.',
      steps, ...out,
    }, null, 2), 'utf8');
    console.log('Saved', file);
  } finally {
    console.log('Deleted:', await cleanup(prisma));
    await prisma.$disconnect();
  }
}

function cloneJar(jar: CookieJar): CookieJar {
  const copy = new CookieJar();
  const value = jar.get('frs_refresh');
  if (value) copy.set('frs_refresh', value, '/api/v1/auth');
  return copy;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
