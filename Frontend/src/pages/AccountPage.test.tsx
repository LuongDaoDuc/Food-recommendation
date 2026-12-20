import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const who = vi.hoisted(() => ({ role: 'user' }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  authApi: {
    me: async () => ({ id: 'u', email: 'a@example.com', role: who.role, emailVerified: true }),
    sessions: async () => ({ items: [] }),
  },
}));
import { AccountPage } from './AccountPage';

afterEach(() => {
  cleanup();
  who.role = 'user';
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
});
