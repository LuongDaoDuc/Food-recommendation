import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'guest' as string }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: auth.role }) }));
const api = vi.hoisted(() => ({ create: vi.fn(), list: vi.fn(), get: vi.fn(), addMessage: vi.fn(), close: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  supportApi: api,
}));

import { setLang } from '../i18n';
import { VI } from '../locales/vi';
import { SupportPage, SupportTicketPage } from './SupportPage';

afterEach(() => { cleanup(); vi.clearAllMocks(); auth.role = 'guest'; act(() => setLang('en')); });

const ticket = {
  id: 't1', subject: 'Plan too salty', category: 'meal_plans', status: 'open', closedBy: null, messageCount: 1,
  createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:00:00.000Z', answerByEmail: true,
  messages: [{ author: 'person', body: 'Why so much sodium?', createdAt: '2026-12-20T08:00:00.000Z' }],
};
const empty = { items: [], page: 1, limit: 20, total: 0, open: 0, maxOpen: 3 };

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/support" element={<SupportPage />} />
          <Route path="/support/:id" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function fill() {
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'meal_plans' } });
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: ' Plan too salty ' } });
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Why so much sodium?' } });
}

describe('chapter 132: help and support', () => {
  it('a guest must give an email, is told it is deleted after the answer, and lands on the question', async () => {
    api.list.mockResolvedValue(empty);
    api.create.mockResolvedValue(ticket);
    api.get.mockResolvedValue(ticket);
    renderAt('/support');
    fill();
    const email = await screen.findByLabelText('Email for the answer') as HTMLInputElement;
    expect(email.required).toBe(true);
    expect(email.type).toBe('email');
    expect(screen.getByText(/Your address is deleted when the answer is sent/)).toBeTruthy();
    fireEvent.change(email, { target: { value: 'g@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
    // The note is on the question page, after the redirect.
    expect(await screen.findByText('The answer will come by email. This trial page may be gone by then.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Plan too salty');
    expect(api.create).toHaveBeenCalledWith({
      subject: 'Plan too salty', category: 'meal_plans', message: 'Why so much sodium?', email: 'g@example.com',
    });
  });

  it('an account has no email field and sends none', async () => {
    auth.role = 'user';
    api.list.mockResolvedValue(empty);
    api.create.mockResolvedValue({ ...ticket, answerByEmail: false });
    api.get.mockResolvedValue({ ...ticket, answerByEmail: false });
    renderAt('/support');
    fill();
    expect(screen.queryByLabelText('Email for the answer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
    await screen.findByRole('button', { name: 'Close this question' });
    expect(api.create.mock.calls[0][0]).not.toHaveProperty('email');
  });

  it('the form gives way to a note when the most questions are open', async () => {
    api.list.mockResolvedValue({ ...empty, open: 3, total: 3, items: [ticket, { ...ticket, id: 't2' }, { ...ticket, id: 't3' }] });
    renderAt('/support');
    expect(await screen.findByText(/You have 3 open questions, the most at once/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send question' })).toBeNull();
  });

  it('shows the administrator unnamed and closes; a closed question takes no message', async () => {
    auth.role = 'user';
    const answered = {
      ...ticket, status: 'answered', answerByEmail: false,
      messages: [...ticket.messages, { author: 'admin', body: 'Pick low-sodium dishes.', createdAt: '2026-12-20T09:00:00.000Z' }],
    };
    api.get.mockResolvedValue(answered);
    api.close.mockResolvedValue({ ...answered, status: 'closed', closedBy: 'person' });
    renderAt('/support/t1');
    expect(await screen.findByText('Pick low-sodium dishes.')).toBeTruthy();
    expect(screen.getByText('Administrator')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close this question' }));
    expect(await screen.findByText(/You closed this question/)).toBeTruthy();
    expect(screen.queryByLabelText('Add a message')).toBeNull();
  });

  it('a guest question closed without an answer does not say it was answered', async () => {
    api.get.mockResolvedValue({ ...ticket, status: 'closed', closedBy: 'admin' });
    renderAt('/support/t1');
    expect(await screen.findByText(/closed this question without an answer/)).toBeTruthy();
    expect(screen.queryByText(/answered by email/)).toBeNull();
    api.get.mockResolvedValue({
      ...ticket, status: 'closed', closedBy: 'admin',
      messages: [...ticket.messages, { author: 'admin', body: 'Yes.', createdAt: '2026-12-20T09:00:00.000Z' }],
    });
    cleanup();
    renderAt('/support/t1');
    expect(await screen.findByText(/answered by email and closed/)).toBeTruthy();
  });

  it('ch.173: a refund request has the order code filled in and still needs a reason', async () => {
    auth.role = 'user';
    api.list.mockResolvedValue(empty);
    api.create.mockResolvedValue({ ...ticket, answerByEmail: false });
    api.get.mockResolvedValue({ ...ticket, answerByEmail: false });
    renderAt('/support?refund=abcdef0123456789');
    expect(screen.getByRole('heading', { name: 'Ask for a refund' })).toBeTruthy();
    const reason = screen.getByLabelText('Your question') as HTMLTextAreaElement;
    expect([reason.value, reason.required]).toEqual(['', true]);
    fireEvent.change(reason, { target: { value: 'I bought it twice.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
    await screen.findByRole('button', { name: 'Close this question' });
    expect(api.create).toHaveBeenCalledWith({
      subject: 'Refund request, order abcdef0123456789', category: 'account', message: 'I bought it twice.',
    });
  });

  it('ch.173: a guest, or an address without a proper order code, gets the ordinary form', async () => {
    api.list.mockResolvedValue(empty);
    renderAt('/support?refund=abcdef0123456789');
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('');
    cleanup();
    auth.role = 'user';
    renderAt('/support?refund=%3Cb%3Ex');
    expect(screen.getByRole('heading', { name: 'Ask a question' })).toBeTruthy();
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('');
  });

  it('reads in Vietnamese', async () => {
    api.list.mockResolvedValue(empty);
    await act(async () => setLang('vi'));
    renderAt('/support');
    expect(await screen.findByText(VI['Email for the answer'])).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(VI['Help and support']);
  });
});
