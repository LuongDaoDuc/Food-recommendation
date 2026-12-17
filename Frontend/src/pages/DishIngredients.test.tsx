import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { MealPlan, MealPlanItem, RecipeDetail, RecipeIllustration } from '../api/endpoints';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: 'guest' }) }));
const plans = vi.hoisted(() => ({ get: vi.fn(), photos: vi.fn(), replaceItem: vi.fn(), setServings: vi.fn() }));
const recipes = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  mealPlanApi: plans,
  recipeApi: recipes,
}));
import { PortionIngredients } from './DishIngredients';
import { CuisineSummary, MealPlanDetailPage } from './MealPlansPage';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const recipe = {
  id: 1, name: 'grits', servings: 8, ingredients: ['water', 'grits'], catalogue: 'foodcom_raw',
  ingredientLines: ['4 cups water', '1 (14 ounce) can grits', 'salt'],
  ingredientLinesMayOmitChoices: false, otherIngredientNames: [], missingIngredientLines: 0,
} as unknown as RecipeDetail;

const items = (name: string) =>
  within(screen.getByRole('list', { name })).getAllByRole('listitem').map((li) => li.textContent);

describe('PortionIngredients (ch.75)', () => {
  const show = (change: Partial<RecipeDetail>, servings = 1.5) =>
    render(<PortionIngredients recipe={{ ...recipe, ...change }} servings={servings} />).container;

  it('separates recalculated amounts from amounts for the whole recipe', () => {
    const page = show({});
    expect(items('For your servings')).toEqual(['3/4 cups water', 'salt']);
    expect(items('For the whole recipe')).toEqual(['1 (14 ounce) can grits']);
    expect(page.textContent).toContain('For your 1.5 servings, calculated from a recipe that makes 8 servings');
    expect(page.textContent).toContain('These amounts are still for the whole recipe (8 servings):');
  });

  it('never recalculates when the number of servings is unknown', () => {
    for (const servings of [null, undefined, 0]) {
      const page = show({ servings });
      expect(items('For the whole recipe')).toEqual(recipe.ingredientLines);
      expect(page.textContent).toContain('For the whole recipe, not for your 1.5 servings.');
      cleanup();
    }
  });

  it('shows the lines unchanged when the portion is the whole recipe', () => {
    const page = show({ servings: 2 }, 2);
    expect(items('For your servings')).toEqual(recipe.ingredientLines);
    expect(page.textContent).toContain('For 2 servings, which is the whole recipe.');
  });

  it('says so when no line can be recalculated, or no amounts are known', () => {
    expect(show({ ingredientLines: ['1 (14 ounce) can grits', 'salt'] }).textContent)
      .toContain('For the whole recipe (8 servings), not for your 1.5 servings.');
    cleanup();
    const page = show({ ingredientLines: null, catalogue: 'foodcom_kaggle' });
    expect(items('Ingredients')).toEqual(['water', 'grits']);
    expect(page.textContent).toContain('This ingredient list may be incomplete.');
  });
});

describe('CuisineSummary (ch.83)', () => {
  const text = (slots: { slot: string; dishes: number; matching: number }[], dishes: number[]) =>
    render(<CuisineSummary matches={{
      cuisines: dishes.map((n, i) => ({ cuisine: ['middle_eastern', 'korean'][i], dishes: n })), slots,
    }} />).container.textContent!;

  it('counts the dishes and stays quiet when every meal matches', () => {
    const shown = text([{ slot: 'lunch', dishes: 7, matching: 7 }], [6, 1]);
    expect(shown).toContain('Middle Eastern 6 dishes, Korean 1 dish.');
    expect(shown).toContain('A dish can count for more than one cuisine.');
    expect(shown).not.toContain('other cuisines');
  });

  it('names the cuisines and meals that fall short', () => {
    const shown = text([
      { slot: 'breakfast', dishes: 7, matching: 2 }, { slot: 'lunch', dishes: 7, matching: 7 },
    ], [9, 0]);
    expect(shown).toContain('No dishes: Korean.');
    expect(shown).toContain('Dishes from other cuisines: Breakfast 5 of 7.');
    cleanup();
    expect(text([], [3])).not.toContain('more than one cuisine');
  });
});

