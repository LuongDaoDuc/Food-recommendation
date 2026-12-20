import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({ activity: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return { ...real, adminApi: { ...real.adminApi, ...admin } };
});

import type { ActivityOverview } from './api/endpoints';
import { setLang } from './i18n';
import { activityCsv, AdminActivityPage, MEASURES } from './pages/AdminActivity';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

const row = (day: string, n = 0) => ({ day, registrations: n, returningAccounts: 0, accountPlans: 2 * n, guestSessions: 3, guestPlans: 1 });
function overview(days: number): ActivityOverview {
  const series = Array.from({ length: days }, (_, i) => row(new Date(Date.UTC(2026, 11, 21 - days + i)).toISOString().slice(0, 10), i === days - 1 ? 4 : 0));
  return { timeZone: 'Asia/Ho_Chi_Minh', from: series[0].day, to: series[days - 1].day, guestCountsSince: '2026-12-20', loginHistoryDays: 180, series };
}
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><AdminActivityPage /></MemoryRouter></QueryClientProvider>);
}

describe('chapter 135: activity over time (A6)', () => {
  it('shows one chart per count with its total, and asks for another range', async () => {
    admin.activity.mockImplementation(async (days: number) => overview(days));
    renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Activity over time' });
    await waitFor(() => expect(document.querySelectorAll('[data-activity]')).toHaveLength(MEASURES.length));
    expect(admin.activity).toHaveBeenCalledWith(30);
    expect(document.querySelector('[data-activity="guestSessions"] .activity-total strong')?.textContent).toBe('90');
    expect(document.querySelector('[data-activity="registrations"] .activity-total strong')?.textContent).toBe('4');
    expect(document.querySelectorAll('[data-activity="guestSessions"] .activity-bar')).toHaveLength(30);
    expect(screen.getByText(/Guests are counted from/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => expect(admin.activity).toHaveBeenCalledWith(7));
    await waitFor(() => expect(document.querySelectorAll('[data-activity-table] tbody tr')).toHaveLength(7));
    expect(screen.getByRole('button', { name: '7 days' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the day and count of a bar on hover', async () => {
    admin.activity.mockResolvedValue(overview(7));
    renderPage();
    await waitFor(() => expect(document.querySelectorAll('[data-activity="registrations"] .activity-hit')).toHaveLength(7));
    fireEvent.mouseEnter(document.querySelectorAll('[data-activity="registrations"] .activity-hit')[6].parentElement!);
    expect(document.querySelector('[data-activity="registrations"] .activity-readout')?.textContent).toBe('20 Dec: 4');
    // The hover is shared: every chart shows the same day.
    expect(document.querySelector('[data-activity="guestPlans"] .activity-readout')?.textContent).toBe('20 Dec: 1');
  });

  it('says when no guest has been counted yet', async () => {
    admin.activity.mockResolvedValue({ ...overview(7), guestCountsSince: null });
    renderPage();
    expect(await screen.findByText(/No guest has been counted yet/)).toBeTruthy();
  });

  it('downloads dates and whole numbers only, with headers in the page language', () => {
    const csv = activityCsv(overview(7));
    const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toBe('"Day","New accounts","Returning accounts","Account meal plans","New guest trials","Guest meal plans"');
    expect(lines).toHaveLength(8);
    expect(lines[7]).toBe('2026-12-20,4,0,8,3,1');
    expect(lines.slice(1).every((line) => /^\d{4}-\d{2}-\d{2}(,\d+){5}$/.test(line))).toBe(true);
  });
});
