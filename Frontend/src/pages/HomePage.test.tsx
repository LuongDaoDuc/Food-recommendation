import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({ role: 'anonymous', user: null, trial: null, startGuest: vi.fn(), continueGuest: vi.fn() }),
}));
import { HomePage } from './HomePage';

afterEach(cleanup);

describe('HomePage D+ (ch.119)', () => {
  it('keeps every text of the page before ch.119', () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><HomePage /></MemoryRouter></QueryClientProvider>);
    const text = document.body.textContent!;
    for (const kept of [
      'Meal plans that hit your calorie and macro targets',
      'Enter your body metrics once. Food Recommender works out how much energy, protein, fat and carbohydrate you need, then fills 1–7 days with Food.com recipes that fit (up to 3 days in the trial).',
      'Every day of your plan is checked against',
      'Ranges are calculated from your height, weight, age, activity and goal. Swap a dish or change its servings and the day is checked again.',
      'Recommendations that learn from you',
      'Rate the recipes you cook. Suggestions combine your ratings with recipe content and popularity, and skip diets and ingredients you rule out.',
      'Swap one dish, keep the rest',
      "Don't like something in your plan? Replace that dish or set it to 0.25–2 servings without rebuilding the whole plan.",
      'Over 500,000 recipes',
      'Search Food.com recipes by name or ingredient, with steps, photos where available and nutrition per serving.',
      'Nutrition comes from Food.com: grams per serving where published, otherwise converted from % Daily Value. It is not medical advice. Food Recommender is designed for adults aged 18–45.',
    ]) expect(text).toContain(kept);
    for (const nutrient of ['Calories', 'Protein', 'Fat', 'Carbohydrate', 'Fibre', 'Sodium']) {
      expect(screen.getByText(nutrient, { selector: 'dt' })).toBeTruthy();
    }
  });

  it('marks the specimen photos as illustrations and links to how the numbers are calculated', () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><HomePage /></MemoryRouter></QueryClientProvider>);
    expect(screen.getByText('Photos are illustrations of each kind of dish.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'How the numbers are calculated' }).getAttribute('href')).toBe('/methods');
  });
});
