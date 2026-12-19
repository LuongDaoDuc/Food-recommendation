import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'guest' as string }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: auth.role }) }));
const api = vi.hoisted(() => ({ create: vi.fn(), openFor: vi.fn(), mine: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  recipeReportApi: api,
}));

import { setLang } from '../i18n';
import { RecipeReportBox } from './RecipeReport';

afterEach(() => { cleanup(); vi.clearAllMocks(); auth.role = 'guest'; act(() => setLang('en')); });

const report = {
  id: 'r1', recipeId: 7, recipeName: 'Soup', category: 'photo', message: '', status: 'open',
  recipeHidden: false, reply: null, createdAt: '2026-12-20T08:00:00.000Z', resolvedAt: null,
};

function renderBox() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><RecipeReportBox recipeId={7} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('chapter 131: report a problem with a recipe', () => {
  it('a guest reports the photo; the box then says it is waiting', async () => {
    api.openFor.mockResolvedValue({ report: null });
    api.create.mockResolvedValue(report);
    renderBox();
    fireEvent.click(await screen.findByRole('button', { name: 'Report a problem' }));
    fireEvent.click(screen.getByLabelText('The photo shows another dish'));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).required).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByText('Waiting for an administrator')).toBeTruthy();
    expect(api.create).toHaveBeenCalledWith(7, { category: 'photo' });
    expect(screen.queryByRole('button', { name: 'Report a problem' })).toBeNull();
  });

  it('"Something else" needs a message', async () => {
    api.openFor.mockResolvedValue({ report: null });
    renderBox();
    fireEvent.click(await screen.findByRole('button', { name: 'Report a problem' }));
    fireEvent.click(screen.getByLabelText('Something else'));
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.required).toBe(true);
    expect(box.minLength).toBe(5);
  });

  it('shows the reply and that the recipe was hidden', async () => {
    api.openFor.mockResolvedValue({ report: { ...report, status: 'resolved', recipeHidden: true, reply: 'Thanks, hidden.' } });
    renderBox();
    expect(await screen.findByText('Resolved')).toBeTruthy();
    expect(screen.getByText('Thanks, hidden.')).toBeTruthy();
    expect(screen.getByText(/was hidden from search/)).toBeTruthy();
  });

  it('without a session it asks to sign in and calls nothing', () => {
    auth.role = 'anonymous';
    renderBox();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(api.openFor).not.toHaveBeenCalled();
  });
});
