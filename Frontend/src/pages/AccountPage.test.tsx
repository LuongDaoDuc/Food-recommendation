import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  authApi: {
    me: async () => ({ id: 'u', email: 'a@example.com', role: 'user', emailVerified: true }),
    sessions: async () => ({ items: [] }),
  },
}));
import { AccountPage } from './AccountPage';

afterEach(cleanup);

/** The list of rated recipes is on /recipes/rated since ch.124 (MyRecipesPage.test.tsx). */
describe('AccountPage', () => {
  it('links to the recipe lists of the account', () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><AccountPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    const to = (name: string) => screen.getByRole('link', { name }).getAttribute('href');
    expect(to('Rated recipes')).toBe('/recipes/rated');
    expect(to('Saved recipes')).toBe('/recipes/saved');
    expect(to('Recipes not suggested')).toBe('/recipes/not-suggested');
  });
});
