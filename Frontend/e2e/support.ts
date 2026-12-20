/**
 * Shared helpers for the Playwright UI tests: demo account names, DB fixtures
 * through Backend/scripts/ui-test-fixtures.ts, the dev-log verification
 * token, a per-page watcher for uncaught errors and HTTP failures, and a small
 * "facts" file that the report is rendered from.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = resolve(HERE, '..', '..', 'Backend');

export const RUN = Date.now().toString(36);
export const userEmail = (tag: string) => `demo.user.${RUN}.${tag}@example.com`;
export const adminEmail = (tag: string) => `demo.admin.${RUN}.${tag}@example.com`;
/** Random per run, never written to disk. */
export const password = (n: number) => `Ui-${RUN}-${n}-${Math.random().toString(36).slice(2, 10)}`;

export function fixture<T = Record<string, unknown>>(...args: string[]): T {
  const tsNode = join(BACKEND_DIR, 'node_modules', 'ts-node', 'dist', 'bin.js');
  const out = execFileSync(process.execPath, [tsNode, 'scripts/ui-test-fixtures.ts', ...args], {
    cwd: BACKEND_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const line = out.trim().split(/\r?\n/).pop() ?? '{}';
  return JSON.parse(line) as T;
}

/** Latest dev-log verification token for an email (Backend stdout file in SERVER_LOG). */
export async function verificationToken(email: string): Promise<string> {
  const log = process.env.SERVER_LOG;
  if (!log) throw new Error('Set SERVER_LOG to the Backend stdout file.');
  for (let i = 0; i < 20; i++) {
    const token = readFileSync(log, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.includes('[DEV ONLY') && l.includes('Verification for') && l.includes(email))
      .map((l) => /"token":"([A-Za-z0-9_-]{43})"/.exec(l)?.[1])
      .filter((t): t is string => typeof t === 'string')
      .pop();
    if (token) return token;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No verification token in the log for ${email}`);
}

export interface PageIssues {
  pageErrors: string[];
  serverErrors: string[];
  clientErrors: string[];
}

/** Collect uncaught exceptions and API responses >= 400 for one page. */
export function watch(page: Page, issues: PageIssues): void {
  page.on('pageerror', (e) => issues.pageErrors.push(e.message));
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const entry = `${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`;
    (r.status() >= 500 ? issues.serverErrors : issues.clientErrors).push(entry);
  });
}

export const newIssues = (): PageIssues => ({ pageErrors: [], serverErrors: [], clientErrors: [] });

/** Ch.46: answer the "Confirm your password" prompt shown before an admin change. */
export async function confirmStepUp(page: Page, password: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Confirm your password' });
  await dialog.getByLabel('Your password').fill(password);
  await dialog.getByRole('button', { name: 'Confirm password' }).click();
  await dialog.waitFor({ state: 'detached' });
}

/** Facts measured during a file's run; saved as JSON for the report. */
export class Facts {
  private data: Record<string, unknown> = {};
  constructor(private readonly name: string) {}
  set(key: string, value: unknown) {
    this.data[key] = value;
  }
  save() {
    const dir = process.env.UI_FACTS_DIR ?? join(HERE, '..', 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${this.name}.json`), JSON.stringify({
      generatedUtc: new Date().toISOString(), run: RUN, ...this.data,
    }, null, 2), 'utf8');
  }
}

/** Save a screenshot for the report when SHOTS_DIR is set. */
export async function shot(page: Page, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: false });
}

export const ms = (t0: number) => Math.round(performance.now() - t0);

/**
 * Ch.148: the health form starts empty (no example body). Types the body the
 * tests used to get by default, so their expected numbers stay the same.
 */
export async function fillBody(page: Page, weightKg = '55'): Promise<void> {
  await page.getByLabel('Gender').selectOption('female');
  await page.getByLabel('Age (18–45)').fill('28');
  await page.getByLabel('Height (cm, 120–230)').fill('160');
  await page.getByLabel(/^Weight/).fill(weightKg);
}
