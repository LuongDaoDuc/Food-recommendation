/**
 * One user's journey through the real UI, in order: guest trial → register →
 * verify (dev-log token) → login leaves the trial plan out (ch.82) → account features →
 * several tabs → admin disables/enables the user → change password → logout.
 * Plus a control run without Web Locks to see what the cross-tab lock buys.
 */
import { BrowserContext, expect, Page, test } from '@playwright/test';
import {
  adminEmail, confirmStepUp, Facts, fillBody, fixture, ms, newIssues, password, PageIssues, RUN, shot, userEmail,
  verificationToken, watch,
} from './support';

test.describe.configure({ mode: 'serial' });

const facts = new Facts('ui_journey');
const issues = newIssues();
const timings: Record<string, number> = {};
const guestIds: string[] = [];

const USER = userEmail('main');
let userPw = password(1);
const NOLOCK_USER = userEmail('nolock');
const NOLOCK_PW = password(2);
const ADMIN = adminEmail('main');
let adminPw = '';

let userCtx: BrowserContext;
let page: Page;

async function open(ctx: BrowserContext, bucket: PageIssues = issues): Promise<Page> {
  const p = await ctx.newPage();
  watch(p, bucket);
  return p;
}

async function loginUi(p: Page, email: string, pw: string) {
  await p.goto('/login');
  await p.locator('input[type=email]').fill(email);
  await p.locator('input[type=password]').fill(pw);
  await p.getByRole('button', { name: 'Sign in' }).click();
}

const who = (p: Page) => p.locator('header .who');
/** Profile, Account and Sign out are in the account menu of the top bar (ch.139). */
const accountMenu = async (p: Page, item: string) => {
  const panel = p.locator('#account-menu-panel');
  const target = item === 'Sign out' ? panel.getByRole('button', { name: item }) : panel.getByRole('link', { name: item, exact: true });
  // The menu closes on a page change (e.g. the redirect right after signing in): open it again until the click lands.
  await expect(async () => {
    if (!(await panel.isVisible())) await who(p).getByRole('button', { name: 'Account menu' }).click();
    await target.click({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
};

async function planDays(p: Page) {
  const days = p.locator('article.day');
  await expect(days.first()).toBeVisible();
  const pills = await days.locator('header .pill').allTextContents();
  const okPills = await days.locator('header .pill.ok').count();
  const allTargets = await days.getByText('All targets met', { exact: true }).count();
  return { days: await days.count(), pills, daysWithinCalorie: okPills, daysWithinAllTargets: allTargets };
}

test.beforeAll(async ({ browser }) => {
  userCtx = await browser.newContext();
  page = await open(userCtx);
});

test.afterAll(async () => {
  facts.set('timingsMs', timings);
  facts.set('issues', issues);
  facts.save();
  await userCtx?.close();
  facts.set('cleanup', fixture('cleanup', RUN, ...guestIds));
  facts.save();
});

test('Guest: bắt đầu dùng thử từ trang chủ', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: /Try without an account/ }).click();
  await expect(page).toHaveURL(/\/meal-plans$/);
  await expect(page.locator('.banner')).toContainText('You are trying the app as a Guest');
  await expect(who(page).getByText('Guest', { exact: true })).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('frs_guest_token'));
  expect(token).toBeTruthy();
  guestIds.push(token!.split('.')[0]);
  facts.set('guestBanner', (await page.locator('.banner').textContent())?.trim());
});

test('Guest: lập thực đơn 3 ngày từ form chỉ số cơ thể', async () => {
  await fillBody(page);
  const t0 = performance.now();
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/);
  const plan = await planDays(page);
  timings.guestCreatePlan = ms(t0);
  facts.set('guestPlan', plan);
  expect(plan.days).toBe(3);
  await shot(page, '03_guest_plan');
});

