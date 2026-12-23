import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';

const api = vi.hoisted(() => ({
  user: vi.fn(), setStatus: vi.fn(), setRole: vi.fn(), unlock: vi.fn(), revokeSessions: vi.fn(),
  users: vi.fn(), audit: vi.fn(), mlStatus: vi.fn(), emailSummary: vi.fn(), emailOutbox: vi.fn(), resendEmail: vi.fn(),
}));
const stepUp = vi.hoisted(() => vi.fn());
vi.mock('../api/endpoints', () => ({ adminApi: api, authApi: { stepUp } }));
vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ user: { email: 'admin@example.com' } }) }));

import { AdminUserPage, auditDetails, AuditList, EmailOutbox, MlStatus, Users } from './AdminPage';

const account = (id: string, over = {}) => ({
  id, email: `${id}@example.com`, role: 'user', isActive: true, emailVerified: true, lockedUntil: null,
  activeSessions: 0, createdAt: '2026-12-01T00:00:00Z', lastLoginAt: null, ...over,
});
const event = (over = {}) => ({
  id: 'e1', occurredAt: '2026-12-01T00:00:00Z', eventType: 'admin.user_disabled', outcome: 'success',
  actorUserId: 'actor-id-long', targetUserId: 'target-id-long', actorEmail: 'admin@example.com',
  targetEmail: 'bob@example.com', metadata: { reason: 'spam reports' }, ...over,
});

function renderAt(path: string, element?: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    element ? [{ path: '/', element }] : [{ path: '/admin/users/:id', element: <AdminUserPage /> }],
    { initialEntries: [path] },
  );
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(() => {
  vi.resetAllMocks();
  api.user.mockImplementation(async (id: string) => account(id));
  api.audit.mockResolvedValue({ items: [], page: 1, limit: 50, total: 0 });
  stepUp.mockResolvedValue({});
});
afterEach(cleanup);

