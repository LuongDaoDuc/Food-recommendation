import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipeDetail } from '../api/endpoints';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: 'user' }) }));

const recipe: RecipeDetail = {
  id: 7, name: 'old favourite', minutes: 20, category: 'soup', calories: 300,
  nutritionPdv: {}, dietary: {}, ingredients: [], tags: [], ratingsCount: 1,
  description: '', steps: [], yieldText: null, nutrition: null,
  ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
  estimatedMicronutrients: null,
};

const api = vi.hoisted(() => ({
  get: vi.fn(), similar: vi.fn(), translation: vi.fn(), myRating: vi.fn(), myRatings: vi.fn(), rate: vi.fn(), unrate: vi.fn(),
}));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  recipeApi: api,
}));

import { setLang } from '../i18n';
import { RecipeDetailPage } from './RecipesPage';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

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

describe('RecipeDetailPage in Vietnamese (ch.117)', () => {
  const full: RecipeDetail = {
    ...recipe, description: 'A soup.', steps: ['Boil.', 'Serve.'],
    ingredients: ['water'], ingredientLines: ['4 cups water'],
  };

  it('asks for nothing in English', async () => {
    api.get.mockResolvedValue(full);
    api.similar.mockResolvedValue({ items: [] });
    api.myRating.mockResolvedValue({ recipeId: 7, rating: null, updatedAt: null });
    renderPage();
    await screen.findByText('Boil.');
    expect(api.translation).not.toHaveBeenCalled();
  });

  it('shows the translation, the English name and every English ingredient line', async () => {
    act(() => setLang('vi'));
    api.get.mockResolvedValue(full);
    api.similar.mockResolvedValue({ items: [] });
    api.myRating.mockResolvedValue({ recipeId: 7, rating: null, updatedAt: null });
    api.translation.mockResolvedValue({
      id: 7, language: 'vi', status: 'ready', reason: null,
      content: {
        name: { en: 'old favourite', vi: 'món quen thuộc' },
        description: { en: 'A soup.', vi: 'Một món súp.' },
        ingredients: [{ en: 'water', vi: 'nước' }],
        ingredientLines: [{ en: '4 cups water', vi: '4 cốc nước', template: '{0} cốc nước', numbers: ['4'] }],
        // The second step changed in the catalogue: it stays English.
        steps: [{ en: 'Boil.', vi: 'Đun sôi.' }, { en: 'Serve hot.', vi: 'Dùng nóng.' }],
      },
    });
    renderPage();
    expect((await screen.findByText('món quen thuộc')).closest('h1')).toBeTruthy();
    expect(document.querySelector('[data-original-name]')?.textContent).toBe('old favourite');
    expect(screen.getByText('Một món súp.')).toBeTruthy();
    expect(screen.getByText('4 cốc nước')).toBeTruthy();
    expect(screen.getByText('(4 cups water)').getAttribute('lang')).toBe('en');
    expect(screen.getByText('Đun sôi.')).toBeTruthy();
    expect(screen.getByText('Serve.').getAttribute('lang')).toBe('en');
    expect(document.querySelector('[data-translation="ready"]')).toBeTruthy();
  });

  it('says why the recipe stays English', async () => {
    act(() => setLang('vi'));
    api.get.mockResolvedValue(full);
    api.similar.mockResolvedValue({ items: [] });
    api.myRating.mockResolvedValue({ recipeId: 7, rating: null, updatedAt: null });
    api.translation.mockResolvedValue({ id: 7, language: 'vi', status: 'unavailable', reason: 'daily_limit', content: null });
    renderPage();
    expect((await screen.findByText(/hết hạn mức dịch/)).closest('[data-translation]')?.getAttribute('data-translation'))
      .toBe('unavailable');
    expect(screen.getByText('Boil.').getAttribute('lang')).toBe('en');
  });
});

describe('RecipeDetailPage opened from a meal plan (ch.119)', () => {
  function openFrom(state: unknown) {
    api.get.mockResolvedValue(recipe);
    api.similar.mockResolvedValue({ items: [] });
    api.myRating.mockResolvedValue({ recipeId: 7, rating: null, updatedAt: null });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[{ pathname: '/recipes/7', state }]}>
          <Routes><Route path="/recipes/:id" element={<RecipeDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('says where the dish sits in the plan, beside the way back', async () => {
    openFrom({ fromPlan: 'p1', planDay: 2, planSlot: 'lunch', planServings: 1.5 });
    const back = await screen.findByRole('link', { name: 'Back to meal plan' });
    expect(back.getAttribute('href')).toBe('/meal-plans/p1');
    expect(back.closest('p')!.textContent).toBe('Back to meal planIn your meal plan: day 2, lunch, 1.5 servings.');
  });

  it('keeps only the way back for a link without the place (older history entries)', async () => {
    openFrom({ fromPlan: 'p1' });
    const back = await screen.findByRole('link', { name: 'Back to meal plan' });
    expect(back.closest('p')!.textContent).toBe('Back to meal plan');
  });

  it('keeps the nutrition label beside the recipe', async () => {
    openFrom(null);
    await screen.findByRole('heading', { name: 'Steps' });
    expect(screen.getByRole('complementary', { name: 'Nutrition' }).querySelector('table.nutrition')).toBeTruthy();
  });
});
