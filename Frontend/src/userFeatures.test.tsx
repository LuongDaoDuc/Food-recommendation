import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/client';
import type { MealPlan, Overview, RecipeDetail, RecipePlace } from './api/endpoints';

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./auth/AuthProvider', () => ({ useAuth: () => auth.value }));
const api = vi.hoisted(() => ({
  one: vi.fn(), mark: vi.fn(), unmark: vi.fn(), setNote: vi.fn(), removeNote: vi.fn(),
  list: vi.fn(), get: vi.fn(), photos: vi.fn(), describe: vi.fn(), rebuild: vi.fn(), reuse: vi.fn(), places: vi.fn(), place: vi.fn(),
  overview: vi.fn(), nutrients: vi.fn(), byIngredients: vi.fn(), recipe: vi.fn(), getHealth: vi.fn(), mine: vi.fn(),
}));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return {
  ...real,
  subscriptionApi: { ...real.subscriptionApi, mine: api.mine },
  myRecipesApi: { one: api.one, mark: api.mark, unmark: api.unmark, setNote: api.setNote, removeNote: api.removeNote },
  mealPlanApi: {
    list: api.list, get: api.get, photos: api.photos, describe: api.describe, rebuild: api.rebuild, reuse: api.reuse,
    places: api.places, place: api.place,
  },
  overviewApi: { get: api.overview, nutrients: api.nutrients },
  recipeApi: {
    byIngredients: api.byIngredients, get: api.recipe, similar: async () => ({ items: [] }),
    myRating: async () => ({ recipeId: 7, rating: null, updatedAt: null }),
  },
  profileApi: { getHealth: api.getHealth },
  };
});
import { CONDITIONS } from './conditions';
import { errorText } from './errors';
import { ConditionsPage } from './pages/ConditionsPage';
import { HomeOverview } from './pages/HomeOverview';
import { MealPlanDetailPage } from './pages/MealPlansPage';
import { RecipeDetailPage, RecipesPage } from './pages/RecipesPage';

const wrap = (url: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route index element={<HomeOverview />} />
        <Route path="/recipes" element={<RecipesPage />} />
        <Route path="/recipes/:id" element={<RecipeDetailPage />} />
        <Route path="/meal-plans/:id" element={<MealPlanDetailPage />} />
        <Route path="/conditions" element={<ConditionsPage />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>);

const recipe: RecipeDetail = {
  id: 7, name: 'lentil soup', minutes: 20, category: 'soup', calories: 300, nutritionPdv: {}, dietary: {}, ingredients: [],
  tags: [], ratingsCount: 1, description: '', steps: [], yieldText: null, nutrition: null, ingredientLines: null,
  ingredientLinesMayOmitChoices: false, otherIngredientNames: [], estimatedMicronutrients: null,
};
const item = (id: string, recipeId: number, recipeName: string) => ({
  id, position: 0, slot: 'lunch', targetCalories: 700, recipeId, recipeName, category: 'soup', calories: 700,
  caloriesPerServing: 700, servings: 1, score: 1,
});
const day = (dayIndex: number) => ({
  dayIndex, date: `2026-12-2${dayIndex}`, targetCalories: 2000, totalCalories: 1990, deviationPct: -0.5, withinTolerance: true,
  estimatedProteinG: null, nutrition: null,
  items: [item(`${dayIndex}a`, dayIndex * 10 + 1, `Dish ${dayIndex}a`), item(`${dayIndex}b`, dayIndex * 10 + 2, `Dish ${dayIndex}b`)],
});
const targets = {
  proteinG: { min: 80, max: 160 }, proteinUpperLimitG: 170, fatG: { min: 45, max: 80 }, carbohydrateG: { min: 240, max: 340 },
  saturatedFatMaxG: 22, sodiumMaxMg: 2000, fiberMinG: 28,
};
const plan = (over: Partial<MealPlan> = {}) => ({
  id: 'p1', startDate: '2026-12-20', days: 2, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain', strategy: 'x',
  nutritionTargets: targets, swapAvailable: true, createdAt: '2026-12-19T00:00:00.000Z', name: null, note: null,
  dayPlans: [day(0), day(1)], notes: [], ...over,
}) as unknown as MealPlan;

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  auth.value = { role: 'user', user: { email: 'a@example.com', role: 'user' } };
  api.one.mockResolvedValue({ recipeId: 7, mark: null, note: null });
  api.recipe.mockResolvedValue(recipe);
  api.get.mockImplementation(async (id: string) => plan({ id }));
  api.photos.mockResolvedValue({ items: [] });
  api.mine.mockRejectedValue(new Error('no subscription in this test'));
  localStorage.clear();
  window.scrollTo = vi.fn() as never;
});
afterEach(cleanup);

