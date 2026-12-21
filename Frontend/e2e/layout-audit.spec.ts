/**
 * Chapter 44: layout audit of the real UI, run before and after the CSS
 * redesign with the same pages and the same checks.
 *
 * For each page, at a desktop (1280×800) and a phone (390×844) viewport:
 *  - overflowPx: document width beyond the viewport (horizontal scrolling);
 *  - smallTargets: visible buttons/links/inputs smaller than 24×24 CSS px
 *    (WCAG 2.2 SC 2.5.8; inline links inside a sentence are exempt there and
 *    are skipped here: <a> whose parent is a p/li/td/span with other text);
 *  - lowContrast: visible elements with own text whose color vs. the first opaque
 *    ancestor background is below 4.5:1 (3:1 for >= 24px or >= 18.66px bold),
 *    WCAG 2.x relative luminance; semi-transparent colors are blended first;
 *  - a full-page screenshot when SHOTS_DIR is set.
 *
 * Pages use one demo user and one demo admin (fixtures); the admin page is
 * measured but not photographed (its account table shows real e-mails).
 * Output: Facts "ui_layout_<LAYOUT_TAG>" (LAYOUT_TAG=before|after).
 *
 * Alone: UI_RATE_WAIT_MS=0 LAYOUT_TAG=before npx playwright test --project=chromium-layout --no-deps
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, expect, Page, test } from '@playwright/test';
import { adminEmail, Facts, fillBody, fixture, newIssues, RUN, userEmail, watch } from './support';

test.describe.configure({ mode: 'serial' });

const TAG = process.env.LAYOUT_TAG ?? 'run';
const facts = new Facts(`ui_layout_${TAG}`);
const issues = newIssues();
const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } } as const;
type ViewportName = keyof typeof VIEWPORTS;

interface Audit {
  overflowPx: number;
  smallTargets: { total: number; samples: string[] };
  lowContrast: { total: number; samples: string[] };
  interactive: number;
  textElements: number;
}
const results: Record<string, Record<ViewportName, Audit>> = {};
/** Ch.155: height of the top bar on a phone, per page. */
const phoneHeader: Record<string, number> = {};