test('Guest: đổi một món trong thực đơn', async () => {
  const firstRow = page.locator('article.day').first().locator('tbody tr').first();
  const before = (await firstRow.getByRole('link').textContent())?.trim();
  const t0 = performance.now();
  await firstRow.getByRole('button', { name: /^Swap dish: / }).click();
  await expect(page.getByRole('button', { name: 'Swapping…' })).toHaveCount(0);
  await expect.poll(async () => (await firstRow.getByRole('link').textContent())?.trim()).not.toBe(before);
  timings.guestReplace = ms(t0);
  facts.set('guestReplace', { changed: true, errorShown: await page.getByRole('alert').count() });
});

test('Guest: đổi khẩu phần → cảnh báo trong ngày; file Excel/text không có link, có dinh dưỡng từng món (ch.108)', async () => {
  const day = page.locator('article.day').first();
  const select = day.locator('tbody tr').first().locator('select.servings-select');
  const suggested = await select.inputValue();
  await expect(day.locator('[data-adjustment]')).toHaveCount(0);
  // Only this dish changes, so putting it back removes the warning.
  await page.getByRole('checkbox', { name: /adjust the other dishes/ }).uncheck();
  await select.selectOption(suggested === '2' ? '1' : '2');
  await expect(day.locator('[data-adjustment]')).toContainText('Servings changed from the suggestion:');
  await expect(page.locator('[data-adjustment]')).toHaveCount(1);

  // Ch.152: the two files are folded under "Take this plan with you".
  await page.locator('[data-plan-downloads] summary').click();
  const save = async (kind: 'txt' | 'xlsx') => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator(`[data-export="${kind}"]`).click()]);
    const path = await download.path();
    return { name: download.suggestedFilename(), bytes: (await import('node:fs')).readFileSync(path!) };
  };
  const txt = await save('txt');
  const text = txt.bytes.toString('utf8');
  const xlsx = await save('xlsx');
  // Stored zip: the sheet XML is plain bytes inside the file.
  const raw = xlsx.bytes.toString('latin1');
  const exported = {
    txtName: txt.name,
    txtHasLink: /https?:\/\/|\/recipes\//.test(text),
    txtDishNutritionLines: (text.match(/^ {4}Protein /gm) ?? []).length,
    txtServingsNote: text.includes('Servings changed from the suggestion:'),
    xlsxName: xlsx.name,
    xlsxIsZip: raw.startsWith('PK'),
    xlsxHasLink: /https?:\/\/[^"]*\/recipes\//.test(raw),
    xlsxHasProteinColumn: raw.includes('>Protein g<'),
    // ch.114: ingredients and cooking steps of every dish
    txtStepBlocks: (text.match(/^ {4}Steps:/gm) ?? []).length,
    txtNotLoaded: (text.match(/could not be loaded/g) ?? []).length,
    xlsxHasRecipesSheet: raw.includes('<sheet name="Recipes"'),
  };
  facts.set('exportCh108', exported);
  expect(exported).toMatchObject({
    txtHasLink: false, txtServingsNote: true, xlsxIsZip: true, xlsxHasLink: false, xlsxHasProteinColumn: true,
    txtNotLoaded: 0, xlsxHasRecipesSheet: true,
  });
  expect(exported.txtStepBlocks).toBeGreaterThan(0);
  expect(exported.txtDishNutritionLines).toBeGreaterThan(0);

  await select.selectOption(suggested);
  await expect(page.locator('[data-adjustment]')).toHaveCount(0);
  await page.getByRole('checkbox', { name: /adjust the other dishes/ }).check();
});

test('Guest: gợi ý món theo sở thích', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Recommendations' }).click();
  await page.getByRole('group', { name: 'Favourite cuisines' }).getByRole('button', { name: 'italian' }).click();
  const t0 = performance.now();
  await page.getByRole('button', { name: 'Recommend', exact: true }).click();
  await expect(page.locator('article.recipe').first()).toBeVisible();
  timings.guestRecommendations = ms(t0);
  facts.set('guestRecommendations', await page.locator('article.recipe').count());
  await shot(page, '04_guest_recommendations');
});