describe('Recipe page: save, not suggested, note (ch.124)', () => {
  it('saves a recipe and shows that it is saved', async () => {
    api.mark.mockResolvedValue({ recipeId: 7, mark: 'favourite', note: null });
    wrap('/recipes/7');
    const save = await screen.findByRole('button', { name: 'Save recipe' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    const saved = await screen.findByRole('button', { name: 'Saved' });
    expect(saved.getAttribute('aria-pressed')).toBe('true');
    expect(api.mark).toHaveBeenCalledWith(7, 'favourite');
  });

  it('says what "not suggested" means and can undo it', async () => {
    api.one.mockResolvedValue({ recipeId: 7, mark: 'blocked', note: null });
    wrap('/recipes/7');
    expect(await screen.findByText(/are no longer suggested. Meal plans you already have stay as they are/)).toBeTruthy();
    api.unmark.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Suggest it again' }));
    expect(await screen.findByRole('button', { name: 'Do not suggest this recipe' })).toBeTruthy();
    expect(api.unmark).toHaveBeenCalledWith(7);
  });

  it('writes a note, and an empty note deletes it', async () => {
    api.setNote.mockResolvedValue({ recipeId: 7, note: 'Less salt' });
    api.removeNote.mockResolvedValue(undefined);
    wrap('/recipes/7');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a private note' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Less salt ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByText('Less salt')).toBeTruthy();
    expect(api.setNote).toHaveBeenCalledWith(7, 'Less salt');
    fireEvent.click(screen.getByRole('button', { name: 'Edit note' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByRole('button', { name: 'Add a private note' })).toBeTruthy();
    expect(api.removeNote).toHaveBeenCalledWith(7);
  });

  it.each(['guest', 'anonymous'])('offers none of it to %s', async (role) => {
    auth.value = { role, user: null };
    wrap('/recipes/7');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Save recipe' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to a meal plan' })).toBeNull();
    expect(api.one).not.toHaveBeenCalled();
  });
});

describe('Add to a meal plan (ch.125)', () => {
  const place = (itemId: string, over: Partial<RecipePlace> = {}): RecipePlace => ({
    itemId, dayIndex: 0, slot: 'lunch', recipeId: 1, recipeName: 'Dish 0a', fits: true, servings: 1.5, dayCalories: 2010,
    caloriesOff: false, offTargets: [], ...over,
  });
  beforeEach(() => api.list.mockResolvedValue({ items: [plan({ name: 'Fish week' })], page: 1, limit: 20, total: 1 }));
  const open = async () => {
    wrap('/recipes/7');
    fireEvent.click(await screen.findByRole('button', { name: 'Add to a meal plan' }));
  };

  it('offers only the meals that fit, names what the others would miss, and puts the recipe in', async () => {
    api.places.mockResolvedValue({ recipeId: 7, refusal: null, places: [
      place('a'), place('b', { dayIndex: 1, slot: 'dinner', fits: false, caloriesOff: true, dayCalories: 2300, offTargets: [{ nutrient: 'sodium', direction: 'above' }] }),
    ] });
    api.place.mockResolvedValue(plan());
    await open();
    const button = await screen.findByRole('button', { name: 'Put it in Day 1, lunch' });
    expect(screen.queryByRole('button', { name: 'Put it in Day 2, dinner' })).toBeNull();
    expect(screen.getByText('Meals where it does not fit (1)').closest('details')!.textContent)
      .toContain('Day 2, dinner: calories too high, sodium too high');
    fireEvent.click(button);
    expect(await screen.findByText(/Added to Day 1, lunch, with 1.5 servings/)).toBeTruthy();
    expect(api.place).toHaveBeenCalledWith('p1', 'a', 1, 7);
  });

  it('says why a recipe cannot go into the plan at all', async () => {
    api.places.mockResolvedValue({ recipeId: 7, refusal: 'restrictions', places: [] });
    await open();
    expect(await screen.findByText(/does not fit the food restrictions of this plan/)).toBeTruthy();
  });

  it('words the refusal of the server by its reason', () => {
    expect(errorText(new ApiError(422, 'dish_not_allowed', 'x', { reason: 'in_plan' }))).toBe('This recipe is already in this meal plan.');
    expect(errorText(new ApiError(422, 'dish_breaks_targets', 'x'))).toContain('would miss its targets');
  });
});

describe('Plan tools (ch.124, ch.125)', () => {
  it('shows the name as title, with the date next to it, and saves name and note', async () => {
    api.describe.mockImplementation(async (id: string, input: object) => plan({ id, ...input }));
    wrap('/meal-plans/p1');
    fireEvent.click(await screen.findByRole('button', { name: 'Name and note' }));
    fireEvent.change(screen.getByLabelText(/^Name/, { selector: 'input' }), { target: { value: 'Fish week' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Fish week' })).toBeTruthy();
    expect(screen.getByText('From 20 Dec 2026')).toBeTruthy();
    expect(api.describe).toHaveBeenCalledWith('p1', { name: 'Fish week', note: null });
  });

  it('rebuilds the shown day around the ticked dishes and says which day stayed', async () => {
    api.rebuild.mockResolvedValue({ plan: plan(), changedDays: [0], unchangedDays: [1] });
    wrap('/meal-plans/p1');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep some dishes, rebuild the rest' }));
    // The actions of each dish make room for the ticks.
    expect(screen.queryByRole('button', { name: /^Swap dish/ })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep: Dish 0a' }));
    expect(screen.getByText('Keeping 1 of 2 dishes.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace 1 dish' }));
    expect(await screen.findByText('Day 1 has new dishes.')).toBeTruthy();
    expect(screen.getByText(/Day 2 stays as it was/)).toBeTruthy();
    expect(api.rebuild).toHaveBeenCalledWith('p1', ['0a'], 0);
    expect(screen.getByRole('button', { name: 'Swap dish: Dish 0a' })).toBeTruthy();
  });

  it('cannot rebuild when every dish is kept; the whole plan counts the dishes of every day', async () => {
    api.rebuild.mockResolvedValue({ plan: plan(), changedDays: [0, 1], unchangedDays: [] });
    wrap('/meal-plans/p1');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep some dishes, rebuild the rest' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep: Dish 0a' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep: Dish 0b' }));
    expect((screen.getByRole('button', { name: 'Replace 0 dishes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'All 2 days' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace 2 dishes' }));
    await waitFor(() => expect(api.rebuild).toHaveBeenCalledWith('p1', ['0a', '0b'], undefined));
  });

  it('uses a plan again: opens the new plan, closes the tool and lists what was replaced', async () => {
    api.reuse.mockResolvedValue({ plan: plan({ id: 'p2' }), keptDishes: 3, servingsChanged: 0, replaced: [
      { dayIndex: 1, slot: 'lunch', from: 'old stew', to: 'new stew', reason: 'blocked' }] });
    api.getHealth.mockResolvedValue({ conditions: ['iron_deficiency', 'gout'] });
    wrap('/meal-plans/p1');
    fireEvent.click(await screen.findByRole('button', { name: 'Use again with a new date' }));
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-28' } });
    // Ch.127: two conditions that disagree lock the button until the person agrees to ask a doctor.
    fireEvent.click(await screen.findByRole('checkbox', { name: /I will ask a doctor/ }));
    expect(document.querySelector('[data-doctor-warning]')!.textContent).toContain('Iron-deficiency anaemia + Gout');
    fireEvent.click(screen.getByRole('button', { name: 'Make the new plan' }));
    const note = await waitFor(() => document.querySelector<HTMLElement>('[data-reuse-note]') ?? Promise.reject(new Error('no note')));
    expect(note.textContent).toContain('3 of 4 dishes are kept.');
    expect(note.textContent).toContain('Day 2, lunch: old stew is on your “not suggested” list or rated 1–2 stars. Now: new stew.');
    expect(document.querySelector('[data-plan-panel]')).toBeNull();
    expect(api.reuse).toHaveBeenCalledWith('p1', '2026-12-28');
  });

  it('says before a click that a plan longer than the tier now cannot be rebuilt or used again (ch.169)', async () => {
    api.mine.mockResolvedValue({ tier: 'free', maxPlanDays: 1, freeMaxPlanDays: 1, premiumMaxPlanDays: 14, yearMaxPlanDays: 28 });
    api.getHealth.mockResolvedValue({ conditions: [] });
    wrap('/meal-plans/p1');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep some dishes, rebuild the rest' }));
    const note = await waitFor(() => document.querySelector<HTMLElement>('[data-plan-too-long]') ?? Promise.reject(new Error('no note')));
    expect(note.textContent).toContain('This plan has 2 days, more than your service plan allows now');
    expect(note.textContent).toContain('Free meal plans can have at most 1 days.');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep: Dish 0a' }));
    expect((screen.getByRole('button', { name: 'Replace 1 dish' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Use again with a new date' }));
    await waitFor(() => expect(document.querySelector('[data-plan-panel="reuse"] [data-plan-too-long]')).not.toBeNull());
    expect((screen.getByRole('button', { name: 'Make the new plan' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.rebuild).not.toHaveBeenCalled();
    expect(api.reuse).not.toHaveBeenCalled();
  });

  it('gives a Guest none of these tools', async () => {
    auth.value = { role: 'guest', user: null };
    wrap('/meal-plans/p1');
    await screen.findByRole('heading', { level: 1 });
    expect(document.querySelector('.plan-toolbar')).toBeNull();
    expect(screen.queryByRole('button', { name: /^More options/ })).toBeNull();
  });
});

describe('Recipes by ingredients (ch.126)', () => {
  it('shows what is at hand and what is still needed, and what no recipe lists', async () => {
    api.byIngredients.mockResolvedValue({ total: 5, withAll: 0, unknown: ['ricee'], offset: 0, limit: 20, items: [
      { ...recipe, matchedTerms: 1, atHand: ['eggs'], toBuy: ['flour'], unlistedIngredients: 1 },
      { ...recipe, id: 8, name: 'boiled eggs', matchedTerms: 1, atHand: ['eggs'], toBuy: [], unlistedIngredients: 0 },
    ] });
    wrap('/recipes?by=ingredients&have=Egg,%20ricee');
    expect(await screen.findByText('Still needed (2):')).toBeTruthy();
    expect(screen.getByText('Nothing else needed')).toBeTruthy();
    expect(screen.getByText(/No recipe lists: ricee/)).toBeTruthy();
    expect(screen.getByText(/No recipe uses all 2 ingredients/)).toBeTruthy();
    expect(api.byIngredients).toHaveBeenCalledWith(['egg', 'ricee'], 0, 20);
  });

  it('asks for nothing until there is an ingredient', async () => {
    wrap('/recipes?by=ingredients');
    expect(await screen.findByLabelText(/^Ingredients you have/)).toBeTruthy();
    expect(api.byIngredients).not.toHaveBeenCalled();
  });
});

describe('Home of an account (ch.126)', () => {
  const overview = (over: Partial<Overview> = {}): Overview => ({
    date: '2026-12-20', latestPlan: null,
    today: { planId: 'p1', planName: null, days: 2, day: day(0) as never, nutritionTargets: targets as never },
    checklist: { healthProfile: true, preferences: true, mealPlan: true, taste: true }, ...over,
  });
  beforeEach(() => {
    api.nutrients.mockResolvedValue({ plans: 2, days: 4, nutrients: [
      { nutrient: 'vitaminD', shortDays: 3, days: 4 }, { nutrient: 'iron', shortDays: 1, days: 4 }] });
    api.getHealth.mockRejectedValue(new ApiError(404, 'health_profile_not_found', 'x'));
  });

  it('shows today with its targets; only nutrients short on at least half of the days; no list when all is done', async () => {
    api.overview.mockResolvedValue(overview());
    wrap('/');
    expect(await screen.findByRole('heading', { name: 'Your meal plan, day 1 of 2' })).toBeTruthy();
    expect(screen.getByText('80–160 g')).toBeTruthy();
    expect(await screen.findByText('below the daily need on 3 of 4 days')).toBeTruthy();
    expect(screen.queryByText('Iron')).toBeNull();
    expect(screen.getByText(/it does not mean that you have a deficiency/)).toBeTruthy();
    expect(document.querySelector('[data-getting-started]')).toBeNull();
  });

  it('a new account gets the steps, can hide them, and is sent to its body metrics first', async () => {
    api.overview.mockResolvedValue(overview({ today: null, checklist: { healthProfile: false, preferences: false, mealPlan: false, taste: false } }));
    api.nutrients.mockResolvedValue({ plans: 0, days: 0, nutrients: [] });
    wrap('/');
    const list = await waitFor(() => document.querySelector<HTMLElement>('[data-getting-started]') ?? Promise.reject(new Error('no list')));
    expect(within(list).getAllByRole('link')).toHaveLength(4);
    expect(screen.getByRole('heading', { name: 'No meal plan for today' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide this list' }));
    expect(document.querySelector('[data-getting-started]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Enter your body metrics' }).getAttribute('href')).toBe('/profile');
    expect(document.querySelector('[data-short-nutrients]')).toBeNull();
  });
});

describe('Page about conditions (ch.126)', () => {
  it('has a box with sources for each condition, and for the type of stone', () => {
    wrap('/conditions');
    const boxes = document.querySelectorAll<HTMLElement>('.condition-box');
    expect(boxes).toHaveLength(19);
    expect(new Set([...boxes].map((box) => box.id))).toEqual(new Set(Object.keys(CONDITIONS)));
    for (const box of boxes) expect(box.querySelectorAll('.condition-sources a').length).toBeGreaterThan(0);
  });
});