describe('account actions', () => {
  it('ch.171: disabling or granting admin to an account with Premium says what is left and where to refund', async () => {
    api.user.mockImplementation(async (id: string) => account(id, { premium: { until: '2027-01-31T00:00:00Z', refundableVnd: 37935 } }));
    renderAt('/admin/users/bob');
    fireEvent.click(await screen.findByRole('button', { name: 'Disable account' }));
    const left = document.querySelector('[data-premium-left]')!;
    expect(left.textContent).toContain('Disabling it does not stop or refund that time.');
    expect(left.textContent).toContain('The unused part of what was paid is 37,935 VND');
    expect(left.querySelector('a')!.getAttribute('href')).toBe('/admin/plans');
    fireEvent.click(button('Grant admin role'));
    expect(document.querySelector('[data-premium-left]')!.textContent).toContain('An administrator account cannot use it');
    fireEvent.click(button('Sign out all sessions'));
    expect(document.querySelector('[data-premium-left]')).toBeNull();
  });

  it('ch.171: Premium given without a payment has nothing to refund; no Premium, no note', async () => {
    api.user.mockImplementation(async (id: string) => account(id, id === 'ann'
      ? { premium: { until: '2027-01-31T00:00:00Z', refundableVnd: 0 } } : { premium: null }));
    renderAt('/admin/users/ann');
    fireEvent.click(await screen.findByRole('button', { name: 'Disable account' }));
    expect(document.querySelector('[data-premium-left]')!.textContent).toContain('there is nothing to refund');
    cleanup();
    renderAt('/admin/users/bob');
    fireEvent.click(await screen.findByRole('button', { name: 'Disable account' }));
    expect(document.querySelector('[data-premium-left]')).toBeNull();
  });

  it('runs the confirmed action; the others and the reason are locked during the password prompt', async () => {
    api.setStatus.mockRejectedValueOnce(new ApiError(403, 'step_up_required', 'x')).mockResolvedValueOnce({});
    renderAt('/admin/users/bob');
    fireEvent.click(await screen.findByRole('button', { name: 'Disable account' }));
    const reason = screen.getByPlaceholderText<HTMLInputElement>(/^Reason/);
    fireEvent.change(reason, { target: { value: ' spam reports ' } });
    fireEvent.click(button('Confirm'));
    const password = await screen.findByLabelText('Your password');

    for (const name of ['Disable account', 'Grant admin role', 'Sign out all sessions']) {
      expect(button(name).disabled).toBe(true);
    }
    expect(reason.disabled).toBe(true);
    fireEvent.click(button('Grant admin role'));
    expect(reason.closest('form')!.textContent).toContain('Disable account');

    fireEvent.change(password, { target: { value: 'secret' } });
    fireEvent.click(button('Confirm password'));
    await waitFor(() => expect(api.setStatus).toHaveBeenCalledTimes(2));
    expect(api.setStatus).toHaveBeenLastCalledWith('bob', false, 'spam reports');
    expect(api.setRole).not.toHaveBeenCalled();
    await waitFor(() => expect(button('Grant admin role').disabled).toBe(false));
  });

  it('cancelling the password prompt unlocks the buttons and changes nothing', async () => {
    api.setStatus.mockRejectedValueOnce(new ApiError(403, 'step_up_required', 'x'));
    renderAt('/admin/users/bob');
    fireEvent.click(await screen.findByRole('button', { name: 'Disable account' }));
    fireEvent.change(screen.getByPlaceholderText(/^Reason/), { target: { value: 'spam' } });
    fireEvent.click(button('Confirm'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!);
    await waitFor(() => expect(button('Grant admin role').disabled).toBe(false));
    expect(api.setStatus).toHaveBeenCalledTimes(1);
  });

  it('another account starts without the action, reason or prompt of the previous one', async () => {
    api.setStatus.mockRejectedValueOnce(new ApiError(403, 'step_up_required', 'x'));
    const router = renderAt('/admin/users/bob');
    fireEvent.click(await screen.findByRole('button', { name: 'Disable account' }));
    fireEvent.change(screen.getByPlaceholderText(/^Reason/), { target: { value: 'spam' } });
    fireEvent.click(button('Confirm'));
    await screen.findByRole('dialog');
    await router.navigate('/admin/users/eve');
    await screen.findByRole('heading', { name: 'eve@example.com' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByPlaceholderText(/^Reason/)).toBeNull();
    expect(api.setStatus).toHaveBeenCalledTimes(1);
  });

  it('offers to remove a lock only while it lasts', async () => {
    const until = (ms: number) => new Date(Date.now() + ms).toISOString();
    api.user.mockResolvedValueOnce(account('bob', { lockedUntil: until(60_000) }));
    renderAt('/admin/users/bob');
    expect(await screen.findByRole('button', { name: 'Remove sign-in lock' })).toBeTruthy();
    expect(screen.getByText(/locked until/)).toBeTruthy();
    cleanup();
    api.user.mockResolvedValueOnce(account('bob', { lockedUntil: until(-1000) }));
    renderAt('/admin/users/bob');
    await screen.findByRole('button', { name: 'Disable account' });
    expect(screen.queryByRole('button', { name: 'Remove sign-in lock' })).toBeNull();
    expect(screen.queryByText(/locked until/)).toBeNull();
  });
});

describe('email outbox', () => {
  it('locks every Resend button and the reason while a resend waits for the password', async () => {
    const mail = (id: string) => ({
      id, userId: id, email: `${id}@example.com`, messageType: 'verify_email', status: 'dead_letter',
      attemptCount: 5, maxAttempts: 5, lastErrorCode: null, createdAt: '2026-12-01T00:00:00Z', resendable: true,
    });
    api.emailSummary.mockResolvedValue({ byStatus: {}, deadLetterLast24h: 0, deadLetterErrors: [], oldestWaitingAt: null });
    api.emailOutbox.mockResolvedValue({ items: [mail('one'), mail('two')], page: 1, limit: 20, total: 2 });
    api.resendEmail.mockRejectedValueOnce(new ApiError(403, 'step_up_required', 'x'));
    renderAt('/', <EmailOutbox />);
    const resend = await screen.findAllByRole<HTMLButtonElement>('button', { name: 'Resend' });
    fireEvent.click(resend[0]);
    const reason = screen.getByPlaceholderText<HTMLInputElement>(/^Reason/);
    fireEvent.change(reason, { target: { value: 'user asked' } });
    fireEvent.click(button('Confirm resend'));
    await screen.findByLabelText('Your password');
    expect(resend.map((b) => b.disabled)).toEqual([true, true]);
    expect(reason.disabled).toBe(true);
  });
});

describe('audit log', () => {
  it('shows who, whom and why, page by page; a new filter starts at page 1', async () => {
    api.audit.mockImplementation(async ({ page }: { page: number }) => ({
      items: [event({ id: `e${page}`, metadata: { reason: `reason of page ${page}` } })], page, limit: 50, total: 120,
    }));
    renderAt('/', <AuditList userId="u1" />);
    expect(await screen.findByText('reason of page 1')).toBeTruthy();
    expect(screen.getByText('admin@example.com')).toBeTruthy();
    expect(screen.getByText('bob@example.com')).toBeTruthy();
    expect(screen.getByText('Page 1 / 3')).toBeTruthy();
    fireEvent.click(button('Next'));
    expect(await screen.findByText('reason of page 2')).toBeTruthy();
    expect(api.audit).toHaveBeenLastCalledWith({ userId: 'u1', type: undefined, page: 2, limit: 50 });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'Admin.' } });
    await waitFor(() => expect(api.audit).toHaveBeenLastCalledWith({ userId: 'u1', type: 'admin.', page: 1, limit: 50 }));
  });

  it('words the details and keeps what an admin wrote', () => {
    expect(auditDetails(event())).toBe('spam reports');
    expect(auditDetails(event({ metadata: { reason: 'locked' } }))).toBe('locked');
    expect(auditDetails({ eventType: 'auth.step_up', metadata: { reason: 'locked' } })).toBe('Account locked');
    expect(auditDetails({ eventType: 'auth.login', metadata: { reason: 'password' } })).toBe('Wrong password');
    expect(auditDetails({ eventType: 'admin.role_changed', metadata: { reason: 'new admin', from: 'user', to: 'admin' } }))
      .toBe('User → Admin: new admin');
    for (const metadata of [null, {}, { sessionsRevoked: 2 }, 'text']) {
      expect(auditDetails({ eventType: 'auth.logout', metadata })).toBe('—');
    }
  });
});

