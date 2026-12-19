import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const plans = vi.hoisted(() => ({ feedback: vi.fn(), setFeedback: vi.fn(), removeFeedback: vi.fn() }));
const admin = vi.hoisted(() => ({ planFeedback: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return { ...real, mealPlanApi: { ...real.mealPlanApi, ...plans }, adminApi: { ...real.adminApi, ...admin } };
});

import { PLAN_FEEDBACK_REASONS } from './api/endpoints';
import { setLang } from './i18n';
import { AdminFeedbackPage } from './pages/AdminFeedback';
import { FEEDBACK_REASON_TEXT, PlanFeedbackBox } from './planFeedback';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

const AT = '2026-12-20T08:00:00.000Z';
function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
}

describe('chapter 134: feedback on a plan (U17)', () => {
  it('has a text for every reason the Backend accepts', () => {
    expect(Object.keys(FEEDBACK_REASON_TEXT).sort()).toEqual([...PLAN_FEEDBACK_REASONS].sort());
  });

  it('"Yes" saves at once; "No" asks for reasons first', async () => {
    plans.feedback.mockResolvedValue({ feedback: null });
    plans.setFeedback.mockImplementation(async (_id: string, input: { satisfied: boolean; reasons: string[] }) => ({ ...input, updatedAt: AT }));
    renderWith(<PlanFeedbackBox planId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    expect(plans.setFeedback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Not to my taste'));
    fireEvent.click(screen.getByLabelText('Hard to cook'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(plans.setFeedback).toHaveBeenCalledWith('p1', { satisfied: false, reasons: ['taste', 'hard_to_cook'] }));
    expect(await screen.findByText('You said this plan did not suit you: not to my taste, hard to cook.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change to “Yes”' }));
    await waitFor(() => expect(plans.setFeedback).toHaveBeenLastCalledWith('p1', { satisfied: true, reasons: [] }));
    expect(await screen.findByText('You said this plan suited you.')).toBeTruthy();
  });

  it('shows a saved answer in Vietnamese and can remove it', async () => {
    act(() => setLang('vi'));
    plans.feedback.mockResolvedValue({ feedback: { satisfied: false, reasons: ['repeated'], updatedAt: AT } });
    plans.removeFeedback.mockResolvedValue(undefined);
    renderWith(<PlanFeedbackBox planId="p1" />);
    expect(await screen.findByText('Bạn đã trả lời: thực đơn này không phù hợp (nhiều món giống nhau).')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa câu trả lời' }));
    await waitFor(() => expect(plans.removeFeedback).toHaveBeenCalledWith('p1'));
    expect(await screen.findByRole('button', { name: 'Có' })).toBeTruthy();
  });
});

describe('chapter 134: feedback counts for administrators (A9)', () => {
  const reasons = PLAN_FEEDBACK_REASONS.map((key) => ({ key, count: key === 'taste' ? 6 : null }));

  it('shows counts and shares, and "Hidden" for what the Backend hid', async () => {
    admin.planFeedback.mockResolvedValue({ minGroup: 5, accountPlans: 40, accounts: 11, plans: 16, satisfied: 6, notSatisfied: 10, reasons });
    renderWith(<AdminFeedbackPage />);
    expect(await screen.findByText('16 of 40 saved plans have feedback, from 11 accounts, without names.')).toBeTruthy();
    const taste = document.querySelector('[data-reason-row="taste"]')!;
    expect(taste.textContent).toBe('Not to my taste660%');
    expect(document.querySelector('[data-reason-row="other"]')!.textContent).toBe('Something elseHidden—');
  });

  it('says nothing about fewer than 5 accounts', async () => {
    admin.planFeedback.mockResolvedValue({
      minGroup: 5, accountPlans: 3, accounts: null, plans: null, satisfied: null, notSatisfied: null, reasons,
    });
    renderWith(<AdminFeedbackPage />);
    expect(await screen.findByText('Fewer than 5 accounts have given feedback, so nothing is shown yet. Accounts have saved 3 meal plans.')).toBeTruthy();
    expect(document.querySelector('table')).toBeNull();
  });

  it('one saved plan is "1 meal plan"', async () => {
    admin.planFeedback.mockResolvedValue({
      minGroup: 5, accountPlans: 1, accounts: null, plans: null, satisfied: null, notSatisfied: null, reasons,
    });
    renderWith(<AdminFeedbackPage />);
    expect(await screen.findByText(/Accounts have saved 1 meal plan\.$/)).toBeTruthy();
  });
});

describe('chapter 134: Guest trial or account (G3)', () => {
  it('every text of the comparison and of the reasons has a Vietnamese version', async () => {
    const { VI: dictionary } = await import('./locales/vi');
    const { COMPARISON } = await import('./pages/HomePage');
    const texts = [
      ...COMPARISON.flat().filter((cell): cell is string => typeof cell === 'string'),
      ...Object.values(FEEDBACK_REASON_TEXT),
    ];
    expect(texts.filter((text) => !(text in dictionary))).toEqual([]);
  });
});
