import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({ support: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const original = await importOriginal<typeof import('./api/endpoints')>();
  return { ...original, adminApi: { ...original.adminApi, ...admin } };
});
import { AdminSupportPage } from './pages/AdminSupport';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const item = (id: string, priority: boolean) => ({
  id, subject: `Question ${id}`, category: 'other', status: 'open', closedBy: null, messageCount: 1,
  createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:00:00.000Z',
  asker: 'account', language: 'en', priority,
});

describe('chapter 145: priority support in the Admin queue', () => {
  it('marks questions from Premium accounts, in the order the API gives', async () => {
    admin.support.mockResolvedValue({ items: [item('p', true), item('f', false)], page: 1, limit: 20, total: 2, open: 2 });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><AdminSupportPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('Question p');
    const rows = [...document.querySelectorAll('[data-admin-support]')];
    expect(rows.map((row) => row.getAttribute('data-admin-support'))).toEqual(['p', 'f']);
    expect(rows[0].querySelector('[data-support-priority]')?.textContent).toBe('Premium, answer first');
    expect(rows[1].querySelector('[data-support-priority]')).toBeNull();
  });
});
