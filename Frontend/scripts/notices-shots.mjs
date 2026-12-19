// Ch.133: screenshots of notices and announcements with fake API data (no Backend/ML): the bell,
// the Notifications page of an account (English and Vietnamese) and the administrators' page.
import { chromium } from '@playwright/test';
const BASE = process.env.WEB_BASE ?? 'http://localhost:5199';
const OUT = process.argv[2];
const at = (d, h) => `2026-12-${d}T0${h}:00:00.000Z`;
const ANN = {
  id: 'a1', titleEn: 'Maintenance on Sunday morning', bodyEn: 'The site may be slow between 6 and 8 a.m. on Sunday. Saved meal plans are not affected.',
  titleVi: 'Bảo trì sáng Chủ nhật', bodyVi: 'Trang có thể chậm từ 6 đến 8 giờ sáng Chủ nhật. Thực đơn đã lưu không bị ảnh hưởng.',
  createdAt: at(20, 7), expiresAt: at(22, 7), read: false,
};
const notice = (id, kind, extra) => ({
  id, kind, refId: `r${id}`, createdAt: at(20, 9), read: false, recipeId: null, title: null, outcome: null, recipeHidden: false, ...extra,
});
const LIST = {
  announcements: [ANN], page: 1, limit: 20, total: 4, unread: 3,
  items: [
    notice('1', 'support_answered', { title: 'Sodium on day 2 looks high' }),
    notice('2', 'report_closed', { recipeId: 12, title: 'Creamy Chicken Soup', outcome: 'resolved', recipeHidden: true }),
    notice('3', 'report_closed', { recipeId: 13, title: 'Banana Oat Muffins', outcome: 'dismissed', createdAt: at(19, 8) }),
    notice('4', 'support_closed', { title: 'Cannot change my password', read: true, createdAt: at(18, 8) }),
  ],
};
const ADMIN = {
  page: 1, limit: 20, total: 3, active: 1, maxActive: 5,
  items: [
    { ...ANN, withdrawnAt: null, state: 'active' },
    { ...ANN, id: 'a2', titleEn: 'New recipe photos', createdAt: at(15, 8), expiresAt: at(18, 8), withdrawnAt: null, state: 'expired' },
    { ...ANN, id: 'a3', titleEn: 'Sign-in problems fixed', createdAt: at(12, 8), expiresAt: at(19, 8), withdrawnAt: at(13, 8), state: 'withdrawn' },
  ],
};
const browser = await chromium.launch();
for (const [w, h] of [[1280, 1100], [390, 1900]]) {
  for (const [role, lang] of [['user', 'en'], ['user', 'vi'], ['admin', 'en']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    if (lang === 'vi') await ctx.addInitScript(() => localStorage.setItem('frs_lang', 'vi'));
    await ctx.route((u) => u.pathname.startsWith('/api/'), (route) => {
      const url = new URL(route.request().url()).pathname;
      const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
      if (url.endsWith('/auth/refresh')) {
        return json({ accessToken: 'fake', tokenType: 'Bearer', expiresIn: 900, expiresAt: '2099-01-01T00:00:00.000Z', user: { email: 'demo.user@example.test', role } });
      }
      if (url.endsWith('/notifications/unread')) return json({ unread: 3 });
      if (url.endsWith('/notifications/read')) return json({ unread: 0 });
      if (url.endsWith('/notifications')) return json(LIST);
      if (url.endsWith('/admin/announcements')) return json(ADMIN);
      return json({});
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const name = role === 'admin' ? 'admin_announcements' : `notifications_${lang}`;
    if (role === 'user') {
      if (lang === 'en') {
        await page.goto(`${BASE}/account`);
        await page.locator('.bell-count').waitFor();
        await page.locator('header').first().screenshot({ path: `${OUT}/ch133_bell_${w}.png` });
      }
      await page.goto(`${BASE}/notifications`);
      await page.locator('[data-notice]').first().waitFor();
    } else {
      await page.goto(`${BASE}/admin/announcements`);
      await page.locator('[data-admin-announcement]').first().waitFor();
    }
    await page.screenshot({ path: `${OUT}/ch133_${name}_${w}.png`, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    console.log(JSON.stringify({ w, role, lang, overflow, errors }));
    await ctx.close();
  }
}
await browser.close();
