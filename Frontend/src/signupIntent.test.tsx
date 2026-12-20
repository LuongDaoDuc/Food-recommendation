import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./auth/AuthProvider', () => ({ useAuth: () => auth.value }));
import { LoginPage, RegisterPage } from './pages/AuthPages';
import { clearPremiumIntent, peekPremiumIntent, PREMIUM_PURCHASE, rememberPremiumIntent } from './signupIntent';

afterEach(() => { cleanup(); localStorage.clear(); auth.value = {}; });

function login(state?: { from: string }) {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/account" element={<p>account page</p>} />
        <Route path="/recommendations" element={<p>recommendations page</p>} />
        <Route path="/meal-plans" element={<p>meal plans page</p>} />
      </Routes>
    </MemoryRouter>);
}

describe('chapter 144: Premium chosen before registering', () => {
  it('is kept for one day, read without clearing, cleared once used', () => {
    const at = Date.parse('2026-12-20T08:00:00Z');
    rememberPremiumIntent(at);
    expect(peekPremiumIntent(at + 60_000)).toBe(PREMIUM_PURCHASE);
    expect(peekPremiumIntent(at + 60_000)).toBe(PREMIUM_PURCHASE);
    expect(peekPremiumIntent(at + 25 * 3_600_000)).toBeNull();
    clearPremiumIntent();
    expect(peekPremiumIntent(at)).toBeNull();
    localStorage.setItem('frs_signup_intent', JSON.stringify({ to: 'https://evil.example', at }));
    expect(peekPremiumIntent(at)).toBeNull();
  });

  it('the register page says what happens when Premium was chosen', () => {
    render(<MemoryRouter initialEntries={['/register?next=premium']}><RegisterPage /></MemoryRouter>);
    expect(document.querySelector('[data-signup-premium]')).toBeTruthy();
    cleanup();
    render(<MemoryRouter initialEntries={['/register']}><RegisterPage /></MemoryRouter>);
    expect(document.querySelector('[data-signup-premium]')).toBeNull();
  });

  it('the first sign-in of an account opens the purchase, once; a page asked for first wins', () => {
    rememberPremiumIntent();
    auth.value = { ready: true, user: { role: 'user' }, login: vi.fn() };
    login();
    expect(screen.getByText('account page')).toBeTruthy();
    expect(peekPremiumIntent()).toBeNull();
    cleanup();
    login();
    expect(screen.getByText('recommendations page')).toBeTruthy();
    cleanup();
    rememberPremiumIntent();
    login({ from: '/meal-plans' });
    expect(screen.getByText('meal plans page')).toBeTruthy();
  });
});
