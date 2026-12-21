import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/client';

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./auth/AuthProvider', () => ({ useAuth: () => auth.value }));
const api = vi.hoisted(() => ({ search: vi.fn(), forGuest: vi.fn(), verifyEmail: vi.fn(), changePassword: vi.fn(), mine: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const original = await importOriginal<typeof import('./api/endpoints')>();
  return {
    ...original,
    recipeApi: { ...original.recipeApi, search: api.search },
    recommendationApi: { ...original.recommendationApi, forGuest: api.forGuest },
    authApi: { ...original.authApi, verifyEmail: api.verifyEmail },
    subscriptionApi: { ...original.subscriptionApi, mine: api.mine },
  };
});
import { App } from './App';
import { ERROR_TEXT } from './errors';
import { LoginPage, pageAfterLogin, VerifyEmailPage } from './pages/AuthPages';
import { RecipesPage } from './pages/RecipesPage';
import { RecommendationsPage } from './pages/RecommendationsPage';

const recipe = (id: number, name: string) => ({
  id, name, minutes: 10, calories: 300, category: 'soup', tags: [], imageUrl: null, illustration: null,
  catalogue: 'foodcom_raw', dietary: {}, ratingsCount: 1, averageRating: 5,
});
const base = {
  ready: true, user: null, trial: null, checkError: null, switchedTo: null, pageKey: 0,
  login: vi.fn(), logout: vi.fn(), endGuest: vi.fn(), checkSession: vi.fn(), dismissSwitch: vi.fn(),
};
let client: QueryClient;
const wrap = (entries: Array<string | { pathname: string; state?: unknown }>, routes: React.ReactNode) => render(
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={entries}><Routes>{routes}</Routes></MemoryRouter>
  </QueryClientProvider>);
const Back = () => {
  const navigate = useNavigate();
  return <button type="button" onClick={() => void navigate(-1)}>Back</button>;
};

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  auth.value = { ...base, role: 'anonymous' };
  for (const mock of Object.values(api)) mock.mockReset();
  window.scrollTo = vi.fn() as never;
});
afterEach(cleanup);

describe('After signing in (L13, ch.84)', () => {
  it.each([
    ['user', undefined, '/recommendations'], ['admin', undefined, '/admin'],
    ['user', '/meal-plans?page=2', '/meal-plans?page=2'], ['user', '/admin', '/recommendations'],
    ['user', '/admin/users/1', '/recommendations'], ['user', '/admin?x=1', '/recommendations'],
    ['admin', '/admin/users/1', '/admin/users/1'], ['admin', '/recipes/5', '/recipes/5'],
    ['admin', '/meal-plans?page=2', '/admin'], ['admin', '/recipes/saved', '/admin'], ['admin', '/account', '/account'],
  ])('%s coming from %s opens %s', (role, from, expected) => {
    expect(pageAfterLogin(role, from)).toBe(expected);
  });

  it('does not show the form to someone who is already signed in', () => {
    auth.value = { ...base, role: 'user', user: { email: 'a@example.com', role: 'user' } };
    wrap([{ pathname: '/login', state: { from: '/recipes/5' } }], <>
      <Route path="/login" element={<LoginPage />} /><Route path="/recipes/5" element={<p>recipe page</p>} />
    </>);
    expect(screen.getByText('recipe page')).toBeTruthy();
  });

  it('says that the email still has to be verified, only for the right password (L16)', async () => {
    const login = vi.fn().mockRejectedValue(new ApiError(403, 'email_not_verified', 'x'));
    auth.value = { ...base, role: 'anonymous', login };
    wrap(['/login'], <Route path="/login" element={<LoginPage />} />);
    fireEvent.submit(screen.getByLabelText('Email').closest('form')!);
    expect((await screen.findByRole('alert')).textContent).toBe(ERROR_TEXT.email_not_verified);
  });
});

