import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * Browser UI tests (chapter 37). The real stack is used:
 *   ML :8001  →  Backend :3100 (NODE_ENV=development, EMAIL_DELIVERY=dev-log)
 *   →  Vite :5173 with VITE_API_PROXY=http://127.0.0.1:3100.
 *
 * `npm run test:ui` starts whatever is not already listening (webServer),
 * waits until it answers, and stops what it started when the run ends.
 * Backend stdout goes to .ui-stack/backend.log, which the tests read for the
 * dev-log verification token (SERVER_LOG). If you started the Backend
 * yourself, set SERVER_LOG to its stdout file.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const STACK_DIR = join(HERE, '.ui-stack');
mkdirSync(STACK_DIR, { recursive: true });
const BACKEND_LOG = join(STACK_DIR, 'backend.log');
process.env.SERVER_LOG ??= BACKEND_LOG;

export default defineConfig({
  testDir: 'e2e',
  // Ch.47: clear the loopback rate-limit buckets (now in PostgreSQL) before the run.
  globalSetup: './e2e/global-setup.ts',
  // One user journey shared across files is not needed; each file is serial
  // and owns its demo accounts. One worker keeps the per-IP rate limit and the
  // ML service (single process) out of the picture.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: [
    ['list'],
    ['json', { outputFile: process.env.PW_JSON ?? 'test-results/playwright.json' }],
  ],
  use: {
    baseURL: process.env.WEB_BASE ?? 'http://127.0.0.1:5173',
    locale: 'en-US',
    timezoneId: 'Asia/Ho_Chi_Minh',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /(i18n|admin-outbox|devices|session|password|language|methods|user-features|privacy|reports|help|notices|feedback|activity|premium|sponsored|share|reminder|layout-audit)\.spec\.ts/ },
    // Runs after the main project: each anonymous page load calls /auth/refresh,
    // and the Backend allows 30 refreshes/min per IP (PostgreSQL since ch.47). Run before the
    // journey, these calls used up the window of the three-tab test (one 429).
    // Alone: npx playwright test --project=chromium-i18n --no-deps
    {
      name: 'chromium-i18n',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /i18n\.spec\.ts/,
      dependencies: ['chromium'],
    },
    // Ch.42, same reason: run first (file order) it pushed the Web Locks control
    // test of the journey over the refresh limit (429 seen in the trace).
    // Alone: npx playwright test --project=chromium-admin-outbox --no-deps
    {
      name: 'chromium-admin-outbox',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /admin-outbox\.spec\.ts/,
      dependencies: ['chromium-i18n'],
    },
    // Ch.43 devices + account deletion, after admin-outbox for the same reason.
    // Alone: UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-devices --no-deps
    {
      name: 'chromium-devices',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /devices\.spec\.ts/,
      dependencies: ['chromium-admin-outbox'],
    },
    // Ch.79 two tabs, two accounts; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-session --no-deps
    {
      name: 'chromium-session',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /session\.spec\.ts/,
      dependencies: ['chromium-devices'],
    },
    // Ch.44 layout audit (overflow, 24 px targets, contrast, screenshots), last.
    // Alone: UI_RATE_WAIT_MS=0 LAYOUT_TAG=before npx playwright test --project=chromium-layout --no-deps
    {
      name: 'chromium-layout',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /layout-audit\.spec\.ts/,
      dependencies: ['chromium-reports'],
    },
    // Ch.131 reporting a recipe, an administrator hiding and showing it again; search needs ML.
    // Alone: UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-reports --no-deps
    {
      name: 'chromium-reports',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /reports\.spec\.ts/,
      dependencies: ['chromium-help'],
    },
    // Ch.134 plan feedback, its admin counts and the Guest/account comparison; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-feedback --no-deps
    {
      name: 'chromium-feedback',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /feedback\.spec\.ts/,
      dependencies: ['chromium-notices'],
    },
    // Ch.135 activity over time (charts, table, CSV) for administrators; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-activity --no-deps
    {
      name: 'chromium-activity',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /activity\.spec\.ts/,
      dependencies: ['chromium-feedback'],
    },
    // Ch.136-137 Free/Premium and paying through the VNPay sandbox (real sandbox page, test card); needs no ML.
    // A leaf after the last project: the external sandbox being slow or down never skips other projects.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-premium --no-deps
    {
      name: 'chromium-premium',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /premium\.spec\.ts/,
      dependencies: ['chromium-layout'],
    },
    // Ch.138 sponsored products: Free block under a plan (on by default since ch.157), Premium Offers page, sponsor admin; needs no ML.
    // Another leaf after the layout audit (beside chromium-premium), so neither skips the other.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-sponsored --no-deps
    // Ch.150 share link: make, open signed out (no health data), stop; another leaf after the layout audit.
    // Alone: UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-share --no-deps
    {
      name: 'chromium-share',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /(share|reminder)\.spec\.ts/,
      dependencies: ['chromium-layout'],
    },
    {
      name: 'chromium-sponsored',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /sponsored\.spec\.ts/,
      dependencies: ['chromium-layout'],
    },
    // Ch.132 help and support: a guest and an account ask, an administrator answers and closes; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-help --no-deps
    {
      name: 'chromium-help',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /help\.spec\.ts/,
      dependencies: ['chromium-activity'],
    },
    // Ch.133 notices and announcements: an administrator publishes and withdraws, the bell of an account; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-notices --no-deps
    {
      name: 'chromium-notices',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /notices\.spec\.ts/,
      dependencies: ['chromium-privacy'],
    },
    // Ch.130 privacy page, sharing health data with administrators, data download; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-privacy --no-deps
    {
      name: 'chromium-privacy',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /privacy\.spec\.ts/,
      dependencies: ['chromium-user-features'],
    },
    // Ch.124-126 saved recipes, rebuilding and reusing a plan, home overview.
    // Alone: UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-user-features --no-deps
    {
      name: 'chromium-user-features',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /user-features\.spec\.ts/,
      dependencies: ['chromium-methods'],
    },
    // Ch.80-81 password rules, Show/Hide, duplicate registration; needs no ML.
    // Alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-password --no-deps
    {
      name: 'chromium-password',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /password\.spec\.ts/,
      dependencies: ['chromium-session'],
    },
    // Ch.95 English/Vietnamese switch; creates no account, needs no ML.
    // Alone: UI_NO_ML=1 npx playwright test --project=chromium-language --no-deps
    {
      name: 'chromium-language',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /language\.spec\.ts/,
      dependencies: ['chromium-password'],
    },
    // Ch.97, alone: UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-methods --no-deps
    {
      name: 'chromium-methods',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /methods\.spec\.ts/,
      dependencies: ['chromium-language'],
    },
  ],
  webServer: [
    // UI_NO_ML=1: for the projects that need no ML (it uses about 3 GB of RAM).
    ...(process.env.UI_NO_ML === '1' ? [] : [{
      name: 'ML',
      command: 'venv\\Scripts\\python.exe ML\\src\\service\\server.py',
      cwd: ROOT,
      url: 'http://127.0.0.1:8001/health', // 503 while the models load (~0.5–2 min)
      timeout: 300_000,
      stderr: 'ignore' as const, // Python INFO logs per request would drown the test list
      reuseExistingServer: true,
    }]),
    {
      name: 'Backend',
      // Build first so the run never uses a stale dist/ (overlaps the ML load).
      command: `npm run build && node dist/main.js > "${BACKEND_LOG}"`,
      cwd: join(ROOT, 'Backend'),
      // Only for this process; .env is not touched.
      // TRANSLATION=0 (ch.117): tests never call DeepL (it spends the monthly characters); the UI test routes the API.
      env: { PORT: '3100', NODE_ENV: 'development', EMAIL_DELIVERY: 'dev-log', TRANSLATION: '0' },
      url: 'http://127.0.0.1:3100/api/v1/health',
      timeout: 180_000,
      reuseExistingServer: true,
    },
    {
      name: 'Vite',
      command: 'npm run dev -- --host 127.0.0.1 --strictPort',
      cwd: HERE,
      env: { VITE_API_PROXY: 'http://127.0.0.1:3100' },
      url: 'http://127.0.0.1:5173/',
      timeout: 60_000,
      reuseExistingServer: true,
    },
  ],
});
