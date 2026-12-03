import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipeRating } from '../api/endpoints';

const api = vi.hoisted(() => ({ myRatings: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  recipeApi: api,
  authApi: {
    me: async () => ({ id: 'u', email: 'a@example.com', role: 'user', emailVerified: true }),
    sessions: async () => ({ items: [] }),
  },
}));
import { AccountPage } from './AccountPage';

afterEach(cleanup);

function renderWith(count: number, url = '/account') {
  const ratings: RecipeRating[] = Array.from({ length: count }, (_, i) => ({
    recipeId: i + 1, rating: 4, updatedAt: '2026-11-30T00:00:00.000Z',
    recipeName: `Dish ${i + 1}`, category: 'soup', calories: 100,
  }));
  // Like the API: 20 per page, any page past the end is empty. The old API ignored the page (latest 200).
  api.myRatings.mockReset().mockImplementation(async (arg: unknown) => {
    if (typeof arg !== 'number') return { items: ratings.slice(0, 200) };
    return { items: ratings.slice((arg - 1) * 20, arg * 20), page: arg, limit: 20, total: count };
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}><AccountPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AccountPage rating pages (ch.68)', () => {
  it('opens the page in the address and reaches ratings past the latest 200', async () => {
    renderWith(205, '/account?page=10');
    expect(await screen.findByText('Dish 200')).toBeTruthy();
    expect(screen.getByText('Page 10 / 11')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Dish 205')).toBeTruthy();
    expect(screen.queryByText('Dish 200')).toBeNull();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Dish 200')).toBeTruthy();
  });

  it('shows the last page for a page past the end', async () => {
    renderWith(21, '/account?page=9');
    expect(await screen.findByText('Dish 21')).toBeTruthy();
    expect(screen.getByText('Page 2 / 2')).toBeTruthy();
  });

  it('shows no page buttons for 20 ratings or fewer, and says when there are none', async () => {
    renderWith(20);
    expect(await screen.findByText('Dish 20')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Rating pages' })).toBeNull();
    cleanup();
    renderWith(0);
    expect(await screen.findByText('None yet. Rate recipes on a recipe page.')).toBeTruthy();
  });
});