test('Guest: trang Hồ sơ/Quản trị bị chặn, menu không có các mục đó', async () => {
  const nav = await page.getByRole('navigation').getByRole('link').allTextContents();
  facts.set('guestNav', nav);
  expect(nav).toEqual(['Recommendations', 'Meal plans', 'Recipes', 'Pricing']);
  for (const path of ['/profile', '/admin']) {
    await page.goto(path);
    const message = page.getByText('This page needs an account.'); // L19, ch.84
    await expect(message).toBeVisible();
    await expect(message.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  }
});

test('Đăng ký qua form, xác minh bằng mã từ dev-log', async () => {
  await page.goto('/register');
  await page.locator('input[type=email]').fill(USER);
  const pw = page.locator('input[autocomplete="new-password"]');
  await pw.nth(0).fill(userPw);
  await pw.nth(1).fill(userPw);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  const token = await verificationToken(USER);
  await page.goto(`/verify-email?token=${token}`);
  await expect(page.locator('input').first()).toHaveValue(token); // token prefilled from the link
  await expect(page).not.toHaveURL(/token=/); // ch.38: token removed from the address bar/history
  await page.getByLabel('Password you registered with').fill(userPw);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByText('Your email has been verified')).toBeVisible();
});

test('Đăng nhập khi đang là Guest: thực đơn dùng thử không vào tài khoản', async () => {
  await loginUi(page, USER, userPw);
  await expect(page).toHaveURL(/\/recommendations$/);
  await expect(who(page)).toContainText(USER);
  await page.getByRole('navigation').getByRole('link', { name: 'Meal plans' }).click();
  await expect(page.getByText('No meal plans yet.')).toBeVisible();
  await expect(page.locator('.banner')).toHaveCount(0);
  await expect(page.locator('table.plans tbody tr')).toHaveCount(0);
  facts.set('guestTokenAfterLogin', await page.evaluate(() => localStorage.getItem('frs_guest_token')));
  facts.set('userNav', await page.getByRole('navigation').getByRole('link').allTextContents());
});

test('Cookie refresh là HttpOnly; JS trên trang không đọc được', async () => {
  const cookie = (await userCtx.cookies()).find((c) => c.name === 'frs_refresh');
  expect(cookie).toBeDefined();
  const visibleToJs = await page.evaluate(() => document.cookie.includes('frs_refresh'));
  facts.set('refreshCookie', {
    httpOnly: cookie!.httpOnly, sameSite: cookie!.sameSite, path: cookie!.path, secure: cookie!.secure,
    lifetimeDays: Math.round((cookie!.expires - Date.now() / 1000) / 86400 * 10) / 10,
    visibleToDocumentCookie: visibleToJs,
  });
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe('Strict');
  expect(cookie!.path).toBe('/api/v1/auth');
  expect(visibleToJs).toBe(false);
});

test('Tải lại trang: vẫn đăng nhập nhờ refresh qua cookie', async () => {
  const before = (await userCtx.cookies()).find((c) => c.name === 'frs_refresh')!.value;
  const t0 = performance.now();
  await page.reload();
  await expect(who(page)).toContainText(USER);
  timings.reloadToLoggedIn = ms(t0);
  const after = (await userCtx.cookies()).find((c) => c.name === 'frs_refresh')!.value;
  facts.set('reload', { stillLoggedIn: true, cookieRotated: before !== after, sameSession: before.split('.')[0] === after.split('.')[0] });
});