describe('Verify email (L6, ch.84)', () => {
  it('sends the password with the code and keeps both after a wrong password', async () => {
    api.verifyEmail.mockRejectedValueOnce(new ApiError(400, 'verification_password_mismatch', 'x')).mockResolvedValue(undefined);
    wrap(['/verify-email?token=abc'], <Route path="/verify-email" element={<VerifyEmailPage />} />);
    const password = screen.getByLabelText('Password you registered with') as HTMLInputElement;
    fireEvent.change(password, { target: { value: 'secret 1!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect((await screen.findByRole('alert')).textContent).toBe(ERROR_TEXT.verification_password_mismatch);
    expect((screen.getByLabelText('Verification code') as HTMLInputElement).value).toBe('abc');
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText(/Your email has been verified/)).toBeTruthy();
    expect(api.verifyEmail.mock.calls).toEqual([['abc', 'secret 1!'], ['abc', 'secret 1!']]);
  });
});

describe('Back keeps what was searched for (L14, ch.84)', () => {
  it('recipe search: the words, the page and the results', async () => {
    api.search.mockImplementation(async (q: string, offset: number) => ({
      items: [recipe(offset + 1, `${q} ${offset}`)], total: 45, offset, limit: 20,
    }));
    wrap(['/recipes'], <>
      <Route path="/recipes" element={<RecipesPage />} /><Route path="/recipes/:id" element={<Back />} />
    </>);
    const box = () => screen.getByLabelText('Recipe name') as HTMLInputElement;
    fireEvent.change(box(), { target: { value: ' chicken ' } });
    fireEvent.submit(box().closest('form')!);
    expect(await screen.findByText('chicken 0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByText('chicken 20'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(await screen.findByText('chicken 20')).toBeTruthy();
    expect(box().value).toBe('chicken');
    expect(screen.getByText('Page 2 / 3')).toBeTruthy();
    expect(api.search.mock.calls.every(([q]) => q === 'chicken')).toBe(true);
  });

  it('guest recommendations: the form with the ingredients to avoid, and the results, until the cache is cleared', async () => {
    auth.value = { ...base, role: 'guest' };
    api.forGuest.mockResolvedValue({ strategy: 'profile', items: [recipe(7, 'Lentil soup')], targetCaloriesPerMeal: null });
    const routes = <>
      <Route path="/recommendations" element={<RecommendationsPage />} /><Route path="/recipes/:id" element={<Back />} />
    </>;
    wrap(['/recommendations'], routes);
    const avoid = () => screen.getByLabelText(/^Ingredients to avoid/) as HTMLInputElement;
    fireEvent.change(avoid(), { target: { value: 'peanut, egg' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'soup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recommend' }));
    fireEvent.click(await screen.findByText('Lentil soup'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Lentil soup')).toBeTruthy();
    expect(avoid().value).toBe('peanut, egg');
    fireEvent.click(screen.getByRole('button', { name: 'Recommend' }));
    await vi.waitFor(() => expect(api.forGuest).toHaveBeenCalledTimes(2));
    expect(api.forGuest.mock.calls[1][0]).toMatchObject({ excludedIngredients: ['peanut', 'egg'], category: 'soup' });

    cleanup();
    client.clear(); // what a change of session does
    wrap(['/recommendations'], routes);
    expect(avoid().value).toBe('');
    expect(screen.queryByText('Lentil soup')).toBeNull();
  });
});

describe('Pages that need an account (L19, ch.84)', () => {
  it('offers a guest to sign in or create an account', () => {
    auth.value = { ...base, role: 'guest' };
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/profile']}><App /></MemoryRouter>
      </QueryClientProvider>);
    const message = screen.getByText(/This page needs an account/);
    expect([...message.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/login', '/register']);
  });
});

describe('Top bar by role (ch.139)', () => {
  const app = (path: string) => render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}><App /></MemoryRouter>
    </QueryClientProvider>);
  const navLinks = () => screen.getAllByRole('navigation')[0].querySelectorAll('a');

  it('an Admin sees only administration and is sent from a user page to /admin', async () => {
    auth.value = { ...base, role: 'admin', user: { email: 'boss@example.com', role: 'admin' } };
    app('/meal-plans');
    expect([...navLinks()].map((a) => a.getAttribute('href')))
      .toEqual(['/admin', '/admin/reports', '/admin/health', '/admin/revenue']);
    expect(screen.queryByRole('link', { name: 'Notifications' })).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'Admin' }, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByText('boss@example.com')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Profile' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Account' }).getAttribute('href')).toBe('/account');
  });

  it('a user has the account pages and Sign out behind the avatar', () => {
    auth.value = { ...base, role: 'user', user: { email: 'ann@example.com', role: 'user' } };
    app('/methods');
    expect([...navLinks()].map((a) => a.textContent)).toEqual(['Recommendations', 'Meal plans', 'Recipes']);
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    const avatar = screen.getByRole('button', { name: 'Account menu' });
    expect(avatar.textContent).toContain('A');
    fireEvent.click(avatar);
    expect(avatar.getAttribute('aria-expanded')).toBe('true');
    for (const [name, href] of [['Profile', '/profile'], ['Account', '/account'], ['Saved recipes', '/recipes/saved']]) {
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe(href);
    }
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(document.activeElement).toBe(avatar);
  });

  it.each([['free', true], ['premium', false]] as const)('a %s account: Pricing in the menu and Upgrade in the account menu = %s (ch.140)', async (tier, shown) => {
    auth.value = { ...base, role: 'user', user: { email: 'ann@example.com', role: 'user' } };
    api.mine.mockResolvedValue({ tier, freeMonthlyPlans: 8, freeMaxPlanDays: 7, premiumMaxPlanDays: 14, yearMaxPlanDays: 28, maxPlanDays: 7, freePlansAvoided: 2, premiumPlansAvoided: 5, plans: [], paymentsOpen: true, current: null, usedThisMonth: 0, remaining: 8, resetsOn: '2027-01-01', history: [] });
    app('/methods');
    await waitFor(() => expect(api.mine).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect([...navLinks()].map((a) => a.textContent).includes('Pricing')).toBe(shown);
    // Ch.162: Premium has its Offers in the bar, where Free has Pricing.
    expect([...navLinks()].find((a) => a.textContent === 'Offers')?.getAttribute('href') ?? null).toBe(shown ? null : '/offers');
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    const upgrade = screen.queryByRole('link', { name: 'Upgrade to Premium' });
    expect(upgrade?.getAttribute('href') ?? null).toBe(shown ? '/pricing' : null);
    // Ch.145: the Offers page is a Premium perk, in the Premium account menu only.
    const offers = screen.queryByRole('link', { name: 'Offers from sponsors' });
    expect(offers?.getAttribute('href') ?? null).toBe(shown ? null : '/offers');
  });
});
