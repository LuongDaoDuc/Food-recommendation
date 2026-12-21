import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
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
import { PriceCards, yearFreeMonths, yearSaving } from './pricing';

const PLANS: PlansOverview = {
  freeMonthlyPlans: 4, freeMaxPlanDays: 7, premiumMaxPlanDays: 14, yearMaxPlanDays: 28, freePlansAvoided: 2, premiumPlansAvoided: 5, paymentsOpen: true,
  plans: [{ code: 'premium_month', months: 1, priceVnd: 49000 }, { code: 'premium_year', months: 12, priceVnd: 490000 }],
};
const sub = (tier: 'free' | 'premium'): MySubscription => ({
  ...PLANS, tier, maxPlanDays: tier === 'free' ? 7 : 14, current: null, usedThisMonth: 3, remaining: tier === 'free' ? 1 : null, resetsOn: '2027-01-01',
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
    // Ch.164: whole months saved, from the prices.
    expect(yearFreeMonths(PLANS.plans)).toBe(2);
    expect(yearFreeMonths([PLANS.plans[0], { code: 'premium_year', months: 12, priceVnd: 550000 }])).toBe(0);
  });

  it('shows Free and both Premium plans with prices from the API; a visitor is asked to create an account', () => {
    show();
    // Ch.142 (user request): the Free card says "Free", not "0 VND", and invites to try.
    expect(card('free').querySelector('.price')?.textContent).toBe('Free');
    expect(card('free').textContent).not.toContain('0 VND');
    expect(card('free').textContent).toContain('4 meal plans a month, up to 7 days each');
    expect(card('premium_month').textContent).toContain('49,000 VND');
    expect(card('premium_year').textContent).toContain('2 months free');
    expect(card('premium_year').textContent).toContain('12 monthly payments cost 588,000 VND');
    expect(card('premium_year').textContent).toContain('Deeper coupons on the Offers page');
    expect(card('premium_month').textContent).not.toContain('Deeper coupons');
    expect(card('premium_month').textContent).toContain('Meal plans with no sponsored products');
    expect(card('premium_year').textContent).toContain('About 40,833 VND a month');
    expect(within(card('free')).getByRole('link', { name: 'Create a free account' }).getAttribute('href')).toBe('/register');
    expect(screen.getAllByRole('link', { name: 'Create account' }).map((a) => a.getAttribute('href')))
      .toEqual(['/register?next=premium', '/register?next=premium']);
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

  it('ch.164: the cards say the percent off from the running campaigns, and no number when there is none', () => {
    show({ ...PLANS, monthOfferPercent: 5, yearOfferPercent: 20 });
    expect(card('premium_month').textContent).toContain('Up to 5% off products from sponsors');
    expect(card('premium_year').textContent).toContain('Up to 20% off products from sponsors');
    cleanup();
    show({ ...PLANS, monthOfferPercent: null, yearOfferPercent: null });
    expect(card('premium_month').textContent).not.toContain('% off');
    expect(card('premium_year').textContent).not.toContain('% off');
  });

  it('ch.145: the Premium card lists its perks with numbers from the API', () => {
    show({ ...PLANS, freeMonthlyPlans: 3, freeMaxPlanDays: 6, premiumMaxPlanDays: 12, yearMaxPlanDays: 21, premiumPlansAvoided: 4 });
    expect(card('free').textContent).toContain('3 meal plans a month, up to 6 days each');
    const premium = card('premium_month').textContent ?? '';
    expect(premium).toContain('Up to 12 days, no monthly limit');
    expect(premium).toContain('New plans avoid the dishes of your 4 latest plans');
    expect(premium).toContain('An Offers page with coupons from sponsors');
    expect(premium).toContain('Your questions to support are answered first');
    expect(premium).not.toContain('14');
    // Ch.166: long meal plans are on the 12-month card only.
    expect(card('premium_year').textContent).toContain('Long meal plans: up to 21 days (3 weeks) in one plan, not 12');
    expect(premium).not.toContain('Long meal plans');
  });
});
