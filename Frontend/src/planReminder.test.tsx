import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const prefs = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/endpoints')>()),
  emailPreferencesApi: prefs,
}));

import { setLang } from './i18n';
import { PlanReminderCard } from './planReminder';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PlanReminderCard /></QueryClientProvider>);
}

describe('chapter 151: meal plan reminder e-mail (U9)', () => {
  it('is off by default and turns on in the language of the page', async () => {
    act(() => setLang('vi'));
    prefs.get.mockResolvedValue({ planReminder: false, language: 'en' });
    prefs.set.mockImplementation(async (input: { planReminder: boolean; language: string }) => input);
    renderCard();
    const box = await screen.findByLabelText<HTMLInputElement>('Gửi email cho tôi vào ngày cuối của thực đơn mới nhất');
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(prefs.set).toHaveBeenCalledWith({ planReminder: true, language: 'vi' }));
    expect(await screen.findByText('Email nhắc viết bằng tiếng Việt.')).toBeTruthy();
  });

  it('turns off again', async () => {
    prefs.get.mockResolvedValue({ planReminder: true, language: 'en' });
    prefs.set.mockImplementation(async (input: { planReminder: boolean; language: string }) => input);
    renderCard();
    expect(await screen.findByText('Reminders are written in English.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Email me on the last day of my newest meal plan'));
    await waitFor(() => expect(prefs.set).toHaveBeenCalledWith({ planReminder: false, language: 'en' }));
    await waitFor(() => expect(screen.queryByText('Reminders are written in English.')).toBeNull());
  });
});
