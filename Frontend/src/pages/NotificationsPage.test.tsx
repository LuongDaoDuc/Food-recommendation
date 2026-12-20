import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ list: vi.fn(), unread: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  notificationApi: api,
}));

import type { AppNotification } from '../api/endpoints';
import { setLang } from '../i18n';
import { NotificationBell } from '../notificationBell';
import { NotificationsPage, noticeText } from './NotificationsPage';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

const AT = '2026-12-20T08:00:00.000Z';
const notice = (over: Partial<AppNotification>): AppNotification => ({
  id: 'n1', kind: 'report_closed', refId: 'r1', createdAt: AT, read: false, recipeId: 42, title: 'Soup',
  outcome: 'resolved', recipeHidden: false, endsAt: null, ...over,
});
const announcement = {
  id: 'a1', titleEn: 'Maintenance', bodyEn: 'Down at 9', titleVi: 'Bảo trì', bodyVi: 'Tạm dừng lúc 9 giờ',
  createdAt: AT, expiresAt: '2026-12-23T08:00:00.000Z', read: false,
};

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/notifications']}>
        <Routes><Route path="/notifications" element={node} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('chapter 133: notifications', () => {
  it('each kind of notice says what happened and links to it', () => {
    expect(noticeText(notice({})).text).toBe('Your report about Soup was handled.');
    expect(noticeText(notice({ recipeHidden: true })).text).toBe('Your report about Soup was handled. The recipe is now hidden.');
    expect(noticeText(notice({ outcome: 'dismissed' })).text).toBe('Your report about Soup was checked. No problem was found.');
    expect(noticeText(notice({})).link).toBe('/reports');
    const answered = noticeText(notice({ kind: 'support_answered', refId: 't1', title: 'Plan too salty', recipeId: null, outcome: null }));
    expect(answered).toMatchObject({ text: 'Your question “Plan too salty” has an answer.', link: '/support/t1' });
    expect(noticeText(notice({ kind: 'support_closed', title: 'X' })).text).toBe('Your question “X” was closed by an administrator.');
  });

  it('ch.144: Premium ending says when, and links to adding a period', () => {
    const ending = noticeText(notice({ kind: 'premium_ending', title: null, recipeId: null, outcome: null, endsAt: '2026-12-27T08:00:00.000Z' }));
    expect(ending.text).toMatch(/^Your Premium ends on .+2026.*\. It does not renew by itself\.$/);
    expect(ending.link).toBe('/account#service-plan');
    expect(noticeText(notice({ kind: 'premium_ending', endsAt: null })).text).toBe('Your Premium ends soon. It does not renew by itself.');
  });

  it('opening the page marks what it shows as read, keeps the New mark for this visit, and shows the announcement in Vietnamese', async () => {
    act(() => setLang('vi'));
    api.list.mockResolvedValue({
      announcements: [announcement], items: [notice({}), notice({ id: 'n2', read: true })], page: 1, limit: 20, total: 2, unread: 2,
    });
    api.markRead.mockResolvedValue({ unread: 0 });
    renderWith(<NotificationsPage />);
    expect(await screen.findByText('Bảo trì')).toBeTruthy();
    expect(screen.getByText('Tạm dừng lúc 9 giờ')).toBeTruthy();
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith({ notificationIds: ['n1'], announcementIds: ['a1'] }));
    expect(document.querySelector('[data-notice="n1"]')!.className).toContain('unread');
    expect(document.querySelector('[data-notice="n2"]')!.className).not.toContain('unread');
  });

  it('nothing unread: nothing is marked', async () => {
    api.list.mockResolvedValue({ announcements: [], items: [notice({ read: true })], page: 1, limit: 20, total: 1, unread: 0 });
    renderWith(<NotificationsPage />);
    expect(await screen.findByText('Your report about Soup was handled.')).toBeTruthy();
    expect(api.markRead).not.toHaveBeenCalled();
  });

  it('the bell names the unread count for screen readers', async () => {
    api.unread.mockResolvedValue({ unread: 3 });
    renderWith(<NotificationBell />);
    expect(await screen.findByRole('link', { name: 'Notifications, 3 unread' })).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
  });
});
