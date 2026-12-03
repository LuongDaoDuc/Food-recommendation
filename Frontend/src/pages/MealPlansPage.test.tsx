import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { DayNutrition, MealPlan, MealPlanDay, MealPlanSummary } from '../api/endpoints';

const session = vi.hoisted(() => ({ role: 'user' }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => session }));
const profile = vi.hoisted(() => ({ getHealth: vi.fn(), calculate: vi.fn() }));
const api = vi.hoisted(() => ({
  list: vi.fn(), remove: vi.fn(), get: vi.fn(), replaceItem: vi.fn(), setServings: vi.fn(), create: vi.fn(),
  photos: async () => ({ items: [] }),
}));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  mealPlanApi: api,
  profileApi: profile,
}));
import { ERROR_TEXT } from '../errors';
import { DayCard, MealPlanDetailPage, MealPlansPage } from './MealPlansPage';

const metrics = {
  bmi: 22.1, bmiCategory: 'Normal', bodyFatPercentage: 27.5, bodyFatCategory: 'Average', bmrKcal: 1297, tdeeKcal: 2011,
  targetDailyCalories: 2011, calorieFloorApplied: false,
  macroTargets: {
    proteinG: { min: 50, max: 93 }, proteinUpperLimitG: 176, fatG: { min: 45, max: 67 },
    carbohydrateG: { min: 226, max: 327 }, saturatedFatMaxG: 22, sodiumMaxMg: 2000,
  },
  weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 22.1, warning: null },
};
const person = { gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain' };

beforeEach(() => {
  session.role = 'user';
  profile.getHealth.mockReset().mockResolvedValue({ ...person, ...metrics, updatedAt: '2026-12-01T00:00:00.000Z' });
  profile.calculate.mockReset().mockResolvedValue(metrics);
});
afterEach(() => { cleanup(); });

const day: MealPlanDay = {
  dayIndex: 0, date: '2026-12-01', targetCalories: 2000, totalCalories: 1950, deviationPct: -2.5,
  withinTolerance: true, estimatedProteinG: null, nutrition: null,
  items: [
    { id: 'a', position: 0, slot: 'breakfast', targetCalories: 500, recipeId: 1, recipeName: 'Oats',
      category: 'breakfast', calories: 450, caloriesPerServing: 300, servings: 1.5, score: 0.9 },
    { id: 'b', position: 1, slot: 'lunch', targetCalories: 800, recipeId: 2, recipeName: 'Stew',
      category: 'main_dish', calories: 800, caloriesPerServing: 800, servings: 1, score: 0.9 },
  ],
};
const plan = { nutritionTargets: null, swapAvailable: true } as unknown as MealPlan;

describe('DayCard portions (chapter 52)', () => {
  it('shows "× 1.5 servings" only for items that are not one serving', () => {
    render(<MemoryRouter><DayCard plan={plan} day={day} replacing={null} onReplace={() => {}} onServings={() => {}} /></MemoryRouter>);
    expect(screen.getByText('× 1.5 servings')).toBeTruthy();
    expect(screen.getAllByText(/× .* serving/)).toHaveLength(1);
    expect((screen.getByLabelText('Servings: Oats') as HTMLSelectElement).value).toBe('1.5');
  });

  it('sends the chosen portion', () => {
    const onServings = vi.fn();
    render(<MemoryRouter><DayCard plan={plan} day={day} replacing={null} onReplace={() => {}} onServings={onServings} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Servings: Stew'), { target: { value: '0.5' } });
    expect(onServings).toHaveBeenCalledWith('b', 0.5, 2);
  });
});

describe('MealPlansPage pages (#5)', () => {
  let plans: MealPlanSummary[];

  beforeEach(() => {
    api.list.mockReset();
    api.remove.mockReset();
    // Like the API: newest first, 20 per page, any page past the end is empty.
    api.list.mockImplementation(async (arg: unknown) => {
      const page = typeof arg === 'number' ? arg : 1;
      return { items: plans.slice((page - 1) * 20, page * 20), page, limit: 20, total: plans.length };
    });
    api.remove.mockImplementation(async (id: string) => { plans = plans.filter((p) => p.id !== id); });
  });

  const makePlans = (count: number): MealPlanSummary[] => Array.from({ length: count }, (_, i) => ({
    id: `plan-${i + 1}`, startDate: `start-${i + 1}`, days: 1, mealsPerDay: 3,
    targetDailyCalories: 2000, createdAt: '2026-11-30T00:00:00.000Z',
  }));

  function renderPage(url = '/meal-plans') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}><MealPlansPage /></MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('reaches the 21st plan with the Next button', async () => {
    plans = makePlans(21);
    renderPage();
    await screen.findByText('From start-20');
    expect(screen.queryByText('From start-21')).toBeNull();
    expect(screen.getByText('Page 1 / 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('From start-21')).toBeTruthy();
    expect(screen.queryByText('From start-20')).toBeNull();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('From start-1')).toBeTruthy();
  });

  it('opens the page in the address and goes back when its last plan is deleted', async () => {
    plans = makePlans(21);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage('/meal-plans?page=2');
    await screen.findByText('From start-21');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('From start-1')).toBeTruthy();
    expect(screen.queryByText('No meal plans yet. Create one with the form above.')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Meal plan pages' })).toBeNull();
  });

  it('shows no page buttons for 20 plans or fewer and ignores an invalid page', async () => {
    plans = makePlans(20);
    renderPage('/meal-plans?page=abc');
    await screen.findByText('From start-20');
    expect(api.list.mock.calls.every(([arg]) => arg === 1)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });
});

describe('"All meal plans" link (ch.67)', () => {
  const detail = {
    id: 'plan-21', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'maintain',
    nutritionTargets: null, swapAvailable: true, notes: [], noteCodes: [], dayPlans: [],
  } as unknown as MealPlan;

  beforeEach(() => {
    api.get.mockReset().mockResolvedValue(detail);
    api.list.mockReset().mockImplementation(async (page: number) => ({
      items: [{ id: 'plan-21', startDate: 'start-21', days: 1, mealsPerDay: 3, targetDailyCalories: 2000,
        createdAt: '2026-11-30T00:00:00.000Z' }],
      page, limit: 20, total: 41,
    }));
  });

  function renderAt(entry: string | { pathname: string; state: unknown }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/meal-plans" element={<MealPlansPage />} />
            <Route path="/meal-plans/:id" element={<MealPlanDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  const backLink = async () => (await screen.findByRole('link', { name: 'All meal plans' })).getAttribute('href');

  it('returns to the list page the plan was opened from', async () => {
    renderAt('/meal-plans?page=2');
    fireEvent.click(await screen.findByText('From start-21'));
    expect(await backLink()).toBe('/meal-plans?page=2');
    fireEvent.click(screen.getByRole('link', { name: 'All meal plans' }));
    expect(await screen.findByText('Page 2 / 3')).toBeTruthy();
  });

  it.each([
    ['opened directly', '/meal-plans/plan-21'],
    ['given an invalid page', { pathname: '/meal-plans/plan-21', state: { listPage: 'x' } }],
  ])('goes to the first page when %s', async (_, entry) => {
    renderAt(entry);
    expect(await backLink()).toBe('/meal-plans');
  });

  it('lists the plan facts without "·"', async () => {
    renderAt('/meal-plans/plan-21');
    const facts = (await screen.findByText(/1 day × 3 meals/)).closest('p')!;
    expect(facts.textContent).toMatch(/target 2000 kcal\/day/);
    expect(facts.textContent).not.toContain('·');
  });
});

describe('New meal plan: empty number fields (#7)', () => {
  beforeEach(() => {
    api.list.mockReset().mockResolvedValue({ items: [], page: 1, limit: 20, total: 0 });
    api.create.mockReset().mockReturnValue(new Promise(() => {}));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><MealPlansPage /></MemoryRouter>
      </QueryClientProvider>,
    );
  });
  const button = () => screen.getByRole('button', { name: 'Create meal plan' }) as HTMLButtonElement;
  const submit = () => fireEvent.click(button());

  it.each(['Number of days', 'Meals per day'])('keeps "%s" empty, not 0, and does not send the form', async (name) => {
    const input = screen.getByLabelText(new RegExp(`^${name}`)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    expect(input.validity.valueMissing).toBe(true);
    submit();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.create).not.toHaveBeenCalled();
  });

  it('sends the number typed after the field was emptied', async () => {
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    const input = screen.getByLabelText('Number of days') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.change(input, { target: { value: '5' } });
    submit();
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledWith({ days: 5, mealsPerDay: 3 }));
  });
});

describe('New meal plan: details and daily needs (ch.84)', () => {
  const show = () => {
    api.list.mockReset().mockResolvedValue({ items: [], page: 1, limit: 20, total: 0 });
    api.create.mockReset().mockReturnValue(new Promise(() => {}));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><MealPlansPage /></MemoryRouter>
      </QueryClientProvider>,
    );
  };
  const button = () => screen.getByRole('button', { name: 'Create meal plan' }) as HTMLButtonElement;
  const basis = async () => (await screen.findByText('Your details and daily needs', {}, { timeout: 2000 }))
    .closest('[data-plan-basis]')!.textContent!;

  it('shows an account its saved details and the calculated needs, without a calorie field', async () => {
    show();
    const text = await basis();
    expect(text).toContain('Female, 28 years, 162 cm, 58 kg. Activity: Moderate (3–5 sessions/week). Goal: Maintain weight.');
    expect(text).toMatch(/2[,.]?011 kcal\/day/);
    expect(text).toContain('50–93 g');
    expect(screen.queryByLabelText(/calories\/day/i)).toBeNull();
    expect(profile.calculate).not.toHaveBeenCalled();
    expect(button().disabled).toBe(false);
  });

  it('asks an account without a health profile to add one and cannot create a plan', async () => {
    profile.getHealth.mockRejectedValue(new ApiError(404, 'health_profile_not_found', 'x'));
    show();
    expect((await screen.findByRole('link', { name: 'Add one' })).getAttribute('href')).toBe('/profile');
    expect(button().disabled).toBe(true);
  });

  it('cannot create a plan while the health profile fails to load, and says so', async () => {
    profile.getHealth.mockRejectedValue(new ApiError(503, 'service_unavailable', 'x'));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe(ERROR_TEXT.service_unavailable);
    expect(button().disabled).toBe(true);
  });

  it('calculates a guest’s needs while typing, and never shows those of earlier values', async () => {
    session.role = 'guest';
    show();
    expect(await basis()).toContain('160 cm, 55 kg');
    const weight = screen.getByLabelText('Weight (kg)');
    fireEvent.change(weight, { target: { value: '5' } });
    expect(screen.queryByText('Your details and daily needs')).toBeNull();
    expect(screen.getByText('Enter valid body metrics to see your daily needs.')).toBeTruthy();
    fireEvent.change(weight, { target: { value: '58' } });
    expect(screen.queryByText('Your details and daily needs')).toBeNull();
    expect(await basis()).toContain('160 cm, 58 kg');
    expect(profile.calculate.mock.calls.map(([input]) => input.weightKg)).toEqual([55, 58]);

    fireEvent.click(button());
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledWith({
      days: 3, mealsPerDay: 3, health: { ...person, heightCm: 160 }, preferences: {},
    }));
    expect(profile.getHealth).not.toHaveBeenCalled();
  });

  it('shows why a guest’s details cannot be used before a plan is made', async () => {
    session.role = 'guest';
    profile.calculate.mockRejectedValue(new ApiError(422, 'unlikely_measurements', 'x'));
    show();
    expect((await screen.findByRole('alert', {}, { timeout: 2000 })).textContent).toBe(ERROR_TEXT.unlikely_measurements);
    expect(screen.queryByText('Your details and daily needs')).toBeNull();

    // Trying anyway does not show the same message twice; another problem is shown as well.
    api.create.mockReset().mockRejectedValueOnce(new ApiError(422, 'unlikely_measurements', 'x'))
      .mockRejectedValue(new ApiError(503, 'ml_unavailable', 'x'));
    fireEvent.click(button());
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fireEvent.click(button());
    await vi.waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent))
      .toEqual([ERROR_TEXT.unlikely_measurements, ERROR_TEXT.ml_unavailable]));

    // New details: the old errors are gone.
    profile.calculate.mockResolvedValue(metrics);
    fireEvent.change(screen.getByLabelText('Weight (kg)'), { target: { value: '60' } });
    expect(await basis()).toContain('60 kg');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('MealPlanDetailPage when the plan changed elsewhere (#6)', () => {
  /** The same plan after another tab replaced Stew with Curry. */
  const withDish = (recipeId: number, recipeName: string): MealPlan => ({
    id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom',
    nutritionTargets: null, swapAvailable: true, notes: [], noteCodes: [],
    dayPlans: [{ ...day, items: [day.items[0], { ...day.items[1], recipeId, recipeName }] }],
  } as unknown as MealPlan);
  const changed = () => new ApiError(409, 'meal_plan_changed', 'The meal plan was changed by another request.');

  beforeEach(() => {
    for (const mock of [api.get, api.replaceItem, api.setServings]) mock.mockReset();
    api.get.mockResolvedValueOnce(withDish(2, 'Stew')).mockResolvedValue(withDish(3, 'Curry'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });

  it('says which dish the servings are for, and shows the new dish after a 409', async () => {
    api.setServings.mockRejectedValue(changed());
    fireEvent.change(await screen.findByLabelText('Servings: Stew'), { target: { value: '2' } });
    expect(await screen.findByLabelText('Servings: Curry')).toBeTruthy();
    expect(screen.getByText(ERROR_TEXT.meal_plan_changed)).toBeTruthy();
    expect(api.setServings).toHaveBeenCalledWith('p1', 'b', 2, 2);
  });

  it('shows the new dish when a swap is refused with 409', async () => {
    api.replaceItem.mockRejectedValue(changed());
    await screen.findByText('Stew');
    fireEvent.click(screen.getAllByRole('button', { name: 'Swap dish' })[1]);
    expect(await screen.findByText('Curry')).toBeTruthy();
    expect(screen.getByText(ERROR_TEXT.meal_plan_changed)).toBeTruthy();
  });

  it('says which dish to swap, and after a 409 the next swap is for the new dish', async () => {
    api.replaceItem.mockRejectedValue(changed());
    await screen.findByText('Stew');
    fireEvent.click(screen.getAllByRole('button', { name: 'Swap dish' })[1]);
    await screen.findByText('Curry');
    expect(api.replaceItem).toHaveBeenLastCalledWith('p1', 'b', 2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Swap dish' })[1]);
    await vi.waitFor(() => expect(api.replaceItem).toHaveBeenCalledTimes(2));
    expect(api.replaceItem).toHaveBeenLastCalledWith('p1', 'b', 3);
  });

  it('does not reload the plan after other errors', async () => {
    api.replaceItem.mockRejectedValue(new ApiError(422, 'no_alternative_recipe', 'x'));
    await screen.findByText('Stew');
    fireEvent.click(screen.getAllByRole('button', { name: 'Swap dish' })[1]);
    expect(await screen.findByText(ERROR_TEXT.no_alternative_recipe)).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});

describe('MealPlanDetailPage for a plan without saved restrictions (ch.70)', () => {
  const nutrition = {
    proteinG: 90, fatG: 60, carbohydrateG: 250, saturatedFatG: 18, sodiumMg: 1800,
    proteinPct: 19, fatPct: 29, carbohydratePct: 52, withinTargets: false,
    offTargets: [{ nutrient: 'sodium', direction: 'above' }],
  };
  async function open(swapAvailable: boolean) {
    api.setServings.mockReset().mockReturnValue(new Promise(() => {}));
    api.get.mockReset().mockResolvedValue({
      id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom',
      nutritionTargets: null, swapAvailable, notes: [], noteCodes: [], dayPlans: [{ ...day, nutrition }],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('Stew');
  }

  it('offers no swap, says why, links to a new plan and still changes servings', async () => {
    await open(false);
    expect(screen.queryByRole('button', { name: 'Swap dish' })).toBeNull();
    expect(screen.getByText(/Dishes in this plan can’t be swapped/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'create a new meal plan' }).getAttribute('href')).toBe('/meal-plans');
    expect(screen.getByText(/Not all targets met/).textContent).not.toContain('Swap a dish');
    fireEvent.change(screen.getByLabelText('Servings: Stew'), { target: { value: '2' } });
    await vi.waitFor(() => expect(api.setServings).toHaveBeenCalledWith('p1', 'b', 2, 2));
  });

  it('offers swaps and no warning for other plans', async () => {
    await open(true);
    expect(screen.getAllByRole('button', { name: 'Swap dish' })).toHaveLength(2);
    expect(screen.queryByText(/can’t be swapped/)).toBeNull();
    expect(screen.getByText(/Not all targets met/).textContent).toContain('Swap a dish or change servings.');
  });
});

describe('DayCard target results (ch.78)', () => {
  const targets: NonNullable<MealPlan['nutritionTargets']> = {
    proteinG: { min: 60, max: 100 }, proteinUpperLimitG: 175, fatG: { min: 40, max: 70 },
    carbohydrateG: { min: 200, max: 300 }, saturatedFatMaxG: 20, sodiumMaxMg: 2000,
  };
  const good: DayNutrition = {
    proteinG: 80, fatG: 60, saturatedFatG: 15, carbohydrateG: 250, sodiumMg: 1500,
    proteinPct: 19, fatPct: 29, carbohydratePct: 52, withinTargets: true, offTargets: [],
  };
  const show = (nutrition: Partial<DayNutrition> | null, dayChange: Partial<MealPlanDay> = {}, withTargets = true) =>
    render(
      <MemoryRouter>
        <DayCard plan={{ ...plan, nutritionTargets: withTargets ? targets : null }} replacing={null}
          day={{ ...day, nutrition: nutrition && { ...good, ...nutrition }, ...dayChange }}
          onReplace={() => {}} onServings={() => {}} />
      </MemoryRouter>,
    );
  const row = (name: string) => screen.getByText((_, el) => el?.tagName === 'DT' && el.textContent!.startsWith(`${name} `))
    .closest('div.macro')!;
  const offRows = () => [...document.querySelectorAll('.macro.out dt')].map((dt) => dt.textContent);

  it('does not mark protein between its range and its upper limit (F1)', () => {
    show({ proteinG: 130 });
    expect(offRows()).toEqual([]);
    expect(row('Protein').textContent).toContain('target 60–100 g, up to 175 g is fine');
    expect(screen.getByText('✓ all targets met')).toBeTruthy();
  });

  it('marks protein past the upper limit', () => {
    show({ proteinG: 180, withinTargets: false, offTargets: [{ nutrient: 'protein', direction: 'above' }] });
    expect(row('Protein').textContent).toContain('up to 175 g is fine, above');
    expect(screen.getByText(/Not all targets met: protein too high\./)).toBeTruthy();
  });

  it('shows saturated fat and names it when only it is too high (F2)', () => {
    show({ saturatedFatG: 28, withinTargets: false, offTargets: [{ nutrient: 'saturatedFat', direction: 'above' }] });
    expect(offRows()).toEqual(['Saturated fat 28 g']);
    expect(row('Saturated fat').textContent).toContain('limit 20 g, above');
    expect(screen.getByText(/Not all targets met: saturated fat too high\. Swap a dish/)).toBeTruthy();
  });

  it.each([
    [2500, 25, 'calories too high'],
    [1500, -25, 'calories too low'],
  ])('does not say all targets are met at %i of 2000 kcal (F3)', (totalCalories, deviationPct, text) => {
    show({}, { totalCalories, deviationPct, withinTolerance: false });
    expect(screen.queryByText('✓ all targets met')).toBeNull();
    expect(screen.getByText(new RegExp(`Not all targets met: ${text}\\.`))).toBeTruthy();
  });

  it('explains a rounded amount that equals the limit it is past', () => {
    show({ fatG: 70, withinTargets: false, offTargets: [{ nutrient: 'fat', direction: 'above' }] });
    expect(row('Fat').textContent).toContain('target 40–70 g, just above');
  });

  it('says why there are no totals when a dish has incomplete data (B2)', () => {
    show(null);
    expect(screen.getByText(/incomplete nutrition data, so this day can’t be checked/)).toBeTruthy();
    expect(screen.queryByText(/targets met/)).toBeNull();
  });

  it('gives no verdict without targets, even when calories are off', () => {
    show({ withinTargets: null, offTargets: null }, { withinTolerance: false }, false);
    expect(screen.queryByText(/targets met/)).toBeNull();
    expect(document.querySelectorAll('.macro .range')).toHaveLength(0);
    expect(row('Saturated fat').textContent).toBe('Saturated fat 15 g');
  });
});

describe('MealPlanDetailPage errors of two kinds of change (F4, ch.78)', () => {
  const noDish = () => new ApiError(422, 'no_alternative_recipe', 'x');
  const detail = {
    id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom',
    nutritionTargets: null, swapAvailable: true, notes: [], noteCodes: [], dayPlans: [day],
  } as unknown as MealPlan;

  beforeEach(async () => {
    for (const mock of [api.get, api.replaceItem, api.setServings]) mock.mockReset();
    api.get.mockResolvedValue(detail);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('Stew');
  });
  const swap = () => fireEvent.click(screen.getAllByRole('button', { name: 'Swap dish' })[1]);
  const serve = (value: string) => fireEvent.change(screen.getByLabelText('Servings: Stew'), { target: { value } });
  const idle = () => vi.waitFor(() =>
    expect((screen.getByLabelText('Servings: Stew') as HTMLSelectElement).disabled).toBe(false));

  it('drops a failed swap’s error once servings are changed', async () => {
    api.replaceItem.mockRejectedValue(noDish());
    api.setServings.mockResolvedValue(detail);
    swap();
    await screen.findByText(ERROR_TEXT.no_alternative_recipe);
    await idle();
    serve('2');
    await vi.waitFor(() => expect(screen.queryByText(ERROR_TEXT.no_alternative_recipe)).toBeNull());
  });

  it('shows the newest error, whichever change failed first', async () => {
    api.replaceItem.mockRejectedValue(noDish());
    api.setServings.mockRejectedValue(new ApiError(503, 'ml_unavailable', 'x'));
    swap();
    await screen.findByText(ERROR_TEXT.no_alternative_recipe);
    await idle();
    serve('2');
    await screen.findByText(ERROR_TEXT.ml_unavailable);
    expect(screen.queryByText(ERROR_TEXT.no_alternative_recipe)).toBeNull();
    await idle();
    swap();
    await screen.findByText(ERROR_TEXT.no_alternative_recipe);
    expect(screen.queryByText(ERROR_TEXT.ml_unavailable)).toBeNull();
  });
});
