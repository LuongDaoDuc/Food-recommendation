import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { DayNutrition, DayPotassium, MealPlan, MealPlanDay, MealPlanSummary } from '../api/endpoints';

const session = vi.hoisted(() => ({ role: 'user' }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => session }));
const profile = vi.hoisted(() => ({ getHealth: vi.fn(), calculate: vi.fn() }));
/** Ch.145: the tier of the account decides the longest plan; null = the request fails (no numbers). */
const tier = vi.hoisted(() => ({ value: null as null | 'free' | 'premium' | 'year' }));
const api = vi.hoisted(() => ({
  list: vi.fn(), remove: vi.fn(), get: vi.fn(), replaceItem: vi.fn(), setServings: vi.fn(), create: vi.fn(),
  replaceSideFood: vi.fn(), itemChoices: vi.fn(), photos: async () => ({ items: [] }),
}));
const recipes = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  mealPlanApi: api,
  profileApi: profile,
  subscriptionApi: {
    mine: async () => {
      if (!tier.value) throw new Error('no subscription in this test');
      return {
        tier: tier.value === 'free' ? 'free' : 'premium', maxPlanDays: { free: 7, premium: 14, year: 28 }[tier.value],
        freeMonthlyPlans: 4, freeMaxPlanDays: 7, premiumMaxPlanDays: 14, yearMaxPlanDays: 28, freePlansAvoided: 2,
        premiumPlansAvoided: 5, plans: [], paymentsOpen: true, current: null, usedThisMonth: 0,
        remaining: tier.value === 'free' ? 4 : null, resetsOn: '2027-01-01', history: [],
      };
    },
    plans: vi.fn(),
    cancel: vi.fn(),
  },
  recipeApi: recipes,
}));
import { ERROR_TEXT } from '../errors';
import { DayCard, DayPager, DayTabs, MealPlanDetailPage, MealPlansPage, RatingsNote, topSources } from './MealPlansPage';
import { ADJUSTED_PORTIONS_WARNING } from '../planExport';
import { sideFoodPhoto } from '../sideFoodPhotos';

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
    renderPage('/meal-plans?page=2');
    await screen.findByText('From start-21');
    // Ch.148: asked in place; Cancel keeps the plan, Delete removes it.
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('group', { name: 'Delete this meal plan?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Delete this meal plan?' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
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
    id: 'plan-21', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'maintain', strategy: 'slot-greedy+macro+portions',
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
    expect(facts.textContent).toBe('1 day × 3 meals Maintain weight');
    expect(facts.textContent).not.toContain('·');
    // Ch.119: the daily target is the big number beside the title.
    expect(document.querySelector('.plan-kcal')!.textContent).toBe('2,000kcal a day, within ±5%');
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
    // Ch.148: a guest's body metrics start empty; type the same body as before.
    if (session.role === 'guest') {
      fireEvent.change(screen.getByLabelText('Gender'), { target: { value: 'female' } });
      fireEvent.change(screen.getByLabelText('Age (18–45)'), { target: { value: '28' } });
      fireEvent.change(screen.getByLabelText('Height (cm, 120–230)'), { target: { value: '160' } });
      fireEvent.change(screen.getByLabelText('Weight (kg, 30–300)'), { target: { value: '55' } });
    }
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
    const weight = screen.getByLabelText('Weight (kg, 30–300)');
    fireEvent.change(weight, { target: { value: '5' } });
    expect(screen.queryByText('Your details and daily needs')).toBeNull();
    expect(screen.getByText('Enter valid body metrics to see your daily needs.')).toBeTruthy();
    fireEvent.change(weight, { target: { value: '58' } });
    expect(screen.queryByText('Your details and daily needs')).toBeNull();
    expect(await basis()).toContain('160 cm, 58 kg');
    expect(profile.calculate.mock.calls.map(([input]) => input.weightKg)).toEqual([55, 58]);

    fireEvent.click(button());
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledWith({
      days: 3, mealsPerDay: 3, health: { ...person, heightCm: 160, conditions: [] }, preferences: {},
    }));
    expect(profile.getHealth).not.toHaveBeenCalled();
  });

  it('locks the button with many conditions until the person agrees to ask a doctor (ch.127)', async () => {
    profile.getHealth.mockResolvedValue({ ...person, ...metrics, conditions: ['hypertension', 'gout', 'fatty_liver'] });
    show();
    const tick = await screen.findByRole('checkbox', { name: /I will ask a doctor/ });
    expect(document.querySelector('[data-doctor-warning]')!.textContent).toContain('You chose 3 health conditions');
    expect(button().disabled).toBe(true);
    fireEvent.submit(button().closest('form')!);
    expect(api.create).not.toHaveBeenCalled();
    fireEvent.click(tick);
    expect(button().disabled).toBe(false);
  });

  it('lets a guest plan at most 3 days and an account up to 7 (ch.93)', async () => {
    session.role = 'guest';
    show();
    const guestDays = screen.getByLabelText(/^Number of days/) as HTMLInputElement;
    expect(guestDays.max).toBe('3');
    expect(screen.getByText('Up to 3 days in the trial, 7 with an account.')).toBeTruthy();
    fireEvent.change(guestDays, { target: { value: '4' } });
    expect(guestDays.validity.rangeOverflow).toBe(true);
    fireEvent.click(button());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.create).not.toHaveBeenCalled();
    cleanup();

    session.role = 'user';
    show();
    expect((screen.getByLabelText('Number of days') as HTMLInputElement).max).toBe('7');
  });

  it('ch.145: Free plans up to 7 days, Premium up to 14, both numbers from the API', async () => {
    session.role = 'user';
    tier.value = 'free';
    try {
      show();
      expect(await screen.findByText('Up to 7 days; Premium plans can have up to 14.')).toBeTruthy();
      expect((screen.getByLabelText(/^Number of days/) as HTMLInputElement).max).toBe('7');
      cleanup();
      tier.value = 'premium';
      show();
      expect(await screen.findByText('Up to 14 days with Premium; 28 with the 12-month plan.')).toBeTruthy();
      expect((screen.getByLabelText(/^Number of days/) as HTMLInputElement).max).toBe('14');
      cleanup();
      // Ch.166: the 12-month plan.
      tier.value = 'year';
      show();
      expect(await screen.findByText('Up to 28 days with your 12-month plan.')).toBeTruthy();
      expect((screen.getByLabelText(/^Number of days/) as HTMLInputElement).max).toBe('28');
    } finally {
      tier.value = null;
    }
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
    fireEvent.change(screen.getByLabelText('Weight (kg, 30–300)'), { target: { value: '60' } });
    expect(await basis()).toContain('60 kg');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('MealPlanDetailPage when the plan changed elsewhere (#6)', () => {
  /** The same plan after another tab replaced Stew with Curry. */
  const withDish = (recipeId: number, recipeName: string): MealPlan => ({
    id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom', strategy: 'slot-greedy+macro+portions',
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
    expect(api.setServings).toHaveBeenCalledWith('p1', 'b', 2, 2, true);
  });

  it('shows the new dish when a swap is refused with 409', async () => {
    api.replaceItem.mockRejectedValue(changed());
    await screen.findByText('Stew');
    fireEvent.click(screen.getAllByRole('button', { name: /^Swap dish: / })[1]);
    expect(await screen.findByText('Curry')).toBeTruthy();
    expect(screen.getByText(ERROR_TEXT.meal_plan_changed)).toBeTruthy();
  });

  it('says which dish to swap, and after a 409 the next swap is for the new dish', async () => {
    api.replaceItem.mockRejectedValue(changed());
    await screen.findByText('Stew');
    fireEvent.click(screen.getAllByRole('button', { name: /^Swap dish: / })[1]);
    await screen.findByText('Curry');
    expect(api.replaceItem).toHaveBeenLastCalledWith('p1', 'b', 2);
    fireEvent.click(screen.getAllByRole('button', { name: /^Swap dish: / })[1]);
    await vi.waitFor(() => expect(api.replaceItem).toHaveBeenCalledTimes(2));
    expect(api.replaceItem).toHaveBeenLastCalledWith('p1', 'b', 3);
  });

  it('does not reload the plan after other errors', async () => {
    api.replaceItem.mockRejectedValue(new ApiError(422, 'no_alternative_recipe', 'x'));
    await screen.findByText('Stew');
    fireEvent.click(screen.getAllByRole('button', { name: /^Swap dish: / })[1]);
    expect(await screen.findByText(ERROR_TEXT.no_alternative_recipe)).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});

describe('MealPlanDetailPage adjusts other dishes (ch.94, warning per day from ch.108)', () => {
  const planWith = (servings: [number, number], suggested: [number, number] | null = [1.5, 1]): MealPlan => ({
    id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain',
    strategy: 'slot-greedy', nutritionTargets: null, swapAvailable: true, notes: [], noteCodes: [],
    dayPlans: [{
      ...day,
      items: [0, 1].map((i) => ({
        ...day.items[i], servings: servings[i], ...(suggested ? { suggestedServings: suggested[i] } : {}),
      })),
    }],
  } as unknown as MealPlan);
  const show = (plan: MealPlan) => {
    api.get.mockReset().mockResolvedValue(plan);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  beforeEach(() => {
    api.setServings.mockReset().mockResolvedValue(planWith([2, 0.75]));
  });

  it('offers quarter servings and, inside the day, says which dishes differ from the suggestion, with the warning', async () => {
    show(planWith([1.5, 1]));
    const select = await screen.findByLabelText('Servings: Oats') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2']);
    expect(screen.queryByText(ADJUSTED_PORTIONS_WARNING)).toBeNull();
    fireEvent.change(select, { target: { value: '2' } });
    const note = await screen.findByText(/changed from the suggestion:/);
    expect(note.textContent).toBe('Servings changed from the suggestion: Breakfast Oats 1.5 → 2 servings; Lunch Stew 1 → 0.75 servings.');
    expect(note.closest('article.day')).toBeTruthy();
    expect(screen.getByText(ADJUSTED_PORTIONS_WARNING)).toBeTruthy();
    expect(api.setServings).toHaveBeenCalledWith('p1', 'a', 2, 1, true);
  });

  it('keeps the warning after a reload and drops it once the servings are back to the suggestion', async () => {
    api.setServings.mockResolvedValue(planWith([1.5, 1]));
    show(planWith([2, 1]));
    expect(await screen.findByText(ADJUSTED_PORTIONS_WARNING)).toBeTruthy();
    const box = screen.getByRole('checkbox', { name: /adjust the other dishes/ });
    fireEvent.click(box);
    fireEvent.change(screen.getByLabelText('Servings: Oats'), { target: { value: '1.5' } });
    await vi.waitFor(() => expect(api.setServings).toHaveBeenCalledWith('p1', 'a', 1.5, 1, false));
    await vi.waitFor(() => expect(screen.queryByText(ADJUSTED_PORTIONS_WARNING)).toBeNull());
  });

  it('shows no warning without suggested servings (plans read from an older Backend)', async () => {
    show(planWith([2, 0.75], null));
    await screen.findByLabelText('Servings: Oats');
    expect(screen.queryByText(ADJUSTED_PORTIONS_WARNING)).toBeNull();
  });
});

describe('DayCard with a potassium limit from a doctor (ch.129)', () => {
  const show = (potassium: DayPotassium | null) => render(
    <MemoryRouter>
      <DayCard plan={plan} day={day} replacing={null} onReplace={() => {}} onServings={() => {}}
        micronutrients={{ dayIndex: 0, dishes: 2, dishesWithEstimate: 2, estimatedFromDishesWithEstimate: {}, potassium }} />
    </MemoryRouter>,
  ).container.querySelector('[data-potassium]');

  it('shows nothing without a limit, and the result of the API with one', () => {
    expect(show(null)).toBeNull();
    cleanup();
    const within = show({ limitMg: 2000, mg: 1840, dishesWithoutFigure: 0, status: 'within' })!;
    expect(within.textContent).toContain('Potassium 1,840 mg');
    expect(within.textContent).toContain('Limit 2,000 mg');
    expect(within.textContent).toContain('estimates');
    expect(within.querySelector('.warn, .out')).toBeNull();
    cleanup();
    const unknown = show({ limitMg: 2000, mg: 900, dishesWithoutFigure: 1, status: 'unknown' })!;
    expect(unknown.querySelector('.warn')!.textContent).toContain('1 dish has no figure for potassium, so the day has more than this.');
    cleanup();
    const above = show({ limitMg: 2000, mg: 2300, dishesWithoutFigure: 2, status: 'above' })!;
    expect(above.querySelector('.out')).toBeTruthy();
    expect(above.querySelector('.warn')!.textContent).toContain('above the limit from your doctor');
    expect(above.textContent).toContain('2 dishes have no figure');
  });
});

describe('MealPlanDetailPage export (ch.94)', () => {
  it('lets a Guest download the plan as Excel and as text', async () => {
    session.role = 'guest';
    api.get.mockReset().mockResolvedValue({
      id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain',
      strategy: 'slot-greedy', nutritionTargets: null, swapAvailable: true, notes: [], noteCodes: [], dayPlans: [day], potassiumLimitMg: 2000,
    } as unknown as MealPlan);
    const blobs: Blob[] = [];
    const names: string[] = [];
    const created = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:x'; });
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // ch.114: the recipe details are loaded first (one failed: the file says so).
    recipes.get.mockReset().mockImplementation(async (id: number) => {
      if (id === 2) throw new Error('offline');
      return { id, ingredients: ['oats'], ingredientLines: null, steps: ['stir the oats'], servings: 1 };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Download Excel (.xlsx)' }));
    await waitFor(() => expect(names).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Download text (.txt)' }));
    await waitFor(() => expect(names).toEqual(['meal-plan-2026-12-01.xlsx', 'meal-plan-2026-12-01.txt']));
    // A loaded recipe is cached for the second file; the one that failed is tried again.
    expect(recipes.get.mock.calls.map(([id]) => id).sort()).toEqual([1, 2, 2]);
    expect(blobs[0].type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const zip = new Uint8Array(await blobs[0].arrayBuffer());
    expect([...zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = await blobs[1].text();
    expect(text).toContain('Breakfast: Oats, 1.5 servings, 450 kcal');
    expect(text).toContain('Potassium limit from your doctor: 2,000 mg a day.');
    expect(text).toContain('    Steps:\r\n      1. stir the oats');
    expect(text).toContain('The ingredients and steps of this dish could not be loaded.');
    click.mockRestore();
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
      id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom', strategy: 'slot-greedy+macro+portions',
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
    expect(screen.queryByRole('button', { name: /^Swap dish: / })).toBeNull();
    expect(screen.getByText(/Dishes in this plan can’t be swapped/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'create a new meal plan' }).getAttribute('href')).toBe('/meal-plans');
    expect(screen.getByText(/Not all targets met/).textContent).not.toContain('Swap a dish');
    fireEvent.change(screen.getByLabelText('Servings: Stew'), { target: { value: '2' } });
    await vi.waitFor(() => expect(api.setServings).toHaveBeenCalledWith('p1', 'b', 2, 2, true));
  });

  it('offers swaps and no warning for other plans', async () => {
    await open(true);
    expect(screen.getAllByRole('button', { name: /^Swap dish: / })).toHaveLength(2);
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
    expect(row('Protein').textContent).toContain('Target 60–100 g, up to 175 g is fine');
    expect(screen.getByText('All targets met')).toBeTruthy();
  });

  it('ch153-154: the phone strip names an off-target amount; its one button folds and opens the label', () => {
    show({ sodiumMg: 2400, withinTargets: false, offTargets: [{ nutrient: 'sodium', direction: 'above' }] });
    const strip = document.querySelector('[data-day-strip]')!;
    expect(strip.querySelector('.warn')!.textContent).toBe('Sodium 2,400 mg above');
    expect(strip.textContent).toContain('Saturated fat 15 g');
    const label = document.querySelector('.day-label')!;
    expect(label.hasAttribute('data-folded')).toBe(true);
    // Ch.154: one control, in the strip; none inside the label (it showed on wide screens and did nothing).
    expect(label.querySelectorAll('button')).toHaveLength(0);
    const toggle = screen.getByRole('button', { name: 'Show the nutrition label' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(label.id);
    fireEvent.click(toggle);
    expect(label.hasAttribute('data-folded')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Hide the nutrition label' }));
    expect(label.hasAttribute('data-folded')).toBe(true);
  });

  it('ch154: a day without complete totals is never folded (there is no strip to open it)', () => {
    show(null);
    expect(document.querySelector('[data-day-strip]')).toBeNull();
    expect(document.querySelector('.day-label')!.hasAttribute('data-folded')).toBe(false);
  });

  it('marks protein past the upper limit', () => {
    show({ proteinG: 180, withinTargets: false, offTargets: [{ nutrient: 'protein', direction: 'above' }] });
    expect(row('Protein').textContent).toContain('up to 175 g is fine, above');
    expect(screen.getByText(/Not all targets met: protein too high\./)).toBeTruthy();
  });

  it('shows saturated fat and names it when only it is too high (F2)', () => {
    show({ saturatedFatG: 28, withinTargets: false, offTargets: [{ nutrient: 'saturatedFat', direction: 'above' }] });
    expect(offRows()).toEqual(['Saturated fat 28 g']);
    expect(row('Saturated fat').textContent).toContain('Limit 20 g, above');
    expect(screen.getByText(/Not all targets met: saturated fat too high\. Swap a dish/)).toBeTruthy();
  });

  it.each([
    [2500, 25, 'calories too high'],
    [1500, -25, 'calories too low'],
  ])('does not say all targets are met at %i of 2000 kcal (F3)', (totalCalories, deviationPct, text) => {
    show({}, { totalCalories, deviationPct, withinTolerance: false });
    expect(screen.queryByText('All targets met')).toBeNull();
    expect(screen.getByText(new RegExp(`Not all targets met: ${text}\\.`))).toBeTruthy();
  });

  it('explains a rounded amount that equals the limit it is past', () => {
    show({ fatG: 70, withinTargets: false, offTargets: [{ nutrient: 'fat', direction: 'above' }] });
    expect(row('Fat').textContent).toContain('Target 40–70 g, just above');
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
    id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'custom', strategy: 'slot-greedy+macro+portions',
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
  const swap = () => fireEvent.click(screen.getAllByRole('button', { name: /^Swap dish: / })[1]);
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

describe('RatingsNote (ch.93)', () => {
  const note = (strategy: string) => {
    render(<MemoryRouter><RatingsNote strategy={strategy} /></MemoryRouter>);
    return document.querySelector('[data-ratings-note]')!.textContent!;
  };

  it('says a plan made with 4-5 star ratings is personalised', () => {
    expect(note('slot-greedy+liked+macro+portions')).toMatch(/^Personalised: this plan favours recipes similar/);
  });

  it('tells an account without high ratings how to personalise plans, with a link to recipes', () => {
    expect(note('slot-greedy+macro+portions')).toMatch(/^Not personalised yet: rate recipes/);
    expect(screen.getByRole('link', { name: 'Find recipes' }).getAttribute('href')).toBe('/recipes');
  });
});

describe('DayCard side foods (ch.111)', () => {
  const side = {
    key: 'milk_skim', fdcId: 171269, name: 'Skim milk, vitamin D added', portion: '1 cup', portions: 2, grams: 490,
    calories: 166, proteinG: 16.6, fatG: 0.5, carbohydrateG: 24.3, saturatedFatG: 0.3, sodiumMg: 206, fiberG: 0, sugarG: 24.6,
    alternatives: [{ key: 'soymilk', fdcId: 172456, name: 'Soy milk, calcium and vitamin D added', portion: '1 cup',
      portions: 1.5, grams: 364.5, calories: 156 }],
  };

  it('lists the side foods with their amounts, calories and alternatives, and says they are counted', () => {
    const withSides = { ...day, sideFoods: [side] };
    render(<MemoryRouter><DayCard plan={{ ...plan, sideFoodShare: 0.1 } as MealPlan} day={withSides} replacing={null}
      onReplace={() => {}} onServings={() => {}} /></MemoryRouter>);
    const row = document.querySelector('[data-side-food="milk_skim"]')!;
    expect(row.textContent).toContain('Side food');
    expect(row.textContent).toContain('Skim milk, vitamin D added');
    expect(row.textContent).toContain('2 × 1 cup');
    expect(row.textContent).toContain('166 kcal');
    // ch.115: one alternative per line, "Name: amount, kcal"; no "·" between name and amount
    const alternatives = row.querySelector('[data-side-alternatives]')!;
    expect(alternatives.querySelector('summary')!.textContent).toBe('Or instead (1)');
    expect([...alternatives.querySelectorAll('li')].map((li) => li.textContent))
      .toEqual(['Soy milk, calcium and vitamin D added: 1.5 × 1 cup, 156 kcal']);
    expect(row.querySelector('.side-food-amount')!.textContent).toBe('2 × 1 cup');
    expect(row.textContent).not.toContain('·');
    expect(document.querySelector('.side-food-note')!.textContent).toContain('about 10% of the day’s calories');
    // ch.113d: vitamin K reminder for people taking warfarin (MedlinePlus)
    expect(document.querySelector('.side-food-note')!.textContent).toContain('If you take warfarin');
    // Side foods have no swap or servings control.
    expect(row.querySelector('button, select')).toBeNull();
  });

  it('says when an alternative also needs more of the other side food (ch.112)', () => {
    const adjusted = {
      ...side,
      alternatives: [{ key: 'uv_mushrooms', fdcId: 1, name: 'Mushrooms exposed to UV light', portion: '1 cup whole',
        portions: 1, grams: 86, calories: 19,
        adjust: { key: 'almonds', name: 'Almonds', portion: '1 oz (23 almonds)', portions: 2, grams: 56.7, calories: 328 } }],
    };
    render(<MemoryRouter><DayCard plan={{ ...plan, sideFoodShare: 0.1 } as MealPlan} day={{ ...day, sideFoods: [adjusted] }}
      replacing={null} onReplace={() => {}} onServings={() => {}} /></MemoryRouter>);
    expect(document.querySelector('[data-side-alternatives] li')!.textContent).toBe(
      'Mushrooms exposed to UV light: 1 × 1 cup whole, 19 kcal, with Almonds raised to 2 × 1 oz (23 almonds)',
    );
  });

  it('has a photo labelled as an illustration, with its credit (ch.114)', () => {
    render(<MemoryRouter><DayCard plan={{ ...plan, sideFoodShare: 0.1 } as MealPlan} day={{ ...day, sideFoods: [side] }}
      replacing={null} onReplace={() => {}} onServings={() => {}} /></MemoryRouter>);
    const row = document.querySelector('[data-side-food="milk_skim"]')!;
    const thumb = row.querySelector('[data-side-photo="milk_skim"]');
    if (sideFoodPhoto('milk_skim')) {
      expect(thumb!.querySelector('img')!.getAttribute('src')).toMatch(/^\/side-food-photos\/.+\.jpg$/);
      expect(thumb!.textContent).toBe('Illustration');
      expect(document.querySelector('[data-side-photo-credits]')!.textContent).toContain('From Wikimedia Commons, cropped and resized.');
    } else {
      expect(row.querySelector('.no-photo')!.textContent).toBe('No photo');
    }
  });

  it('swaps a side food on request and shows when it is being swapped (ch.114)', () => {
    const onReplaceSide = vi.fn();
    const withTwo = { ...day, sideFoods: [side, { ...side, key: 'banana', name: 'Banana', alternatives: [] }] };
    const { rerender } = render(<MemoryRouter><DayCard plan={{ ...plan, sideFoodShare: 0.1 } as MealPlan} day={withTwo}
      replacing={null} onReplace={() => {}} onReplaceSide={onReplaceSide} onServings={() => {}} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Swap side food: Banana' }));
    expect(onReplaceSide).toHaveBeenCalledWith('banana');
    rerender(<MemoryRouter><DayCard plan={{ ...plan, sideFoodShare: 0.1 } as MealPlan} day={withTwo}
      replacing="side:0:banana" onReplace={() => {}} onReplaceSide={onReplaceSide} onServings={() => {}} /></MemoryRouter>);
    const busy = document.querySelector('[data-swap-side="banana"]') as HTMLButtonElement;
    expect(busy.textContent).toBe('Swapping…');
    expect(busy.disabled).toBe(true);
    expect((document.querySelector('[data-swap-side="milk_skim"]') as HTMLButtonElement).disabled).toBe(true);
    // Not on plans that cannot be changed.
    rerender(<MemoryRouter><DayCard plan={{ ...plan, swapAvailable: false, sideFoodShare: 0.1 } as MealPlan} day={withTwo}
      replacing={null} onReplace={() => {}} onReplaceSide={onReplaceSide} onServings={() => {}} /></MemoryRouter>);
    expect(document.querySelector('[data-swap-side]')).toBeNull();
  });

  it('shows nothing for plans without side foods', () => {
    render(<MemoryRouter><DayCard plan={plan} day={day} replacing={null} onReplace={() => {}} onServings={() => {}} /></MemoryRouter>);
    expect(document.querySelector('[data-side-food]')).toBeNull();
    expect(document.querySelector('.side-food-note')).toBeNull();
  });
});

describe('Meal plan page D+ (ch.119)', () => {
  const nutrition: DayNutrition = {
    proteinG: 90, fatG: 60, saturatedFatG: 15, carbohydrateG: 250, sodiumMg: 1500,
    proteinPct: 19, fatPct: 29, carbohydratePct: 52, withinTargets: true, offTargets: [],
  };
  const withNutrition = (d: MealPlanDay): MealPlanDay => ({
    ...d,
    nutrition,
    items: d.items.map((item, i) => ({
      ...item, nutrition: { proteinG: 20 + 10 * i, fatG: 10, saturatedFatG: 3, carbohydrateG: 50, sodiumMg: 400 + 100 * i },
    })),
  });
  const twoDays = (): MealPlan => ({
    id: 'p1', startDate: '2026-12-01', days: 2, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain',
    strategy: 'slot-greedy+macro+portions', swapAvailable: true, notes: [], noteCodes: [],
    nutritionTargets: {
      proteinG: { min: 60, max: 100 }, proteinUpperLimitG: 175, fatG: { min: 40, max: 70 },
      carbohydrateG: { min: 200, max: 300 }, saturatedFatMaxG: 20, sodiumMaxMg: 2000,
    },
    dayPlans: [
      withNutrition(day),
      { ...withNutrition(day), dayIndex: 1, date: '2026-12-02', totalCalories: 2300, deviationPct: 15, withinTolerance: false,
        items: withNutrition(day).items.map((item) => ({ ...item, id: `${item.id}2`, recipeId: item.recipeId + 10, recipeName: `${item.recipeName} two` })) },
    ],
  } as unknown as MealPlan);
  function open(p: MealPlan) {
    api.get.mockReset().mockResolvedValue(p);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  const panel = (i: number) => document.getElementById(`day-panel-${i}`)!;

  it('ch155: jumps to the first day that misses a target, and N / P move between days', async () => {
    open(twoDays());
    const tabs = await screen.findAllByRole('tab');
    fireEvent.click(screen.getByRole('button', { name: 'Go to day 2, which misses a target' }));
    await waitFor(() => expect(tabs[1].getAttribute('aria-selected')).toBe('true'));
    // Ch.156: a single key acts only on a day tab or inside a day (WCAG 2.1.4), not elsewhere on the page.
    fireEvent.keyDown(document.body, { key: 'p' });
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tabs[1], { key: 'p' });
    await waitFor(() => expect(tabs[0].getAttribute('aria-selected')).toBe('true'));
    fireEvent.keyDown(panel(0), { key: 'N' });
    await waitFor(() => expect(tabs[1].getAttribute('aria-selected')).toBe('true'));
    // Not while typing in a field.
    fireEvent.keyDown(screen.getAllByLabelText(/^Servings:/)[0], { key: 'p' });
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-day-keys]')!.textContent).toBe('Keys on a day or its tab: N next day, P previous day.');
  });

  it('ch155: "More options" holds Choose own dish, Save and Do not suggest', async () => {
    api.itemChoices.mockReset().mockResolvedValue({ itemId: 'a', recipeId: 1, dayOnTarget: true, choices: [] });
    open(twoDays());
    await screen.findAllByRole('tab');
    expect(screen.queryByRole('button', { name: /^Save or stop suggesting/ })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'More options: Oats' })[0]);
    const row = document.querySelector('.dish-marks-row')!;
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Choose own dish: Oats' }));
    await waitFor(() => expect(api.itemChoices).toHaveBeenCalledWith('p1', 'a', 1));
    expect(document.querySelector('.dish-marks-row')).toBeNull();
  });

  it('shows one day at a time, with each tab giving the day’s result', async () => {
    open(twoDays());
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      // Ch.147: one short word per tab; the day itself names the missed targets.
      'Day 11,950 kcalOn target',
      'Day 22,300 kcalOff target',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(panel(0).hidden).toBe(false);
    expect(panel(1).hidden).toBe(true);
    fireEvent.click(tabs[1]);
    expect(panel(0).hidden).toBe(true);
    expect(panel(1).hidden).toBe(false);
    // Arrow keys move along the tabs and wrap round.
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' });
    expect(panel(0).hidden).toBe(false);
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('ch.147: a long plan says which day is shown and lists every day at a glance', async () => {
    const p = twoDays();
    // Four days: the two days of the fixture twice, with their own ids and dates.
    const more = p.dayPlans.map((d, i) => ({
      ...d, dayIndex: i + 2, date: `2026-12-0${i + 3}`,
      items: d.items.map((item) => ({ ...item, id: `${item.id}-b` })),
    }));
    open({ ...p, days: 4, dayPlans: [...p.dayPlans, ...more] });
    await screen.findAllByRole('tab');
    expect(document.querySelector('.day-position')?.textContent).toBe('Day 1 of 4');
    const glance = document.querySelector('.plan-glance') as HTMLElement;
    const rows = within(glance).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      'Day 1 1 Dec1,950 kcalAll targets metMet',
      'Day 2 2 Dec2,300 kcalOff target: calories too highOff target',
      'Day 3 3 Dec1,950 kcalAll targets metMet',
      'Day 4 4 Dec2,300 kcalOff target: calories too highOff target',
    ]);
    fireEvent.click(within(glance).getByRole('button', { name: 'Day 3' }));
    expect(panel(2).hidden).toBe(false);
    expect(panel(0).hidden).toBe(true);
    expect(document.querySelector('.day-position')?.textContent).toBe('Day 3 of 4');
  });

  it('has no tabs for a one-day plan', async () => {
    const p = twoDays();
    open({ ...p, days: 1, dayPlans: [p.dayPlans[0]] });
    await screen.findByRole('link', { name: 'Oats' });
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(panel(0).hidden).toBe(false);
  });

  it('lists the dishes and side foods that give most of a nutrient, as eaten', () => {
    const d = withNutrition(day);
    const side = { key: 'yogurt', name: 'Yogurt', proteinG: 25, fatG: 1, saturatedFatG: 0.5, carbohydrateG: 9, sodiumMg: 90 };
    const top = topSources({ ...d, sideFoods: [side as never] }, (n) => n.proteinG, 'g', (item) => item.recipeName);
    expect(top).toEqual([
      { name: 'Stew', lang: 'en', amount: '30 g' },
      { name: 'Yogurt', lang: 'en', amount: '25 g' },
      { name: 'Oats', lang: 'en', amount: '20 g' },
    ]);
    // A dish without complete data is left out rather than counted as 0.
    const partial = { ...d, items: [d.items[0], { ...d.items[1], nutrition: null }] };
    expect(topSources(partial, (n) => n.sodiumMg, 'mg', (item) => item.recipeName).map((s) => s.name)).toEqual(['Oats']);
  });

  it('says what a swap did to the day, then clears it on the next change', async () => {
    const p = twoDays();
    open(p);
    await screen.findAllByRole('tab');
    const swapped = structuredClone(p);
    swapped.dayPlans[0].items[1] = { ...swapped.dayPlans[0].items[1], recipeId: 9, recipeName: 'Lentil curry' };
    swapped.dayPlans[0].totalCalories = 2010;
    api.replaceItem.mockReset().mockResolvedValue(swapped);
    fireEvent.click(screen.getByRole('button', { name: 'Swap dish: Stew' }));
    const note = await screen.findByRole('status');
    expect(note.textContent).toBe('Day 1: Stew replaced by Lentil curry. Day total 1,950 kcal → 2,010 kcal. All targets met. Undo');
    // Ch.148: Undo puts the earlier dish back through "Choose own dish".
    api.replaceItem.mockReset().mockResolvedValue(p);
    fireEvent.click(screen.getByRole('button', { name: 'Undo: put Stew back' }));
    await vi.waitFor(() => expect(api.replaceItem).toHaveBeenCalledWith(expect.any(String), 'b', 9, 2));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Lentil curry replaced by Stew'));
    api.setServings.mockReset().mockReturnValue(new Promise(() => {}));
    fireEvent.change(screen.getByLabelText('Servings: Oats'), { target: { value: '2' } });
    await waitFor(() => expect(document.querySelector('[data-change-note]')).toBeNull());
  });
});

describe('Choose own dish (ch.121)', () => {
  const onePlan = (): MealPlan => ({
    id: 'p1', startDate: '2026-12-01', days: 1, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain',
    strategy: 'slot-greedy+macro+portions', swapAvailable: true, notes: [], noteCodes: [], nutritionTargets: null,
    dayPlans: [day],
  } as unknown as MealPlan);
  const choice = (i: number) => ({
    recipeId: 100 + i, name: `Dish ${i}`, category: 'main_dish', minutes: 30, cuisines: [],
    caloriesPerServing: 400, servings: i === 1 ? 2 : 1, calories: i === 1 ? 800 : 400, imageUrl: null, illustration: null,
  });
  function open() {
    api.get.mockReset().mockResolvedValue(onePlan());
    api.replaceItem.mockReset();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/meal-plans/p1']}>
          <Routes><Route path="/meal-plans/:id" element={<MealPlanDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('lists five dishes first, then the rest, and swaps in the one picked', async () => {
    api.itemChoices.mockReset().mockResolvedValue({
      itemId: 'b', recipeId: 2, dayOnTarget: true, choices: Array.from({ length: 7 }, (_, i) => choice(i + 1)),
    });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'More options: Stew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose own dish: Stew' }));
    await screen.findByText('Dish 1');
    expect(api.itemChoices).toHaveBeenCalledWith('p1', 'b', 2);
    expect(document.querySelectorAll('[data-dish-choice]')).toHaveLength(5);
    expect(screen.getByText(/keeps this day on every target/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(document.querySelectorAll('[data-dish-choice]')).toHaveLength(7);

    const swapped = onePlan();
    swapped.dayPlans = [{ ...day, items: [day.items[0], { ...day.items[1], recipeId: 103, recipeName: 'Dish 3' }] }];
    api.replaceItem.mockResolvedValue(swapped);
    fireEvent.click(screen.getByRole('button', { name: 'Choose Dish 3' }));
    await vi.waitFor(() => expect(api.replaceItem).toHaveBeenCalledWith('p1', 'b', 2, 103));
    // The list closes once the meal has the new dish; the change is reported as a swap.
    await waitFor(() => expect(document.querySelector('[data-dish-choices]')).toBeNull());
    expect((await screen.findByRole('status')).textContent).toContain('Stew replaced by Dish 3');
    expect(api.itemChoices).toHaveBeenCalledTimes(1);
  });

  it('says when Undo cannot put the earlier dish back (ch.148)', async () => {
    open();
    const swapped = onePlan();
    swapped.dayPlans = [{ ...day, items: [day.items[0], { ...day.items[1], recipeId: 103, recipeName: 'Dish 3' }] }];
    api.replaceItem.mockResolvedValueOnce(swapped).mockRejectedValueOnce(new ApiError(409, 'dish_choice_unavailable', 'x'));
    fireEvent.click(await screen.findByRole('button', { name: 'Swap dish: Stew' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo: put Stew back' }));
    expect(await screen.findByText(/The earlier dish can’t be put back/)).toBeTruthy();
  });

  it('Swap dish says so when no dish keeps the day on target (ch.121b)', async () => {
    open();
    api.replaceItem.mockRejectedValue(new ApiError(422, 'no_dish_keeps_targets', 'x'));
    fireEvent.click(await screen.findByRole('button', { name: 'Swap dish: Stew' }));
    expect(await screen.findByText(ERROR_TEXT.no_dish_keeps_targets)).toBeTruthy();
    expect(screen.getByText('Stew')).toBeTruthy();
  });

  it('says so when no dish keeps the day on target', async () => {
    api.itemChoices.mockReset().mockResolvedValue({ itemId: 'b', recipeId: 2, dayOnTarget: true, choices: [] });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'More options: Stew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose own dish: Stew' }));
    expect(await screen.findByText('No other dish keeps this day on every target. Keep Stew, or change servings.')).toBeTruthy();
  });

  it('asks for the list again when the picked dish no longer fits', async () => {
    api.itemChoices.mockReset().mockResolvedValue({ itemId: 'b', recipeId: 2, dayOnTarget: false, choices: [choice(1)] });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'More options: Stew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose own dish: Stew' }));
    expect(await screen.findByText(/takes it further off/)).toBeTruthy();
    api.replaceItem.mockRejectedValue(new ApiError(409, 'dish_choice_unavailable', 'x'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Dish 1' }));
    expect(await screen.findByText(ERROR_TEXT.dish_choice_unavailable)).toBeTruthy();
    await vi.waitFor(() => expect(api.itemChoices).toHaveBeenCalledTimes(2));
  });
});

describe('DayPager (ch.154)', () => {
  const days = [0, 1, 2].map((d) => ({ ...day, dayIndex: d }));
  it('offers the day before and after, and moves focus to the new day tab', async () => {
    const onSelect = vi.fn();
    const tab = document.createElement('button');
    tab.id = 'day-tab-2';
    document.body.appendChild(tab);
    render(<DayPager days={days} index={1} onSelect={onSelect} />);
    expect(screen.getByRole('navigation', { name: 'Other days' }).textContent).toBe('← Day 1Day 3 →');
    fireEvent.click(screen.getByRole('button', { name: 'Day 3' }));
    expect(onSelect).toHaveBeenCalledWith(2);
    await waitFor(() => expect(document.activeElement).toBe(tab));
    tab.remove();
  });
  it('has no "before" on the first day and no "after" on the last', () => {
    const { rerender } = render(<DayPager days={days} index={0} onSelect={() => {}} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Day 2 →']);
    rerender(<DayPager days={days} index={2} onSelect={() => {}} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['← Day 2']);
  });
});

describe('day tabs of a long plan (ch.166)', () => {
  const plan = (n: number, missed: number[] = []) => Array.from({ length: n }, (_, dayIndex) => ({
    dayIndex, totalCalories: 2000, withinTolerance: !missed.includes(dayIndex), nutrition: null, items: [],
  })) as unknown as Parameters<typeof DayTabs>[0]['days'];
  function Tabs({ days, start = 0 }: { days: ReturnType<typeof plan>; start?: number }) {
    const [selected, setSelected] = useState(start);
    return <DayTabs days={days} selected={selected} onSelect={setSelected} />;
  }
  const names = () => screen.getAllByRole('tab').map((tab) => tab.querySelector('b')!.textContent);

  it('28 days: one week of tabs, weeks to choose from, and the keys go on into the next week', async () => {
    render(<Tabs days={plan(28)} start={6} />);
    const weeks = within(screen.getByRole('group', { name: 'Weeks of the plan' })).getAllByRole('button');
    expect(weeks.map((b) => b.textContent)).toEqual(['Week 1 Days 1–7', 'Week 2 Days 8–14', 'Week 3 Days 15–21', 'Week 4 Days 22–28']);
    expect(names()).toEqual(['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5', 'Day 6', 'Day 7']);
    fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' });
    expect(names()[0]).toBe('Day 8');
    expect(screen.getByRole('tab', { selected: true }).textContent).toContain('Day 8');
    await waitFor(() => expect(document.activeElement?.id).toBe('day-tab-7'));
    fireEvent.click(weeks[3]);
    expect(names()).toEqual(['Day 22', 'Day 23', 'Day 24', 'Day 25', 'Day 26', 'Day 27', 'Day 28']);
    expect(weeks[3].getAttribute('aria-pressed')).toBe('true');
  });

  it('up to 14 days every tab is shown, without weeks; a last week may be short', () => {
    render(<Tabs days={plan(14)} />);
    expect(screen.queryByRole('group', { name: 'Weeks of the plan' })).toBeNull();
    expect(names()).toHaveLength(14);
    cleanup();
    render(<Tabs days={plan(15)} start={14} />);
    expect(names()).toEqual(['Day 15']);
    expect(screen.getByRole('button', { name: 'Week 3 Day 15' })).toBeTruthy();
  });
});
