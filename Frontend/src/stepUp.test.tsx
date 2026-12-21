import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/client';
import { useStepUp } from './stepUp';

const stepUpMock = vi.hoisted(() => vi.fn());
vi.mock('./api/endpoints', () => ({ authApi: { stepUp: stepUpMock } }));

afterEach(() => {
  cleanup();
  stepUpMock.mockReset();
});

const required = () => new ApiError(403, 'step_up_required', 'x', { maxAgeSeconds: 300 });

function Harness({ action }: { action: () => Promise<string> }) {
  const stepUp = useStepUp();
  const [out, setOut] = useState('');
  return (
    <div>
      <button type="button" onClick={() => {
        stepUp.run(action).then((v) => setOut(`ok:${v}`), (e: ApiError) => setOut(`err:${e.code}`));
      }}>go</button>
      {stepUp.prompt}
      <output>{out}</output>
    </div>
  );
}

describe('useStepUp', () => {
  it('runs the action directly when no step-up is needed', async () => {
    const action = vi.fn(async () => 'done');
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText('go'));
    expect(await screen.findByText('ok:done')).toBeTruthy();
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('on step_up_required asks for the password, steps up, then retries the same action once', async () => {
    const action = vi.fn().mockRejectedValueOnce(required()).mockResolvedValueOnce('done');
    stepUpMock.mockResolvedValue({});
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText('go'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Confirm your password');
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret-pass' } });
    await act(async () => { fireEvent.click(screen.getByText('Confirm password')); });
    expect(await screen.findByText('ok:done')).toBeTruthy();
    expect(stepUpMock).toHaveBeenCalledWith('secret-pass');
    expect(action).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ch.159: two actions waiting for the same prompt both go on after one password', async () => {
    const first = vi.fn().mockRejectedValueOnce(required()).mockResolvedValueOnce('a');
    const second = vi.fn().mockRejectedValueOnce(required()).mockResolvedValueOnce('b');
    stepUpMock.mockResolvedValue({});
    function Two() {
      const stepUp = useStepUp();
      const [out, setOut] = useState<string[]>([]);
      const go = (action: () => Promise<string>) => () => {
        void stepUp.run(action).then((v) => setOut((o) => [...o, v]));
      };
      return (
        <div>
          <button type="button" onClick={go(first)}>one</button>
          <button type="button" onClick={go(second)}>two</button>
          {stepUp.prompt}
          <output>{out.slice().sort().join(',')}</output>
        </div>
      );
    }
    render(<Two />);
    fireEvent.click(screen.getByText('one'));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByText('two'));
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret-pass' } });
    await act(async () => { fireEvent.click(screen.getByText('Confirm password')); });
    expect(await screen.findByText('a,b')).toBeTruthy();
    expect(stepUpMock).toHaveBeenCalledTimes(1);
  });

  it('a wrong password keeps the prompt open with the UI error text; the action is not retried', async () => {
    const action = vi.fn().mockRejectedValue(required());
    stepUpMock.mockRejectedValue(new ApiError(400, 'invalid_current_password', 'x'));
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText('go'));
    fireEvent.change(await screen.findByLabelText('Your password'), { target: { value: 'wrong' } });
    await act(async () => { fireEvent.click(screen.getByText('Confirm password')); });
    expect((await screen.findByRole('alert')).textContent).toBe('Your current password is incorrect.');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('cancel rejects with step_up_cancelled; other errors pass through without a prompt', async () => {
    const action = vi.fn().mockRejectedValue(required());
    render(<Harness action={action} />);
    fireEvent.click(screen.getByText('go'));
    fireEvent.click(await screen.findByText('Cancel'));
    expect(await screen.findByText('err:step_up_cancelled')).toBeTruthy();
    cleanup();

    render(<Harness action={vi.fn().mockRejectedValue(new ApiError(409, 'last_admin', 'x'))} />);
    fireEvent.click(screen.getByText('go'));
    expect(await screen.findByText('err:last_admin')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('confirming the password never submits a form the prompt sits in (ch.131)', async () => {
    const action = vi.fn().mockRejectedValueOnce(required()).mockResolvedValueOnce('done');
    const outer = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    stepUpMock.mockResolvedValue({});
    function Nested() {
      const stepUp = useStepUp();
      return (
        <form onSubmit={outer}>
          <button type="button" onClick={() => { void stepUp.run(action); }}>go</button>
          {stepUp.prompt}
        </form>
      );
    }
    render(<Nested />);
    fireEvent.click(screen.getByText('go'));
    fireEvent.change(await screen.findByLabelText('Your password'), { target: { value: 'secret-pass' } });
    await act(async () => { fireEvent.click(screen.getByText('Confirm password')); });
    expect(action).toHaveBeenCalledTimes(2);
    expect(outer).not.toHaveBeenCalled();
  });
});
