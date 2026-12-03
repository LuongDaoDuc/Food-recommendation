import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'user' }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => auth }));
const api = vi.hoisted(() => ({ forUser: vi.fn(), forGuest: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  recommendationApi: api,
}));
import { CalorieTargetNote, RecommendationsPage } from './RecommendationsPage';

afterEach(cleanup);

const show = (requested: boolean, target: number | null) =>
  render(<MemoryRouter><CalorieTargetNote requested={requested} target={target} /></MemoryRouter>);

describe('CalorieTargetNote (ch.58 #2)', () => {
  it('names the per-meal target the list was ranked for', () => {
    const { container } = show(true, 633);
    expect(screen.getByText(/Ranked closer to your target of 633 kcal per meal/)).toBeTruthy();
    expect(container.querySelector('[data-calorie-target="633"]')).not.toBeNull();
  });

  it('says why no target was used and links to the health profile', () => {
    const { container } = show(true, null);
    expect(screen.getByText(/you do not have a health profile yet/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add one' }).getAttribute('href')).toBe('/profile');
    expect(container.querySelector('[data-calorie-target="missing"]')).not.toBeNull();
  });

  it('shows nothing when the option is off', () => {
    const { container } = show(false, null);
    expect(container.textContent).toBe('');
  });
});

describe('Category select (ch.67)', () => {
  const none = { strategy: 'profile', items: [], targetCaloriesPerMeal: null };

  it.each([
    ['user', 'forUser', null],
    ['guest', 'forGuest', 'Recommend'],
  ] as const)('is named "Category" for a %s and filters the list', async (role, request, submit) => {
    auth.role = role;
    api[request].mockReset().mockResolvedValue(none);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><RecommendationsPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'soup' } });
    if (submit) fireEvent.click(screen.getByRole('button', { name: submit }));
    await vi.waitFor(() => expect(api[request]).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'soup' })));
  });
});
