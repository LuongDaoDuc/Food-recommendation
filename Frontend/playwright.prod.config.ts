import { defineConfig, devices } from '@playwright/test';

/**
 * Same-origin production check (ch.39). No webServer: the Backend is started
 * by Backend/scripts/deploy-prod-demo.ts with NODE_ENV=production and
 * WEB_DIST_DIR=Frontend/dist, which then runs this config with PROD_BASE,
 * PROD_EMAIL, PROD_PASSWORD (demo account) and PROD_FACTS (output JSON).
 */
export default defineConfig({
  testDir: 'e2e-prod',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: process.env.PW_JSON ?? 'test-results/playwright-prod.json' }]],
  use: {
    baseURL: process.env.PROD_BASE ?? 'http://localhost:3102',
    locale: 'en-US',
    timezoneId: 'Asia/Ho_Chi_Minh',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