describe('Meal plan photos and ingredients (ch.75)', () => {
  const item = (id: string, recipeId: number, recipeName: string): MealPlanItem => ({
    id, position: 0, slot: 'lunch', targetCalories: 500, recipeId, recipeName,
    category: 'main_dish', calories: 500, caloriesPerServing: 500, servings: 1.5, score: 1,
  });
  const planWith = (...dishes: MealPlanItem[]) => ({
    id: 'p', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom',
    nutritionTargets: null, swapAvailable: true, createdAt: '2026-12-01T00:00:00.000Z', notes: [],
    dayPlans: [{
      dayIndex: 0, date: '2026-12-01', targetCalories: 2000, totalCalories: 2000, deviationPct: 0,
      withinTolerance: true, estimatedProteinG: null, nutrition: null, items: dishes,
    }],
  }) as unknown as MealPlan;
  const illustration = { url: '/dish-photos/stew.jpg', kind: 'dish_type' } as RecipeIllustration;

  beforeEach(() => {
    plans.get.mockReset().mockResolvedValue(planWith(item('a', 1, 'Grits'), item('b', 2, 'Stew'), item('c', 3, 'Soup')));
    plans.photos.mockReset().mockResolvedValue({ items: [
      { recipeId: 1, imageUrl: 'https://img.sndimg.com/a.jpg', illustration: null },
      { recipeId: 2, imageUrl: null, illustration },
      { recipeId: 3, imageUrl: null, illustration: null },
    ] });
    plans.replaceItem.mockReset();
    plans.setServings.mockReset();
    recipes.get.mockReset().mockImplementation(async (id: number) => ({ ...recipe, id }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/meal-plans/p']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  const row = (name: string) => screen.getByRole('link', { name }).closest('tr')!;

  it('labels a stand-in photo but not the dish’s own photo, and says when there is none', async () => {
    await screen.findByText('Illustration');
    expect(row('Stew').querySelector('img')!.getAttribute('src')).toBe(illustration.url);
    expect(within(row('Stew')).getByText('Illustration')).toBeTruthy();
    expect(row('Grits').querySelector('[data-dish-photo="own"] img')).toBeTruthy();
    expect(within(row('Grits')).queryByText('Illustration')).toBeNull();
    expect(within(row('Soup')).getByText('No photo')).toBeTruthy();
    fireEvent.error(row('Stew').querySelector('img')!);
    expect(within(row('Stew')).queryByText('Illustration')).toBeNull();
    expect(within(row('Stew')).getByText('No photo')).toBeTruthy();
  });

  it('loads ingredients only when opened and follows the servings', async () => {
    await screen.findByText('Illustration');
    expect(recipes.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show ingredients: Grits' }));
    expect(await screen.findByText('3/4 cups water')).toBeTruthy();
    expect(recipes.get.mock.calls).toEqual([[1]]);

    plans.setServings.mockResolvedValue(planWith({ ...item('a', 1, 'Grits'), servings: 2 }));
    fireEvent.change(screen.getByLabelText('Servings: Grits'), { target: { value: '2' } });
    expect(await screen.findByText('1 cups water')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide ingredients: Grits' }));
    expect(screen.queryByText('1 cups water')).toBeNull();
  });

  it('after a swap, loads the new dish’s ingredients and photo and does not reuse the old ones', async () => {
    await screen.findByText('Illustration');
    fireEvent.click(screen.getByRole('button', { name: 'Show ingredients: Grits' }));
    await screen.findByText('3/4 cups water');
    let sendPhotos = (_: unknown) => {};
    plans.photos.mockReturnValue(new Promise((resolve) => { sendPhotos = resolve; }));
    recipes.get.mockResolvedValue({ ...recipe, id: 9, ingredientLines: ['8 cups rice'] });
    plans.replaceItem.mockResolvedValue(planWith(item('a', 9, 'Rice'), item('b', 2, 'Stew')));
    fireEvent.click(within(row('Grits')).getByRole('button', { name: /^Swap dish: / }));

    expect(await screen.findByText('1 1/2 cups rice')).toBeTruthy();
    expect(screen.queryByText('3/4 cups water')).toBeNull();
    expect(row('Rice').querySelector('img')).toBeNull();
    expect(row('Stew').querySelector('img')).toBeTruthy(); // unchanged dishes keep theirs meanwhile
    sendPhotos({ items: [{ recipeId: 9, imageUrl: 'https://img.sndimg.com/r.jpg', illustration: null }] });
    await vi.waitFor(() => expect(row('Rice').querySelector('img')).toBeTruthy());
  });
});

describe('Meal plan without the recommendation service (ch.75)', () => {
  it('still shows the plan; only photos and ingredients are missing', async () => {
    const down = new ApiError(503, 'ml_unavailable', 'Recommendation service unavailable.');
    plans.get.mockReset().mockResolvedValue({
      id: 'p', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom',
      nutritionTargets: null, swapAvailable: true, notes: [],
      dayPlans: [{
        dayIndex: 0, date: '2026-12-01', targetCalories: 2000, totalCalories: 2000, deviationPct: 0,
        withinTolerance: true, nutrition: null,
        items: [{ id: 'a', slot: 'lunch', recipeId: 1, recipeName: 'Grits', calories: 500, caloriesPerServing: 500, servings: 1 }],
      }],
    });
    plans.photos.mockReset().mockRejectedValue(down);
    recipes.get.mockReset().mockRejectedValue(down);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/meal-plans/p']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('link', { name: 'Grits' })).toBeTruthy();
    await vi.waitFor(() => expect(document.querySelector('.dish-thumb')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show ingredients: Grits' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Grits' })).toBeTruthy();
  });
});
