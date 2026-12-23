import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({ revenueOverview: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return { ...real, adminApi: { ...real.adminApi, ...admin } };
});

import type { RevenueOverview, RevenueOverviewDay } from './api/endpoints';
import { setLang } from './i18n';
import { AdminRevenuePage, buckets, groupingFor, revenueFileName, revenueSheets } from './pages/AdminRevenue';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

const dayAt = (offset: number) => new Date(Date.UTC(2026, 11, 20 + offset)).toISOString().slice(0, 10);
const zeroDay = (day: string): RevenueOverviewDay => ({
  day, premiumPaidVnd: 0, premiumRefundedVnd: 0, premiumNetVnd: 0, payments: 0, sponsorClicks: 0, commissionVnd: 0, totalVnd: 0,
});

function overview(days: number): RevenueOverview {
  const list = Array.from({ length: days }, (_, i) => zeroDay(dayAt(i - days + 1)));
  list[days - 1] = { ...list[days - 1], premiumPaidVnd: 49000, premiumNetVnd: 49000, payments: 1, sponsorClicks: 3, commissionVnd: 3000, totalVnd: 52000 };
  if (days > 1) list[days - 2] = { ...list[days - 2], premiumRefundedVnd: 490000, premiumNetVnd: -490000, totalVnd: -490000 };
  return {
    from: list[0].day, to: list[days - 1].day, timeZone: 'Asia/Ho_Chi_Minh',
    premium: {
      from: list[0].day, to: list[days - 1].day, paidVnd: 49000, refundedVnd: 490000, netVnd: -441000, discountVnd: 0,
      paidCount: 1, refundedCount: 1, failedCount: 0, pendingCount: 0, sandbox: true,
      byPlan: [{ planCode: 'premium_month', payments: 1, paidVnd: 49000 }, { planCode: 'premium_year', payments: 0, paidVnd: 0 }],
      days: list.map((d) => ({ day: d.day, paidVnd: d.premiumPaidVnd, refundedVnd: d.premiumRefundedVnd, payments: d.payments })),
    },
    sponsorViews: 12, sponsorClicks: 3, commissionVnd: 3000, totalVnd: -438000, days: list,
    campaigns: [{ campaignId: 'c1', campaignName: 'Dairy sample campaign', sponsorName: 'Sample Dairy Co.', clickRateVnd: 1000, views: 12, clicks: 3, commissionVnd: 3000 }],
    transactions: [
      { txnRef: 'T1', planCode: 'premium_month', status: 'paid', listPriceVnd: 49000, discountPercent: 0, discountCode: null, amountVnd: 49000, paidAt: '2026-12-20T03:00:00.000Z', refundedAt: null, refundAmountVnd: null },
      { txnRef: '=1+1', planCode: 'premium_year', status: 'refunded', listPriceVnd: 490000, discountPercent: 0, discountCode: null, amountVnd: 490000, paidAt: '2026-12-01T03:00:00.000Z', refundedAt: '2026-12-19T03:00:00.000Z', refundAmountVnd: 367000 },
    ],
    transactionCount: 2,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><AdminRevenuePage /></MemoryRouter></QueryClientProvider>);
}

describe('chapter 143: revenue page', () => {
  it('groups days by day, week or month depending on the period', () => {
    expect([7, 30, 90, 365].map(groupingFor)).toEqual(['day', 'day', 'week', 'month']);
    const days = overview(90).days;
    const weeks = buckets(days, 'week');
    expect(weeks).toHaveLength(13);
    expect(weeks.at(-1)).toMatchObject({ from: dayAt(-6), to: dayAt(0), premiumNetVnd: -441000, commissionVnd: 3000, totalVnd: -438000 });
    expect(weeks[0].to).toBe(days[5].day); // the first week is the shorter one
    expect(weeks.reduce((n, w) => n + w.totalVnd, 0)).toBe(-438000);
    const months = buckets(overview(365).days, 'month');
    expect(months.map((m) => m.from.slice(0, 7))).toHaveLength(13);
    expect(months.at(-1)).toMatchObject({ from: '2026-12-01', to: '2026-12-20', totalVnd: -438000 });
  });

  it('shows the three totals, two bars per day and the campaign table, and asks for another period', async () => {
    admin.revenueOverview.mockImplementation(async (days: number) => overview(days));
    renderPage();
    await waitFor(() => expect(document.querySelectorAll('[data-revenue-totals] strong')).toHaveLength(3));
    expect(admin.revenueOverview).toHaveBeenCalledWith(30);
    expect([...document.querySelectorAll('[data-revenue-totals] strong')].map((e) => e.textContent))
      .toEqual(['-441,000 VND', '3,000 VND', '-438,000 VND']);
    expect(document.querySelectorAll('.revenue-chart[data-series="premium"] .activity-hit')).toHaveLength(30);
    expect(document.querySelectorAll('.revenue-bar-premium')).toHaveLength(2);
    expect(document.querySelectorAll('.revenue-bar-commission')).toHaveLength(1);
    expect(screen.getByText('Dairy sample campaign')).toBeTruthy();
    expect(screen.getByText(/VNPay test environment/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '90 days' }));
    await waitFor(() => expect(admin.revenueOverview).toHaveBeenCalledWith(90));
    await waitFor(() => expect(document.querySelectorAll('.revenue-chart[data-series="premium"] .activity-hit')).toHaveLength(13));
    expect(screen.getByText(/One pair of bars per week/)).toBeTruthy();
  });

  it('reads out a period on hover', async () => {
    admin.revenueOverview.mockResolvedValue(overview(7));
    renderPage();
    await waitFor(() => expect(document.querySelectorAll('.revenue-chart[data-series="premium"] .activity-hit')).toHaveLength(7));
    fireEvent.mouseEnter(document.querySelectorAll('.revenue-chart[data-series="premium"] .activity-hit')[6].parentElement!);
    expect(document.querySelector('[data-revenue-readout]')?.textContent)
      .toBe('20 Dec 2026: subscription revenue 49,000 VND, commission 3,000 VND, together 52,000 VND.');
  });

  it('builds an Excel workbook with five sheets, without accounts, in the page language', () => {
    const data = overview(7);
    const sheets = revenueSheets(data);
    expect(sheets.map((s) => s.name)).toEqual(['Summary', 'By day', 'By plan', 'Campaigns', 'Payments']);
    expect(sheets[1].rows).toHaveLength(7);
    expect(sheets[4].rows[0]).toEqual(['T1', 'Premium, 1 month', 'Paid', 49000, 0, null, 49000, '2026-12-20 10:00', null, null]);
    expect(sheets[4].rows[1].at(-1)).toBe(367000); // ch.170: what went back, which may be a part of what was paid
    expect(JSON.stringify(sheets)).not.toMatch(/@/);
    expect(revenueFileName(data)).toBe('revenue_2026-12-14_2026-12-20.xlsx');
    act(() => setLang('vi'));
    const vi = revenueSheets(data);
    // The Vietnamese text itself stays in src/locales/vi.ts only (ui_language_audit).
    expect(vi.map((s) => s.name)).not.toContain('Summary');
    expect(vi[4].header).not.toContain('Transaction reference');
    expect(vi[4].rows[0][1]).not.toBe('Premium, 1 month');
  });
});
