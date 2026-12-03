/**
 * Live smoke test of the running Backend (real PostgreSQL + real ML service)
 * from the point of view of a browser web client. Read-only: no request in
 * this list writes to the database (registration fails before its
 * transaction because the e-mail outbox is not configured).
 * Writes Report/report_assets/backend_live_smoke.json.
 *
 *   (Backend)  node dist/main.js           (PORT=3100, temporary JWT_SECRET)
 *   (Backend)  npx ts-node --transpile-only scripts/live-smoke.ts
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { config } from 'dotenv';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const WEB_ORIGIN = 'http://localhost:5173';

interface Check {
  id: string;
  role: 'guest' | 'user' | 'admin' | 'web';
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  expectation: string;
}

const CHECKS: Check[] = [
  { id: 'health', role: 'web', method: 'GET', path: '/health', expectation: 'process alive' },
  { id: 'ready', role: 'web', method: 'GET', path: '/health/ready', expectation: 'PostgreSQL reachable' },
  {
    id: 'cors_preflight', role: 'web', method: 'OPTIONS', path: '/auth/login',
    headers: { Origin: WEB_ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    expectation: 'browser on another origin needs Access-Control-Allow-Origin',
  },
  { id: 'goals', role: 'guest', method: 'GET', path: '/nutrition/goals', expectation: 'static rules' },
  {
    id: 'calculate', role: 'guest', method: 'POST', path: '/nutrition/calculate',
    body: { gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'gain_weight' },
    expectation: 'metrics and macro targets',
  },
  {
    id: 'calculate_goal_not_allowed', role: 'guest', method: 'POST', path: '/nutrition/calculate',
    body: { gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'lose_weight' },
    expectation: '422 with a reason the web can show',
  },
  {
    id: 'calculate_invalid_age', role: 'guest', method: 'POST', path: '/nutrition/calculate',
    body: { gender: 'female', age: 10, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'maintain' },
    expectation: '400 naming the invalid field',
  },
  { id: 'search', role: 'guest', method: 'GET', path: '/recipes?q=chicken&limit=5', expectation: 'recipe list' },
  { id: 'recipe', role: 'guest', method: 'GET', path: '/recipes/137739', expectation: 'recipe detail' },
  { id: 'similar', role: 'guest', method: 'GET', path: '/recipes/137739/similar?limit=5', expectation: 'similar recipes' },
  {
    id: 'guest_recommendations', role: 'guest', method: 'POST', path: '/recommendations/guest',
    body: { category: 'main_dish', targetCaloriesPerMeal: 600, limit: 5 }, expectation: 'cold-start list',
  },
  {
    id: 'guest_meal_plan', role: 'guest', method: 'POST', path: '/meal-plans/guest',
    body: { days: 1 }, expectation: 'multi-day plan without an account',
  },
  {
    id: 'register', role: 'user', method: 'POST', path: '/auth/register',
    body: { email: 'smoke-test@example.invalid', password: 'correct horse battery 1!' },
    expectation: 'account created, verification e-mail queued',
  },
  {
    id: 'login_unknown', role: 'user', method: 'POST', path: '/auth/login',
    body: { email: 'nobody@example.invalid', password: 'correct horse battery 1!' }, expectation: '401 generic',
  },
  {
    id: 'resend_unknown', role: 'user', method: 'POST', path: '/auth/resend-verification',
    body: { email: 'nobody@example.invalid' }, expectation: '202 generic (no enumeration)',
  },
  { id: 'refresh', role: 'user', method: 'POST', path: '/auth/refresh', body: {}, expectation: 'new access token' },
  { id: 'logout', role: 'user', method: 'POST', path: '/auth/logout', body: {}, expectation: 'session revoked' },
  { id: 'auth_me', role: 'user', method: 'GET', path: '/auth/me', expectation: 'current account summary' },
  { id: 'forgot_password', role: 'user', method: 'POST', path: '/auth/forgot-password', body: { email: 'nobody@example.invalid' }, expectation: '202 generic' },
  { id: 'me_profile_no_token', role: 'user', method: 'GET', path: '/me/profile', expectation: '401 without token' },
  { id: 'meal_plans_no_token', role: 'user', method: 'GET', path: '/meal-plans', expectation: '401 without token' },
  { id: 'admin_users', role: 'admin', method: 'GET', path: '/admin/users', expectation: 'admin user list' },
];

async function main() {
  const results = [];
  for (const check of CHECKS) {
    const headers: Record<string, string> = { Accept: 'application/json', ...(check.headers ?? {}) };
    if (check.body !== undefined) headers['Content-Type'] = 'application/json';
    if (check.method !== 'OPTIONS' && !headers.Origin) headers.Origin = WEB_ORIGIN;
    const t0 = Date.now();
    const res = await fetch(BASE + check.path, {
      method: check.method,
      headers,
      body: check.body === undefined ? undefined : JSON.stringify(check.body),
    });
    const ms = Date.now() - t0;
    const text = await res.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 200) || null;
    }
    const summary =
      check.method === 'OPTIONS'
        ? {
            allowOrigin: res.headers.get('access-control-allow-origin'),
            allowMethods: res.headers.get('access-control-allow-methods'),
            allowHeaders: res.headers.get('access-control-allow-headers'),
          }
        : body && typeof body === 'object'
        ? Array.isArray(body.items)
          ? { items: body.items.length, first: body.items[0]?.name ?? null, strategy: body.strategy }
          : body.error
            ? { error: body.error }
            : { keys: Object.keys(body).slice(0, 12) }
        : body;
    results.push({
      id: check.id,
      role: check.role,
      request: `${check.method} /api/v1${check.path}`,
      expectation: check.expectation,
      status: res.status,
      ms,
      accessControlAllowOrigin: res.headers.get('access-control-allow-origin'),
      response: summary,
    });
    console.log(check.method, check.path, res.status, `${ms} ms`, JSON.stringify(summary).slice(0, 160));
  }
  // With EMAIL_DELIVERY=dev-log the register check creates an account: remove it.
  let smokeAccountsDeleted = 0;
  if (process.env.SMOKE_CLEANUP === '1') {
    config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);
    const prisma = createPrismaClient();
    const users = await prisma.user.findMany({
      where: { emailNormalized: 'smoke-test@example.invalid' },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.$transaction([
      prisma.emailVerificationToken.deleteMany({ where: { userId: { in: ids } } }),
      prisma.user.deleteMany({ where: { id: { in: ids } } }),
    ]);
    smokeAccountsDeleted = ids.length;
    await prisma.$disconnect();
  }
  const output = {
    generatedUtc: new Date().toISOString(), baseUrl: BASE, webOrigin: WEB_ORIGIN, results, smokeAccountsDeleted,
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', process.env.OUTPUT_NAME ?? 'backend_live_smoke.json');
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log('Saved', file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
