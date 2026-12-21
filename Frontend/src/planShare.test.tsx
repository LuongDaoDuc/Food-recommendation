import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/client';
import type { MealPlan, MealPlanDay } from './api/endpoints';

vi.mock('./auth/AuthProvider', () => ({ useAuth: () => ({ role: 'anonymous' }) }));
const plans = vi.hoisted(() => ({ share: vi.fn(), createShare: vi.fn(), stopShare: vi.fn() }));
const shared = vi.hoisted(() => ({ get: vi.fn(), photos: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return { ...real, mealPlanApi: { ...real.mealPlanApi, ...plans }, sharedPlanApi: shared };
});

import { setLang } from './i18n';
import { SharedPlanPage } from './pages/MealPlansPage';
import { PlanShareBox, shareUrl } from './planShare';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

const TOKEN = 'a'.repeat(43);
const UNTIL = '2027-01-20T08:00:00.000Z';
function renderAt(node: React.ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="/shared/:token" element={node} /><Route path="/" element={node} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('chapter 150: share box on a plan (U20)', () => {
  it('makes a link, shows it once with its end date, and can stop sharing', async () => {
    plans.share.mockResolvedValue({ shared: false, token: null, createdAt: null, expiresAt: null });
    plans.createShare.mockResolvedValue({ shared: true, token: TOKEN, createdAt: UNTIL, expiresAt: UNTIL });
    plans.stopShare.mockResolvedValue(undefined);
    renderAt(<PlanShareBox planId="p1" />);
    expect(await screen.findByText(/blood type and note are not shown/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Make a link' }));
    const box = await screen.findByLabelText<HTMLInputElement>('Link to this meal plan');
    expect(box.value).toBe(shareUrl(TOKEN));
    expect(box.value).toMatch(/\/shared\/a{43}$/);
    expect(screen.getByText(/Copy it now/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
    expect(plans.stopShare).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', { name: 'Stop sharing' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(plans.stopShare).toHaveBeenCalledWith('p1'));
    expect(await screen.findByRole('button', { name: 'Make a link' })).toBeTruthy();
    expect(screen.queryByLabelText('Link to this meal plan')).toBeNull();
  });

  it('ch152: says so when the browser refuses to copy the link', async () => {
    plans.share.mockResolvedValue({ shared: false, token: null, createdAt: null, expiresAt: null });
    plans.createShare.mockResolvedValue({ shared: true, token: TOKEN, createdAt: UNTIL, expiresAt: UNTIL });
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt(<PlanShareBox planId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Make a link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));
    expect(await screen.findByText('Could not copy. Select the link above and copy it yourself.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(shareUrl(TOKEN));
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('after a reload says a link is on without showing it', async () => {
    plans.share.mockResolvedValue({ shared: true, token: null, createdAt: UNTIL, expiresAt: UNTIL });
    renderAt(<PlanShareBox planId="p1" />);
    expect(await screen.findByText(/cannot be shown again/)).toBeTruthy();
    expect(screen.queryByLabelText('Link to this meal plan')).toBeNull();
    // Ch.152: replacing asks first, since the old link stops working.
    plans.createShare.mockResolvedValue({ shared: true, token: TOKEN, createdAt: UNTIL, expiresAt: UNTIL });
    fireEvent.click(screen.getByRole('button', { name: 'Replace the link (the old one stops working)' }));
    expect(plans.createShare).not.toHaveBeenCalled();
    expect(screen.getByText(/Anyone with the old link can no longer open the plan/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Replace the link' }));
    await waitFor(() => expect(plans.createShare).toHaveBeenCalledWith('p1'));
    expect((await screen.findByLabelText<HTMLInputElement>('Link to this meal plan')).value).toBe(shareUrl(TOKEN));
  });
});

const day: MealPlanDay = {
  dayIndex: 0, date: '2026-12-21', targetCalories: 2000, totalCalories: 1980, deviationPct: -1,
  withinTolerance: true, estimatedProteinG: null, nutrition: null,
  items: [{ id: 'a', position: 0, slot: 'lunch', targetCalories: 2000, recipeId: 5, recipeName: 'Bean soup',
    category: null, calories: 1980, caloriesPerServing: 990, servings: 2, score: 1 }],
} as MealPlanDay;
const plan = {
  id: 'p1', name: 'Week one', note: null, startDate: '2026-12-21', days: 1, mealsPerDay: 1, targetDailyCalories: 2000,
  goal: 'maintain', strategy: 'hybrid', nutritionTargets: null, swapAvailable: false, healthConditions: [],
  potassiumLimitMg: null, notes: [], noteCodes: [], dayPlans: [day], createdAt: UNTIL,
} as unknown as MealPlan;

describe('chapter 150: the shared plan page (U20)', () => {
  it('shows the plan read-only, without servings to change or dishes to swap', async () => {
    shared.get.mockResolvedValue(plan);
    shared.photos.mockResolvedValue({ items: [] });
    renderAt(<SharedPlanPage />, `/shared/${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Week one' })).toBeTruthy();
    expect(shared.get).toHaveBeenCalledWith(TOKEN);
    expect(screen.getByText(/Someone shared this meal plan with you/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Bean soup' })).toBeTruthy();
    expect(document.querySelector('.servings-select')).toBeNull();
    expect(screen.queryByRole('button', { name: /Swap dish/ })).toBeNull();
    expect(document.querySelector('[data-plan-share]')).toBeNull();
    expect(document.querySelector('[data-plan-feedback]')).toBeNull();
    // Ch.155: no day could be checked against nutrient targets, so the heading says how the calories came out.
    expect(document.querySelector('[data-plan-summary]')!.textContent).toMatch(/^[01] of 1 day within ±5% of the calorie target$/);
  });

  it('says when a link no longer works', async () => {
    shared.get.mockRejectedValue(new ApiError(404, 'share_link_not_found', 'This link does not exist.'));
    renderAt(<SharedPlanPage />, `/shared/${TOKEN}`);
    expect(await screen.findByText(/it has expired, or its owner stopped sharing/)).toBeTruthy();
  });
});
