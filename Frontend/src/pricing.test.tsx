import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MySubscription, PlansOverview } from './api/endpoints';

const auth = vi.hoisted(() => ({ value: { role: 'anonymous' } as Record<string, unknown> }));
vi.mock('./auth/AuthProvider', () => ({ useAuth: () => auth.value }));
const mine = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('./api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/endpoints')>()),
  subscriptionApi: { plans: vi.fn(), mine: async () => mine.value, cancel: vi.fn() },
}));
import { PriceCards, yearSaving } from './pricing';

const PLANS: PlansOverview = {
  freeMonthlyPlans: 8, paymentsOpen: true,
  plans: [{ code: 'premium_month', months: 1, priceVnd: 49000 }, { code: 'premium_year', months: 12, priceVnd: 490000 }],
};
const sub = (tier: 'free' | 'premium'): MySubscription => ({
  ...PLANS, tier, current: null, usedThisMonth: 3, remaining: tier === 'free' ? 5 : null, resetsOn: '2027-01-01',
  history: tier === 'premium' ? [{
    id: 'p', planCode: 'premium_month', priceVnd: 49000, startsAt: '2026-12-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z',
    cancelledAt: null, refundedAt: null,
  }] : [],
});
const show = (data: PlansOverview = PLANS) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><PriceCards data={data} /></MemoryRouter>
  </QueryClientProvider>);
const card = (plan: string) => document.querySelector(`[data-price-plan="${plan}"]`) as HTMLElement;

afterEach(() => {
  cleanup();
  auth.value = { role: 'anonymous' };
  mine.value = null;
});

describe('Plans and prices (ch.140)', () => {
  it('works out the saving of the 12-month plan from the prices, and none when it is not cheaper', () => {
    expect(yearSaving(PLANS.plans)).toBe(16); // 490,000 against 12 × 49,000 = 588,000
    expect(yearSaving([PLANS.plans[0], { code: 'premium_year', months: 12, priceVnd: 588000 }])).toBeNull();
    expect(yearSaving([PLANS.plans[0]])).toBeNull();
  });

  it('shows Free and both Premium plans with prices from the API; a visitor is asked to create an account', () => {
    show();
    expect(card('free').textContent).toContain('0 VND');
    expect(card('free').textContent).toContain('8 meal plans a month');
    expect(card('premium_month').textContent).toContain('49,000 VND');
    expect(card('premium_year').textContent).toContain('Save 16%');
    expect(card('premium_year').textContent).toContain('About 40,833 VND a month');
    expect(screen.getAllByRole('link', { name: 'Create account' }).every((a) => a.getAttribute('href') === '/register')).toBe(true);
  });

  it('a Free account sees its plan and an Upgrade button to the Account page', async () => {
    auth.value = { role: 'user' };
    mine.value = sub('free');
    show();
    expect(await screen.findByText('Your plan')).toBeTruthy();
    const upgrade = screen.getAllByRole('link', { name: 'Upgrade to Premium' });
    expect(upgrade.map((a) => a.getAttribute('href'))).toEqual(['/account#service-plan', '/account#service-plan']);
  });

  it('a Premium account sees until when, and can add a period', async () => {
    auth.value = { role: 'user' };
    mine.value = sub('premium');
    show();
    expect((await screen.findAllByText(/You have Premium until/)).length).toBe(2);
    expect(screen.queryByRole('link', { name: 'Upgrade to Premium' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Add a Premium period' }).length).toBe(2);
  });

  it('says so when payment is not set up on the server', async () => {
    auth.value = { role: 'user' };
    mine.value = sub('free');
    show({ ...PLANS, paymentsOpen: false });
    expect((await screen.findAllByText(/payment is not set up/)).length).toBe(2);
    expect(screen.queryByRole('link', { name: 'Upgrade to Premium' })).toBeNull();
  });
});
