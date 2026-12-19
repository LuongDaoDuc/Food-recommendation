import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyRecipeItem, RecipeRating } from '../api/endpoints';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: 'user' }) }));
const api = vi.hoisted(() => ({ myRatings: vi.fn(), list: vi.fn(), unmark: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  recipeApi: { myRatings: api.myRatings },
  myRecipesApi: { list: api.list, unmark: api.unmark },
}));
import { BlockedRecipesPage, RatedRecipesPage, SavedRecipesPage } from './MyRecipesPage';

afterEach(cleanup);
beforeEach(() => { for (const mock of Object.values(api)) mock.mockReset(); });

const open = (page: React.ReactNode, url = '/recipes/rated') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[url]}>{page}</MemoryRouter>
  </QueryClientProvider>);

/** Moved from the Account page in ch.124; the checks are those of ch.68. */
describe('Rated recipes: pages (ch.68)', () => {
  const renderWith = (count: number, url = '/recipes/rated') => {
    const ratings: RecipeRating[] = Array.from({ length: count }, (_, i) => ({
      recipeId: i + 1, rating: 4, updatedAt: '2026-11-30T00:00:00.000Z',
      recipeName: `Dish ${i + 1}`, category: 'soup', calories: 100,
    }));
    api.myRatings.mockImplementation(async (page: number) =>
      ({ items: ratings.slice((page - 1) * 20, page * 20), page, limit: 20, total: count }));
    open(<RatedRecipesPage />, url);
  };

  it('opens the page in the address and reaches ratings past the latest 200', async () => {
    renderWith(205, '/recipes/rated?page=10');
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
    renderWith(21, '/recipes/rated?page=9');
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

describe('Saved and not suggested recipes (ch.124)', () => {
  const item = (recipeId: number, over: Partial<MyRecipeItem> = {}): MyRecipeItem => ({
    recipeId, recipeName: `Dish ${recipeId}`, category: 'soup', calories: 100, minutes: 10, imageUrl: null,
    illustration: null, since: '2026-12-18T00:00:00.000Z', marked: true, rating: null, note: null, ...over,
  });
  let items: MyRecipeItem[];
  beforeEach(() => {
    api.list.mockImplementation(async () => ({ items, page: 1, limit: 20, total: items.length }));
    api.unmark.mockImplementation(async (id: number) => { items = items.filter((i) => i.recipeId !== id); });
  });

  it('shows the note of a saved recipe and takes it off the list', async () => {
    items = [item(1, { note: 'Less salt' }), item(2)];
    open(<SavedRecipesPage />);
    expect(await screen.findByText('Less salt', { exact: false })).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith('favourite', 1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove: Dish 1' }));
    await vi.waitFor(() => expect(screen.queryByText('Dish 1')).toBeNull());
    expect(api.unmark).toHaveBeenCalledWith(1);
  });

  it('a recipe that is out only because of its stars is changed by its rating', async () => {
    items = [item(1), item(2, { marked: false, rating: 2 })];
    open(<BlockedRecipesPage />);
    expect(await screen.findByText('You rated it 2 stars')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Suggest again: Dish 1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Suggest again: Dish 2' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Change the rating' }).getAttribute('href')).toBe('/recipes/2');
  });

  it('still lists a recipe whose name is not available', async () => {
    items = [item(7, { recipeName: null, calories: null, minutes: null, category: null, marked: false, rating: 1 })];
    open(<BlockedRecipesPage />);
    expect(await screen.findByRole('link', { name: 'Recipe 7' })).toBeTruthy();
  });
});
