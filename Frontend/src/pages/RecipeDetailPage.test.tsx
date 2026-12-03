import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipeDetail } from '../api/endpoints';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: 'user' }) }));

const recipe: RecipeDetail = {
  id: 7, name: 'old favourite', minutes: 20, category: 'soup', calories: 300,
  nutritionPdv: {}, dietary: {}, ingredients: [], tags: [], ratingsCount: 1,
  description: '', steps: [], yieldText: null, nutrition: null,
  ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
};

const api = vi.hoisted(() => ({
  get: vi.fn(), similar: vi.fn(), myRating: vi.fn(), myRatings: vi.fn(), rate: vi.fn(), unrate: vi.fn(),
}));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  recipeApi: api,
}));

import { RecipeDetailPage } from './RecipesPage';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/recipes/7']}>
        <Routes><Route path="/recipes/:id" element={<RecipeDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RecipeDetailPage rating (#3)', () => {
  it('shows a rating that is older than the latest 200, read by recipe id', async () => {
    api.get.mockResolvedValue(recipe);
    api.similar.mockResolvedValue({ items: [] });
    api.myRating.mockResolvedValue({ recipeId: 7, rating: 4, updatedAt: '2025-01-01T00:00:00.000Z' });
    // The latest-200 list no longer contains recipe 7.
    api.myRatings.mockResolvedValue({ items: [] });
    renderPage();

    expect(await screen.findByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(api.myRating).toHaveBeenCalledWith(7);
    expect(api.myRatings).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.rating .star.on')).toHaveLength(4);
  });

  it('shows no stars when the recipe is not rated', async () => {
    api.get.mockResolvedValue(recipe);
    api.similar.mockResolvedValue({ items: [] });
    api.myRating.mockResolvedValue({ recipeId: 7, rating: null, updatedAt: null });
    renderPage();

    await screen.findByText('Your rating:');
    await vi.waitFor(() => expect(api.myRating).toHaveBeenCalled());
    expect(document.querySelectorAll('.rating .star.on')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});