test('User: lưu hồ sơ sức khỏe rồi lập thực đơn từ hồ sơ', async () => {
  await accountMenu(page, 'Profile');
  await expect(page.getByText('No profile yet.')).toBeVisible();
  await fillBody(page);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preview (not saved)' })).toBeVisible();
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('heading', { name: /^Current/ })).toBeVisible();
  const target = await page.locator('.metrics div', { hasText: 'Target' }).first().textContent();
  facts.set('healthProfileTarget', target?.trim());
  await shot(page, '05_profile');

  await page.getByRole('navigation').getByRole('link', { name: 'Meal plans' }).click();
  await expect(page.locator('[data-plan-basis]')).toContainText('Your details and daily needs');
  await expect(page.locator('[data-plan-basis] .lead')).toHaveText(target!);
  const t0 = performance.now();
  await page.getByRole('button', { name: 'Create meal plan' }).click();
  await expect(page).toHaveURL(/\/meal-plans\/[0-9a-f-]{36}$/);
  const plan = await planDays(page);
  timings.userCreatePlan = ms(t0);
  facts.set('userPlan', plan);
  expect(plan.days).toBe(3);
  await shot(page, '06_user_plan');
});

test('User: chấm 5 sao một món, xem lại ở mục Món ăn', async () => {
  const link = page.locator('article.day').first().locator('tbody tr').first().getByRole('link');
  const name = (await link.textContent())?.trim();
  await link.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name ?? '');
  await page.getByRole('button', { name: '5 stars' }).click();
  await expect(page.locator('.rating .star.on')).toHaveCount(5);
  // Ch.124: the rated recipes moved from Account to Recipes; Account links to them.
  await accountMenu(page, 'Account');
  await page.getByRole('link', { name: 'Rated recipes' }).click();
  await expect(page).toHaveURL(/\/recipes\/rated$/);
  const row = page.locator('li.my-recipe', { hasText: name ?? '' });
  await expect(row).toContainText('★★★★★');
  facts.set('ratingShownInRecipes', true);
});

test('User: trang Gợi ý hiển thị chiến lược và danh sách món', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Recommendations' }).click();
  const t0 = performance.now();
  const strategy = page.getByText(/^Strategy:/);
  await expect(strategy).toBeVisible();
  timings.userRecommendations = ms(t0);
  facts.set('userRecommendations', {
    strategyText: (await strategy.textContent())?.trim(),
    items: await page.locator('article.recipe').count(),
  });
});

test('Ba tab tải lại cùng lúc: vẫn đăng nhập, không bị coi là dùng lại token', async () => {
  const tabs = [page, await open(userCtx), await open(userCtx)];
  await Promise.all(tabs.slice(1).map((t) => t.goto('/account')));
  await Promise.all(tabs.map((t) => expect(who(t)).toContainText(USER)));
  const refreshes: number[] = [];
  for (const t of tabs) t.on('response', (r) => { if (r.url().endsWith('/auth/refresh')) refreshes.push(r.status()); });
  await Promise.all(tabs.map((t) => t.reload()));
  await Promise.all(tabs.map((t) => expect(who(t)).toContainText(USER)));
  const state = fixture<{ sessionsByRevokeReason: Record<string, number> }>('state', USER);
  facts.set('threeTabsWithLocks', { refreshStatuses: [...refreshes].sort(), sessions: state.sessionsByRevokeReason });
  expect([...refreshes]).toEqual([200, 200, 200]);
  expect(state.sessionsByRevokeReason.refresh_reuse ?? 0).toBe(0);
  await tabs[1].close();
  await tabs[2].close();
});

