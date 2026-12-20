/**
 * Ch.97: "How is this calculated?" (ⓘ) panels and the /methods page on the
 * real Backend. Uses one Guest trial (ended at the end), creates no account.
 * Needs no ML (the daily needs come from POST /nutrition/calculate):
 *   UI_NO_ML=1 UI_RATE_WAIT_MS=0 npx playwright test --project=chromium-methods --no-deps
 */
import { expect, Page, test } from '@playwright/test';
import { Facts, fillBody, newIssues, shot, watch } from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts(process.env.UI_METHODS_FACTS ?? 'ui_methods_ch97');
const issues = newIssues();
const checks: Array<Record<string, unknown>> = [];

test.afterAll(() => {
  facts.set('checks', checks);
  facts.set('issues', issues);
  facts.save();
});

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the /methods page lists every topic and source, opens at #topic and fits a phone', async ({ page }) => {
  watch(page, issues);
  await page.goto('/');
  await page.locator('footer.site-footer').getByRole('link', { name: 'How the numbers are calculated' }).click();
  await expect(page).toHaveURL(/\/methods$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How the numbers are calculated');
  const topics = await page.locator('article.card.method').count();
  const references = page.locator('ol.sources > li a');
  const hrefs = await references.evaluateAll((links) => links.map((a) => ({
    href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'),
  })));
  checks.push({ check: 'methods page', topics, references: hrefs.length });
  expect(topics).toBe(19); // ch.98: + fibre, sugar; ch.100: + vitamins and minerals; ch.101: + recipe estimate; ch.111: + side foods; ch.122: + health conditions, blood type
  expect(hrefs.length).toBe(47); // ch.128: + Decision 2388, NIDDK kidney disease, National Kidney Foundation; ch.127: + Siener 2021; ch.123: + NHLBI, NIAMS, NIDDK gastritis; ch.100: + 2 DRI tables, Thomas 2016; ch.101: + USDA FDC, retention factors; ch.113d: + MedlinePlus warfarin; ch.118: + MedlinePlus potassium, high potassium; ch.120: + MedlinePlus vitamins, iron deficiency anemia; ch.122: + 14 for conditions and blood type
  for (const link of hrefs) {
    expect(link.href).toMatch(/^https:\/\//);
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noreferrer');
  }

  await page.goto('/methods#protein');
  await expect(page.locator('#protein')).toBeInViewport();
  checks.push({ check: 'opens at #protein', inViewport: true });

  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const px = await overflow(page);
    checks.push({ check: 'no horizontal overflow on /methods', width, overflowPx: px });
    expect(px).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/methods');
  await page.getByRole('button', { name: 'Tiếng Việt' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cách tính các con số');
  checks.push({ check: 'Vietnamese', h1: await page.getByRole('heading', { level: 1 }).textContent() });
  await page.getByRole('button', { name: 'English' }).click();
});

test('ⓘ panels show the formula with the numbers the API calculated', async ({ page }) => {
  watch(page, issues);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/');
  await page.getByRole('button', { name: /Try without an account/ }).click();
  await expect(page.locator('.who').getByText('Guest', { exact: true })).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Meal plans' }).click();
  await fillBody(page);
  const basis = page.locator('[data-plan-basis]');
  await expect(basis).toBeVisible();

  // Each number with a worked example: the panel must show it (it is left out
  // when the page's own calculation differs from the API's).
  const titles: Record<string, string> = {
    target: 'Daily calorie target', fat: 'Fat', 'saturated-fat': 'Saturated fat', bmi: 'Body mass index (BMI)',
    'body-fat': 'Body fat (estimated)', bmr: 'Basal metabolic rate (BMR)', tdee: 'Total daily energy expenditure (TDEE)',
  };
  const worked: Record<string, string | null> = {};
  for (const [topic, title] of Object.entries(titles)) {
    const button = basis.locator(`button[data-info="${topic}"]`);
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = basis.getByRole('region', { name: title });
    await expect(panel).toBeVisible();
    worked[topic] = await panel.locator('.worked span').textContent().catch(() => null);
  }
  const shown = {
    bmr: await basis.locator('.metrics > div', { hasText: 'BMR' }).locator('span').first().textContent(),
    tdee: await basis.locator('.metrics > div', { hasText: 'TDEE' }).locator('span').first().textContent(),
    target: await basis.locator('.metrics > .lead span').first().textContent(),
  };
  checks.push({ check: 'worked examples on the Guest meal plan form (default body metrics)', worked, shown });
  for (const [topic, text] of Object.entries(worked)) expect(text, topic).toBeTruthy();
  // The rounded results match what the page shows from the API.
  const kcalOf = (s: string | null) => Number((s ?? '').replace(/[^\d.]/g, ''));
  expect(Math.round(kcalOf(worked.bmr!.split('=').pop()!))).toBe(kcalOf(shown.bmr));
  expect(Math.round(kcalOf(worked.tdee!.split('=').pop()!))).toBe(kcalOf(shown.tdee));
  expect(kcalOf(worked.target!.split('≈').pop()!)).toBe(kcalOf(shown.target!.replace(/\/.*/, '')));

  // Ch.100: vitamins and minerals, collapsed under the numbers; the rows are the API's.
  const micro = basis.locator('[data-micronutrients]');
  await micro.locator('summary').click();
  const rows = micro.locator('tr[data-nutrient]');
  await expect(rows).toHaveCount(13);
  const microRows = await rows.evaluateAll((trs) => trs.map((tr) => tr.textContent));
  const microNotes = await micro.locator('[data-note]').evaluateAll((lis) => lis.map((li) => li.getAttribute('data-note')));
  checks.push({ check: 'ch100 vitamins and minerals on the Guest meal plan form', rows: microRows, notes: microNotes });
  expect(microNotes).toContain('recipes_not_counted');
  await micro.getByRole('button', { name: /Vitamins and minerals/ }).click();
  await expect(micro.getByRole('region', { name: 'Vitamins and minerals' })).toBeVisible();

  // A panel open on a phone screen must not widen the page.
  await page.setViewportSize({ width: 360, height: 800 });
  const px = await overflow(page);
  checks.push({ check: 'no horizontal overflow with a panel open', width: 360, overflowPx: px });
  expect(px).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot(page, 'ch97_info_panel');

  // The labelled toggles under the form.
  const activity = page.getByRole('button', { name: 'Activity levels' });
  await activity.click();
  await expect(page.getByRole('region', { name: 'Total daily energy expenditure (TDEE)' }).last()).toContainText('moderate 1.55');
  checks.push({ check: 'Activity levels toggle opens the TDEE topic', ok: true });

  await page.getByRole('button', { name: 'End trial' }).click();
  await expect(page.locator('.who').getByText('Guest', { exact: true })).toHaveCount(0);
  checks.push({ check: 'trial ended', ok: true });
});