/** Runs in the page. Kept self-contained (no closures over Node values). */
function auditInPage(): Audit {
  const parse = (c: string): [number, number, number, number] => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return [0, 0, 0, 0];
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const lum = ([r, g, b]: number[]) => {
    const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (fg: number[], bg: number[]) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
  const background = (el: Element | null): number[] => {
    const layers: number[][] = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let bg = [255, 255, 255];
    for (const layer of layers.reverse()) bg = blend(layer, bg);
    return bg;
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
  };
  // E-mail addresses are masked: the admin table lists real accounts.
  const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).trim().replace(/\s+/g, '.') : ''} "${(el.textContent ?? '').trim().replace(/\S+@\S+/g, '<email>').slice(0, 30)}"`;

  const overflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);

  const controls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')].filter(visible);
  const small = controls.filter((el) => {
    if (el.tagName === 'A') {
      const parent = el.parentElement;
      const inline = parent && /^(P|LI|TD|SPAN|SMALL)$/.test(parent.tagName)
        && (parent.textContent ?? '').trim().length > (el.textContent ?? '').trim().length;
      if (inline) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width < 24 || r.height < 24;
  });

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  // Counted per element (React splits one sentence into several text nodes).
  const low: string[] = [];
  const seen = new Set<Element>();
  let textNodes = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !(n.textContent ?? '').trim() || !visible(el)) continue;
    if (el.closest('button:disabled, input:disabled, select:disabled')) continue; // SC 1.4.3 exempts inactive controls
    seen.add(el);
    textNodes++;
    const s = getComputedStyle(el);
    const bg = background(el);
    const fg = blend(parse(s.color), bg);
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const size = parseFloat(s.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) low.push(`${describe(el)} ${ratio.toFixed(2)}:1`);
  }
  return {
    overflowPx,
    smallTargets: { total: small.length, samples: [...new Set(small.map(describe))].slice(0, 8) },
    lowContrast: { total: low.length, samples: [...new Set(low)].slice(0, 8) },
    interactive: controls.length,
    textElements: textNodes,
  };
}

/** `photograph`: 'masked' (ch.148, Admin pages) hides every element that shows an e-mail address. */
async function measure(page: Page, name: string, ready: (p: Page) => Promise<void>, photograph: boolean | 'masked' = true) {
  results[name] = {} as Record<ViewportName, Audit>;
  for (const vp of Object.keys(VIEWPORTS) as ViewportName[]) {
    await page.setViewportSize(VIEWPORTS[vp]);
    await ready(page);
    await page.waitForTimeout(150); // layout settles after the resize
    results[name][vp] = await page.evaluate(auditInPage);
    if (vp === 'mobile') {
      phoneHeader[name] = await page.evaluate(() => Math.round(document.querySelector('.topbar')?.getBoundingClientRect().height ?? 0));
    }
    const dir = process.env.SHOTS_DIR;
    if (photograph && dir) {
      mkdirSync(dir, { recursive: true });
      // Full-page pictures also need the lazy photos below the fold.
      await page.evaluate(async () => {
        await Promise.all([...document.images].map((img) => { img.loading = 'eager'; return img.decode().catch(() => undefined); }));
      });
      const mask = photograph === 'masked'
        ? [page.locator('td, li, p, dd, span, a, option').filter({ hasText: /\S+@\S+\.\S+/ })] : [];
      await page.screenshot({ path: join(dir, `ch44_${TAG}_${name}_${vp}.png`), fullPage: true, mask });
    }
  }
}

/** Ch.146: in-app navigation (no reload), so the extra pages do not use up the per-IP session-check limit. */
async function spa(page: Page, path: string) {
  await page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

async function signIn(browser: Browser, email: string, pw: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  watch(page, issues);
  await page.goto('/login');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/(recommendations|admin)$/);
  return page;
}

test.beforeAll(async () => {
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(wait + 60_000);
  await new Promise((r) => setTimeout(r, wait));
});

test.afterAll(async () => {
  facts.set('viewports', VIEWPORTS);
  facts.set('pages', results);
  facts.set('phoneHeader', phoneHeader);
  const all = Object.values(results).flatMap((r) => Object.values(r));
  facts.set('totals', {
    pageViews: all.length,
    pageViewsWithOverflow: all.filter((a) => a.overflowPx > 0).length,
    smallTargets: all.reduce((s, a) => s + a.smallTargets.total, 0),
    lowContrast: all.reduce((s, a) => s + a.lowContrast.total, 0),
  });
  facts.set('issues', issues);
  facts.set('cleanup', fixture('cleanup', RUN));
  facts.save();
});

test('anonymous pages', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await (await browser.newContext()).newPage();
  watch(page, issues);
  await page.goto('/');
  await measure(page, 'home', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  await page.goto('/login');
  await measure(page, 'login', async (p) => { await expect(p.getByRole('button', { name: 'Sign in' }).last()).toBeVisible(); });
  await page.goto('/register');
  await measure(page, 'register', async (p) => { await expect(p.locator('input[type=email]')).toBeVisible(); });
  await page.goto('/recipes');
  await page.getByPlaceholder(/Recipe name/).fill('chicken');
  await page.getByRole('button', { name: 'Search' }).click();
  await measure(page, 'recipes', async (p) => { await expect(p.locator('.recipe').first()).toBeVisible(); });
  await page.locator('.recipe a').first().click();
  await measure(page, 'recipe_detail', async (p) => { await expect(p.getByRole('heading', { name: 'Steps' })).toBeVisible(); });
  // Ch.146: pages added in ch.138-145.
  await page.goto('/pricing');
  await measure(page, 'pricing', async (p) => { await expect(p.locator('[data-comparison]')).toBeVisible(); });
  await page.goto('/methods');
  await measure(page, 'methods', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  // Ch.147: Terms of use and Refund policy.
  await spa(page, '/terms');
  await measure(page, 'terms', async (p) => { await expect(p.getByRole('heading', { level: 1, name: 'Terms of use' })).toBeVisible(); });
  await spa(page, '/refunds');
  await measure(page, 'refunds', async (p) => { await expect(p.getByRole('heading', { level: 1, name: 'Refund policy' })).toBeVisible(); });
  await page.context().close();
});

test('user pages', async ({ browser }) => {
  test.setTimeout(300_000);
  const email = userEmail('layout');
  const pw = fixture<{ password: string }>('user', email).password;
  const page = await signIn(browser, email, pw);
  await measure(page, 'recommendations', async (p) => { await expect(p.getByRole('heading', { level: 1 }).first()).toBeVisible(); });
  await page.goto('/profile');
  await measure(page, 'profile', async (p) => { await expect(p.locator('input[type=number]').first()).toBeVisible(); });
  // A plan needs a saved health profile (ch.84).
  await fillBody(page);
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('heading', { name: /^Current targets/ })).toBeVisible();
  await page.goto('/meal-plans');
  await expect(page.locator('[data-plan-basis]')).toBeVisible();
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/, { timeout: 90_000 });
  await measure(page, 'meal_plan_detail', async (p) => { await expect(p.locator('.card.day').first()).toBeVisible(); });
  await page.getByRole('button', { name: 'Keep some dishes, rebuild the rest' }).click();
  await measure(page, 'meal_plan_rebuild', async (p) => { await expect(p.locator('.keep-dish').first()).toBeVisible(); });
  await page.goto('/');
  await measure(page, 'home_signed_in', async (p) => { await expect(p.getByRole('heading', { name: 'Today against your targets' })).toBeVisible(); });
  await page.goto('/recipes/saved');
  await measure(page, 'saved_recipes', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  await page.goto('/conditions');
  await measure(page, 'conditions', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  await page.goto('/meal-plans');
  await measure(page, 'meal_plans', async (p) => { await expect(p.locator('table.plans tr').first()).toBeVisible(); });
  await page.goto('/account');
  await measure(page, 'account', async (p) => { await expect(p.getByTestId('device-row').first()).toBeVisible(); }, false);
  await spa(page, '/notifications');
  await measure(page, 'notifications', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  await spa(page, '/support');
  await measure(page, 'support', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  await page.context().close();
});

test('premium pages (ch.146): 14-day plan and offers', async ({ browser }) => {
  test.setTimeout(300_000);
  const email = userEmail('layoutprem');
  const pw = fixture<{ password: string }>('user', email).password;
  fixture('premium', email);
  const page = await signIn(browser, email, pw);
  await spa(page, '/profile');
  await fillBody(page);
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('heading', { name: /^Current targets/ })).toBeVisible();
  await spa(page, '/meal-plans');
  await expect(page.locator('[data-plan-basis]')).toBeVisible();
  await page.getByLabel('Number of days').fill('14');
  // Ch.147: what a phone shows while the 14-day plan is being built (7-20 s).
  await page.setViewportSize(VIEWPORTS.mobile);
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  if (process.env.SHOTS_DIR) {
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(process.env.SHOTS_DIR, `ch44_${TAG}_meal_plan_14d_waiting_mobile.png`) });
  }
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/, { timeout: 150_000 });
  await measure(page, 'meal_plan_14d', async (p) => { await expect(p.locator('.card.day').first()).toBeVisible(); });
  // Ch.147: the 14 days at a glance, opened.
  await page.locator('.plan-glance summary').click();
  await measure(page, 'meal_plan_14d_glance', async (p) => { await expect(p.locator('.plan-glance tbody tr')).toHaveCount(14); });
  // Phone: the 14 day tabs are one sideways strip; pick the last day and check it is scrolled into view.
  await page.setViewportSize(VIEWPORTS.mobile);
  const tabs = page.locator('.day-tabs .day-tab');
  await tabs.last().click();
  await page.waitForTimeout(400);
  facts.set('dayStrip', await page.evaluate(() => {
    const strip = document.querySelector('.day-tabs') as HTMLElement;
    const sel = strip.querySelector('.day-tab.selected') as HTMLElement | null;
    const s = strip.getBoundingClientRect();
    const r = sel?.getBoundingClientRect();
    return {
      tabs: strip.querySelectorAll('.day-tab').length,
      stripScrollWidth: strip.scrollWidth, stripClientWidth: strip.clientWidth, stripHeight: Math.round(s.height),
      selectedFullyVisible: !!r && r.left >= s.left - 1 && r.right <= s.right + 1,
      pageOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    };
  }));
  // Ch.153: how tall one day is on a phone, and how far down its nutrition label starts.
  facts.set('phoneDay', await page.evaluate(() => {
    const card = document.querySelector('.day-panel:not([hidden]) .card.day') as HTMLElement;
    const top = card.getBoundingClientRect().top;
    const label = card.querySelector('.day-label') as HTMLElement;
    const rows = [...card.querySelectorAll('.table > tbody > tr:not(.dish-ingredients):not(.dish-choices-row)')] as HTMLElement[];
    const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height));
    return {
      width: window.innerWidth,
      cardHeight: Math.round(card.getBoundingClientRect().height),
      labelTop: Math.round(label.getBoundingClientRect().top - top),
      labelHeight: Math.round(label.getBoundingClientRect().height),
      rowHeights: heights,
    };
  }));
  await spa(page, '/offers');
  await measure(page, 'offers', async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); });
  // Ch.147: the Account page on a phone, with the device rows (IP addresses) masked.
  if (process.env.SHOTS_DIR) {
    await spa(page, '/account');
    await page.setViewportSize(VIEWPORTS.mobile);
    await expect(page.getByTestId('device-row').first()).toBeVisible();
    await page.screenshot({ path: join(process.env.SHOTS_DIR, `ch44_${TAG}_account_mobile.png`), fullPage: true, mask: [page.getByTestId('device-row')] });
  }
  await page.context().close();
});

test('12-month plan (ch.166): a 28-day plan by weeks, made again, and what the plans and prices say', async ({ browser }) => {
  test.setTimeout(420_000);
  const email = userEmail('layoutyear');
  const pw = fixture<{ password: string }>('user', email).password;
  fixture('premium', email, 'year');
  const page = await signIn(browser, email, pw);
  await spa(page, '/pricing');
  await expect(page.locator('[data-price-plan="premium_year"] [data-long-plans]')).toHaveText('Long meal plans: up to 28 days (4 weeks) in one plan, not 14');
  await expect(page.locator('[data-price-plan="premium_month"] [data-long-plans]')).toHaveCount(0);
  await measure(page, 'pricing_year', async (p) => { await expect(p.locator('[data-comparison]')).toContainText('28 on the 12-month plan'); });
  await spa(page, '/account');
  await expect(page.locator('[data-my-plan-days]')).toHaveText('One meal plan can have up to 28 days.');
  await spa(page, '/profile');
  await fillBody(page);
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('heading', { name: /^Current targets/ })).toBeVisible();
  await spa(page, '/meal-plans');
  await expect(page.getByText('Up to 28 days with your 12-month plan.')).toBeVisible();
  await page.getByLabel('Number of days').fill('28');
  const started = Date.now();
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/, { timeout: 150_000 });
  const firstUrl = page.url();
  facts.set('plan28', { createSeconds: Math.round((Date.now() - started) / 100) / 10 });
  await expect(page.locator('[data-week-picker] button')).toHaveCount(4);
  await expect(page.locator('.day-tabs .day-tab')).toHaveCount(7);
  await expect(page.locator('.day-panel')).toHaveCount(28);
  await measure(page, 'meal_plan_28d', async (p) => { await expect(p.locator('.card.day').first()).toBeVisible(); });
  await page.setViewportSize(VIEWPORTS.desktop);
  await page.getByRole('button', { name: /^Week 4/ }).click();
  await expect(page.locator('#day-panel-21')).toBeVisible();
  await expect(page.locator('.day-position')).toHaveText('Day 22 of 28');
  // From the end of day 21 on into week 4.
  await page.getByRole('button', { name: /^Week 3/ }).click();
  await page.getByRole('tab', { name: /^Day 21/ }).click();
  await page.locator('#day-panel-20 [data-day-pager] .day-pager-next').click();
  await expect(page.locator('#day-tab-21')).toBeFocused();
  // A dish on the last day can be swapped, so the database takes and finds day 28.
  await page.getByRole('button', { name: /^Week 4/ }).click();
  await page.getByRole('tab', { name: /^Day 28/ }).click();
  await expect(page.locator('#day-panel-27')).toBeVisible();
  await page.reload();
  await expect(page.locator('.day-panel')).toHaveCount(28);
  await page.getByRole('button', { name: 'Use again' }).click();
  const again = Date.now();
  await page.getByRole('button', { name: 'Make the new plan' }).click();
  await expect(page).not.toHaveURL(firstUrl, { timeout: 150_000 });
  await expect(page.locator('.day-panel')).toHaveCount(28);
  facts.set('plan28again', { seconds: Math.round((Date.now() - again) / 100) / 10 });
  await page.context().close();
});

test('admin pages (measured; photographed with e-mail addresses masked, ch.148)', async ({ browser }) => {
  test.setTimeout(180_000);
  const email = adminEmail('layout');
  const pw = fixture<{ password: string }>('admin', email).password;
  const page = await signIn(browser, email, pw);
  await page.goto('/admin');
  await measure(page, 'admin', async (p) => { await expect(p.locator('.tile').first()).toBeVisible(); }, 'masked');
  // Ch.146: every Admin page behind the four-group menu of ch.145.
  for (const path of ['reports', 'support', 'health', 'plan-feedback', 'activity', 'announcements', 'plans', 'sponsored', 'revenue']) {
    await spa(page, `/admin/${path}`);
    await measure(page, `admin_${path.replace('-', '_')}`, async (p) => { await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); }, 'masked');
  }
  await page.context().close();
});