test('Đối chứng: tắt Web Locks, ba tab tải lại cùng lúc', async ({ browser }) => {
  // Separate account so the main journey's session is not affected.
  // Register through the API of the UI's own origin, verify, then log in via the UI.
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'locks', { configurable: true, get: () => undefined });
  });
  const bucket = newIssues();
  const p = await open(ctx, bucket);
  await p.goto('/register');
  await p.locator('input[type=email]').fill(NOLOCK_USER);
  const pw = p.locator('input[autocomplete="new-password"]');
  await pw.nth(0).fill(NOLOCK_PW);
  await pw.nth(1).fill(NOLOCK_PW);
  await p.getByRole('button', { name: 'Register' }).click();
  await expect(p.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await p.goto(`/verify-email?token=${await verificationToken(NOLOCK_USER)}`);
  await p.getByLabel('Password you registered with').fill(NOLOCK_PW);
  await p.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(p.getByText('Your email has been verified')).toBeVisible();
  await loginUi(p, NOLOCK_USER, NOLOCK_PW);
  await expect(who(p)).toContainText(NOLOCK_USER);
  expect(await p.evaluate(() => 'locks' in navigator && navigator.locks !== undefined)).toBe(false);

  // Open the extra tabs one after another (each waits for its startup refresh),
  // so only the parallel reload below races.
  const tabs = [p];
  for (let i = 0; i < 2; i++) {
    const t = await open(ctx, bucket);
    await t.goto('/account');
    await expect(who(t)).toContainText(NOLOCK_USER);
    tabs.push(t);
  }
  const refreshes: number[] = [];
  for (const t of tabs) t.on('response', (r) => { if (r.url().endsWith('/auth/refresh')) refreshes.push(r.status()); });
  await Promise.all(tabs.map((t) => t.reload()));
  // Wait until every tab has settled into either state.
  await Promise.all(tabs.map((t) => expect(t.locator('header .who')).toContainText(/Signed in as|Sign in/)));
  const loggedIn = await Promise.all(tabs.map(async (t) => (await t.locator('header .who').textContent())?.includes(NOLOCK_USER) ?? false));
  const state = fixture<{ sessionsByRevokeReason: Record<string, number>; auditEventTypes: string[] }>('state', NOLOCK_USER);
  facts.set('threeTabsWithoutLocks', {
    refreshStatuses: [...refreshes].sort(), tabsStillLoggedIn: loggedIn.filter(Boolean).length,
    sessions: state.sessionsByRevokeReason,
    reuseAudited: state.auditEventTypes.includes('auth.refresh_reuse_detected'),
  });
  facts.set('issuesWithoutLocks', bucket);
  await ctx.close();
});