describe('recommendation engine status', () => {
  it.each([
    ['ready', 517985, 'Ready, 517,985 recipes'],
    ['loading', null, 'Starting up'],
    ['failed', null, 'Failed to load its data'],
    ['unreachable', null, 'Not responding'],
  ])('%s', async (status, recipes, text) => {
    api.mlStatus.mockResolvedValue({ status, recipes, checkedAt: '2026-12-01T00:00:00Z' });
    renderAt('/', <MlStatus />);
    expect(await screen.findByText((_t, node) => node?.tagName === 'P' && node.textContent!.startsWith(text))).toBeTruthy();
  });
});

describe('chapter 144: Free or Premium in the Accounts table', () => {
  it('shows the plan of each account and filters by it from page 1', async () => {
    api.users.mockResolvedValue({
      items: [account('a', { tier: 'premium', sharesHealth: false }), account('b', { tier: 'free', sharesHealth: false })],
      page: 1, limit: 20, total: 2,
    });
    renderAt('/', <Users />);
    await waitFor(() => expect(document.querySelector('[data-tier="premium"]')?.textContent).toBe('Premium'));
    expect(document.querySelector('[data-tier="free"]')?.textContent).toBe('Free');
    fireEvent.change(screen.getByRole('combobox', { name: 'Service plan' }), { target: { value: 'premium' } });
    await waitFor(() => expect(api.users).toHaveBeenLastCalledWith(expect.objectContaining({ tier: 'premium', page: 1 })));
  });
});
