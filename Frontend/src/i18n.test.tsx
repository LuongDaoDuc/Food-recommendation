import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./auth/AuthProvider', () => ({ useAuth: () => auth.value }));
import { ApiError } from './api/client';
import { App } from './App';
import { ERROR_TEXT, errorText, PLAN_NOTE_TEXT } from './errors';
import { getLang, locale, setLang, t } from './i18n';
import { VI } from './locales/vi';
import { LABELS, servingsText } from './ui';

beforeEach(() => {
  auth.value = {
    ready: true, user: null, trial: null, checkError: null, switchedTo: null, pageKey: 0, role: 'anonymous',
    login: vi.fn(), logout: vi.fn(), endGuest: vi.fn(), checkSession: vi.fn(), dismissSwitch: vi.fn(),
  };
});
afterEach(() => {
  cleanup();
  act(() => setLang('en'));
  localStorage.clear();
});

describe('t() (ch.95)', () => {
  it('is English by default and fills placeholders', () => {
    expect(getLang()).toBe('en');
    expect(t('Sign in')).toBe('Sign in');
    expect(t('Day {n}', { n: 2 })).toBe('Day 2');
    expect(locale('date')).toBe('en-GB');
  });

  it('switches to Vietnamese, remembers the choice and marks the page language', () => {
    setLang('vi');
    expect(t('Sign in')).toBe('Đăng nhập');
    expect(t('Day {n}', { n: 2 })).toBe('Ngày 2');
    expect(localStorage.getItem('frs_lang')).toBe('vi');
    expect(document.documentElement.lang).toBe('vi');
    expect(servingsText(1.5)).toBe('1,5 khẩu phần');
    // An entry not in the dictionary falls back to the English text.
    expect(t('Not a key of the dictionary')).toBe('Not a key of the dictionary');
  });

  it('has Vietnamese for every label, error code and plan note', () => {
    const texts = [...Object.values(LABELS), ...Object.values(ERROR_TEXT), ...Object.values(PLAN_NOTE_TEXT)];
    expect(texts.filter((text) => !(text in VI))).toEqual([]);
  });

  it('words API errors in the chosen language', () => {
    setLang('vi');
    expect(errorText(new ApiError(404, 'recipe_not_found', 'Recipe not found.'))).toBe('Không tìm thấy món.');
    expect(errorText(new ApiError(429, 'rate_limited', 'x', { retryAfterSeconds: 30 })))
      .toBe('Quá nhiều yêu cầu. Vui lòng thử lại sau 30 giây.');
    expect(errorText(new ApiError(400, 'validation_failed', 'x', [{ field: 'age', rules: ['max'] }])))
      .toBe('Dữ liệu không hợp lệ: Tuổi cao hơn mức tối đa cho phép.');
  });
});

describe('Language switch (ch.95)', () => {
  it('re-renders the page in the language picked, without reloading', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/']}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Meal plans that hit your calorie and macro targets');
    const english = screen.getByRole('button', { name: 'English' });
    expect(english.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Tiếng Việt' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Thực đơn đúng mức calo và dinh dưỡng bạn cần');
    expect(screen.getByRole('link', { name: 'Món ăn' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Ngôn ngữ' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tiếng Việt' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('link', { name: 'Recipes' })).toBeTruthy();
  });
});