test('Admin: đăng nhập vào trang Quản trị, tìm User', async ({ browser }) => {
  // The three-tab tests above can use up the 30 refreshes/min of this IP. A 429
  // keeps the user's tab on its page (ch.79), so the /login check below needs a
  // new window (ch.83: one run failed on it).
  const wait = Number(process.env.UI_RATE_WAIT_MS ?? 61_000);
  test.setTimeout(120_000 + wait);
  await new Promise((resolve) => setTimeout(resolve, wait));
  adminPw = fixture<{ password: string }>('admin', ADMIN).password;
  const ctx = await browser.newContext();
  const a = await open(ctx);
  await loginUi(a, ADMIN, adminPw);
  await expect(a).toHaveURL(/\/admin$/);
  await expect(a.locator('.tile')).toHaveCount(11); // ch.42 added "Failed emails"
  facts.set('adminNav', await a.getByRole('navigation').getByRole('link').allTextContents());
  await a.getByPlaceholder('Search by email').fill(USER);
  await expect(a.locator('table.table tbody tr').first()).toContainText(USER);
  await shot(a, '07_admin');
  await a.getByRole('link', { name: USER }).click();
  await expect(a.getByRole('heading', { level: 1 })).toHaveText(USER);
  await expect(a.getByText('does not share their health data')).toBeVisible();

  // Reason is required: the browser blocks the empty form, no request is sent.
  let statusCalls = 0;
  a.on('request', (r) => { if (r.url().includes('/status')) statusCalls++; });
  await a.getByRole('button', { name: 'Disable account' }).click();
  await a.getByRole('button', { name: 'Confirm', exact: true }).click();
  expect(await a.getByPlaceholder(/Reason/).evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  expect(statusCalls).toBe(0);

  await a.getByPlaceholder(/Reason/).fill('UI test, chapter 37');
  let stepUpCalls = 0;
  a.on('response', (r) => { if (r.url().includes('/auth/step-up')) stepUpCalls++; });
  await a.getByRole('button', { name: 'Confirm', exact: true }).click();
  // Ch.46: the first admin change asks for the password again (403 step_up_required).
  const dialog = a.getByRole('dialog', { name: 'Confirm your password' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Your password').fill('not-the-admin-password');
  await dialog.getByRole('button', { name: 'Confirm password' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Your current password is incorrect.');
  await expect(a.locator('.card p').first()).not.toContainText('Disabled');
  await shot(a, '46_admin_step_up_prompt');
  await confirmStepUp(a, adminPw);
  await expect(a.locator('.card p').first()).toContainText('Disabled');
  facts.set('stepUpCallsBeforeDisable', stepUpCalls);
  await shot(a, '08_admin_user_disabled');

  // The user's open tab: next API call fails, refresh fails, the UI falls back to /login.
  const t0 = performance.now();
  await accountMenu(page, 'Account');
  await expect(page).toHaveURL(/\/login$/);
  timings.disabledUserToLogin = ms(t0);
  await loginUi(page, USER, userPw);
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('Incorrect email or password, or the account is locked.');
  facts.set('disabledLoginMessage', (await alert.textContent())?.trim());

  await a.getByRole('button', { name: 'Enable account' }).click();
  await a.getByPlaceholder(/Reason/).fill('UI test, chapter 37 done');
  await a.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(a.locator('.card p').first()).toContainText(/, Active, /);
  // Within the 5-minute window the second change needs no new prompt.
  await expect(a.getByRole('dialog')).toHaveCount(0);
  facts.set('stepUpCallsAfterEnable', stepUpCalls);
  expect(stepUpCalls).toBe(2); // one wrong, one right
  // Ch.148: the event is shown in words; its code is the cell's title.
  const events = a.locator('table.audit-table tbody td:nth-child(2)[title]');
  await expect(events.first()).toBeVisible();
  facts.set('adminAuditShown', [...new Set(await events.evaluateAll((cells) => cells.map((c) => c.getAttribute('title') ?? '')))].sort());
  await ctx.close();
});

test('Đổi mật khẩu: sai mật khẩu hiện tại báo lỗi; đúng thì về /login và mật khẩu cũ hết dùng được', async () => {
  await loginUi(page, USER, userPw);
  await expect(who(page)).toContainText(USER);
  await accountMenu(page, 'Account');
  const newPw = password(3);
  // Ch.43: the account page also has a "Delete account" form with a current-password field.
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Change password' }) });
  await form.locator('input[autocomplete="current-password"]').fill('not-my-password-1');
  await form.locator('input[autocomplete="new-password"]').fill(newPw);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('alert')).toHaveText('Your current password is incorrect.');

  await form.locator('input[autocomplete="current-password"]').fill(userPw);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('status')).toContainText('Your password has been changed'); // L15, ch.84
  facts.set('headerAfterPasswordChange', (await who(page).textContent())?.trim());
  facts.set('headerAfterPasswordChangeShowsEmail', (await who(page).textContent())?.includes(USER) ?? false);

  await loginUi(page, USER, userPw);
  await expect(page.getByRole('alert')).toBeVisible();
  facts.set('oldPasswordRejected', true);
  userPw = newPw;
  await loginUi(page, USER, userPw);
  await expect(who(page)).toContainText(USER);
});

test('Đăng xuất: cookie bị xóa, tải lại vẫn là khách vãng lai', async () => {
  await accountMenu(page, 'Sign out');
  await expect(who(page).getByRole('link', { name: 'Register' })).toBeVisible();
  const left = (await userCtx.cookies()).some((c) => c.name === 'frs_refresh');
  await page.reload();
  await expect(who(page).getByRole('link', { name: 'Register' })).toBeVisible();
  await page.goto('/meal-plans');
  await expect(page).toHaveURL(/\/login$/);
  const state = fixture<{ sessionsByRevokeReason: Record<string, number>; auditEventTypes: string[]; mealPlans: number }>('state', USER);
  facts.set('afterLogout', { cookieLeft: left, ...state });
  expect(left).toBe(false);
});
