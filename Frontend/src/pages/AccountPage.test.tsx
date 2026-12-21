import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const who = vi.hoisted(() => ({ role: 'user', premiumUntil: null as string | null }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  authApi: {
    me: async () => ({ id: 'u', email: 'a@example.com', role: who.role, emailVerified: true }),
    sessions: async () => ({ items: [] }),
  },
  // Ch.158: Free, or Premium until who.premiumUntil.
  subscriptionApi: {
    plans: async () => ({ plans: [] }),
    mine: async () => ({
      tier: who.premiumUntil ? 'premium' : 'free', usedThisMonth: 0, remaining: 4, freeMonthlyPlans: 4, resetsOn: '2027-01-01',
      current: who.premiumUntil ? { id: 's', planCode: 'premium_month', priceVnd: 49000, startsAt: '2026-12-01T00:00:00Z', endsAt: who.premiumUntil, cancelledAt: null, refundedAt: null } : null,
      history: who.premiumUntil ? [{ id: 's', planCode: 'premium_month', priceVnd: 49000, startsAt: '2026-12-01T00:00:00Z', endsAt: who.premiumUntil, cancelledAt: null, refundedAt: null }] : [],
      plans: [], paymentsOpen: false, freeMaxPlanDays: 7, premiumMaxPlanDays: 14, yearMaxPlanDays: 28, maxPlanDays: 14, freePlansAvoided: 2, premiumPlansAvoided: 5,
    }),
  },
}));
import { AccountPage } from './AccountPage';

afterEach(() => {
  cleanup();
  who.role = 'user';
  who.premiumUntil = null;
});
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><AccountPage /></MemoryRouter>
  </QueryClientProvider>,
);

/** The list of rated recipes is on /recipes/rated since ch.124 (MyRecipesPage.test.tsx). */
describe('AccountPage', () => {
  it('links to the recipe lists of the account', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><AccountPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    const to = (name: string) => screen.getByRole('link', { name }).getAttribute('href');
    await screen.findByRole('link', { name: 'Rated recipes' });
    expect(to('Rated recipes')).toBe('/recipes/rated');
    expect(to('Saved recipes')).toBe('/recipes/saved');
    expect(to('Recipes not suggested')).toBe('/recipes/not-suggested');
  });

  it('puts what the account does in the app first and security last (ch.139)', async () => {
    show();
    await screen.findByRole('heading', { name: 'Delete account' });
    const order = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(order.indexOf('Your recipes')).toBeLessThan(order.indexOf('Change password'));
    expect(order.at(-1)).toBe('Delete account');
  });

  it('gives an Admin only the summary and the security group', async () => {
    who.role = 'admin';
    show();
    await screen.findByRole('heading', { name: 'Change password' });
    expect(screen.getByRole('heading', { name: 'Signed-in devices' })).toBeTruthy();
    for (const name of ['Your recipes', 'Delete account', 'Service plan']) expect(screen.queryByRole('heading', { name })).toBeNull();
  });

  it('ch.158: says before deleting that Premium ends with the account and is not refunded', async () => {
    who.premiumUntil = new Date(Date.now() + 20 * 86_400_000).toISOString();
    show();
    const warning = await screen.findByText(/Deleting the account ends it at once and does not refund it/);
    expect(warning.closest('[data-delete-premium]')).toBeTruthy();
    cleanup();
    who.premiumUntil = null;
    show();
    await screen.findByRole('heading', { name: 'Delete account' });
    expect(document.querySelector('[data-delete-premium]')).toBeNull();
  });
});
