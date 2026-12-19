// Ch.132: screenshots of help and support with fake API data (no Backend/ML): the guest form, an
// account's conversation, the admin inbox and one guest question being answered.
import { chromium } from '@playwright/test';
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';
const OUT = process.argv[2];
const at = (h) => `2026-12-20T0${h}:00:00.000Z`;
const ticket = (id, subject, extra = {}) => ({
  id, subject, category: 'meal_plans', status: 'open', closedBy: null, messageCount: 1, createdAt: at(8), updatedAt: at(8),
  answerByEmail: false, asker: 'account', language: 'en',
  messages: [{ author: 'person', body: 'My plan has 2,400 mg of sodium on day 2.\nIs that within the target?', createdAt: at(8) }],
  ...extra,
});
const ANSWERED = ticket('t1', 'Sodium on day 2 looks high', {
  status: 'answered', messageCount: 2, updatedAt: at(9),
  messages: [
    { author: 'person', body: 'My plan has 2,400 mg of sodium on day 2.\nIs that within the target?', createdAt: at(8) },
    { author: 'admin', body: 'The target for you is below 2,000 mg. Use “Swap dish” on the soup: the new dish keeps the day on target.', createdAt: at(9) },
  ],
});
const MINE = { page: 1, limit: 20, total: 2, open: 1, maxOpen: 3, items: [ANSWERED, ticket('t2', 'Cannot change my password', { category: 'account', status: 'closed', closedBy: 'person' })] };
const GUEST_Q = ticket('g1', 'Can I keep my trial plan?', {
  asker: 'guest', language: 'vi', answerByEmail: true, category: 'other',
  messages: [{ author: 'person', body: 'Thực đơn dùng thử có giữ lại khi tôi tạo tài khoản không?', createdAt: at(7) }],
});
const QUEUE = { page: 1, limit: 20, total: 2, open: 2, items: [GUEST_Q, ticket('t3', 'Sodium on day 2 looks high')] };
const browser = await chromium.launch();
for (const [w, h] of [[1280, 1300], [390, 2200]]) {
  for (const role of ['guest', 'user', 'admin']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    if (role === 'guest') await ctx.addInitScript(() => localStorage.setItem('frs_guest_token', 'g'.repeat(43)));
    await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
      const url = new URL(route.request().url()).pathname;
      const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
      if (url.endsWith('/auth/refresh')) {
        if (role === 'guest') return json({ error: { code: 'refresh_invalid', message: 'x' } }, 401);
        return json({ accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role } });
      }
      if (url.endsWith('/guest/session')) return json({ expiresAt: '2099-01-01T00:00:00.000Z', mealPlans: 0 });
      if (url.endsWith('/support') && role === 'guest') return json({ page: 1, limit: 20, total: 0, open: 0, maxOpen: 3, items: [] });
      if (url.endsWith('/support')) return json(MINE);
      if (url.endsWith('/support/t1')) return json(ANSWERED);
      if (url.endsWith('/admin/support')) return json(QUEUE);
      if (url.endsWith('/admin/support/g1')) return json(GUEST_Q);
      return json({});
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (role === 'guest') {
      await page.goto(`${BASE}/support`);
      await page.getByLabel('Email for the answer').waitFor();
      await page.screenshot({ path: `${OUT}/ch132_guest_form_${w}.png`, fullPage: true });
    } else if (role === 'user') {
      await page.goto(`${BASE}/support`);
      await page.locator('[data-support]').first().waitFor();
      await page.screenshot({ path: `${OUT}/ch132_my_questions_${w}.png`, fullPage: true });
      await page.goto(`${BASE}/support/t1`);
      await page.getByText('Administrator').waitFor();
      await page.screenshot({ path: `${OUT}/ch132_thread_${w}.png`, fullPage: true });
    } else {
      await page.goto(`${BASE}/admin/support`);
      await page.locator('[data-admin-support]').first().waitFor();
      await page.screenshot({ path: `${OUT}/ch132_admin_inbox_${w}.png`, fullPage: true });
      await page.goto(`${BASE}/admin/support/g1`);
      await page.getByRole('button', { name: 'Send answer by email' }).waitFor();
      await page.screenshot({ path: `${OUT}/ch132_admin_answer_${w}.png`, fullPage: true });
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    console.log(JSON.stringify({ w, role, overflow, errors }));
    await ctx.close();
  }
}
await browser.close();
