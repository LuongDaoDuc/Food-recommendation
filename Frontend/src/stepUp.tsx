import { FormEvent, ReactNode, useCallback, useId, useRef, useState } from 'react';
import { ApiError } from './api/client';
import { authApi } from './api/endpoints';
import { t } from './i18n';
import { PasswordField } from './passwordField';
import { ErrorBox } from './ui';

/**
 * Step-up before sensitive admin actions (ch.46).
 *
 * `run(action)` calls the action; when the Backend answers
 * 403 step_up_required it shows a password prompt, calls POST /auth/step-up
 * (which swaps in an access token valid for admin changes for 5 minutes) and
 * then runs the SAME action once more. Cancelling rejects with
 * `step_up_cancelled`. Within the 5 minutes further actions go straight
 * through, because the token already carries the step-up.
 */
export function useStepUp(): { run: <T>(action: () => Promise<T>) => Promise<T>; prompt: ReactNode } {
  const [open, setOpen] = useState(false);
  // Ch.159: every action waiting for the same prompt (two buttons pressed before it was answered); one used to be
  // replaced by the next and never finished.
  const waiters = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'step_up_required')) throw error;
    }
    await new Promise<void>((resolve, reject) => {
      waiters.current.push({ resolve, reject });
      setOpen(true);
    });
    return action();
  }, []);

  const finish = (error?: unknown) => {
    const waiting = waiters.current;
    waiters.current = [];
    setOpen(false);
    for (const w of waiting) {
      if (error) w.reject(error);
      else w.resolve();
    }
  };

  const prompt = open ? (
    <StepUpForm
      onConfirmed={() => finish()}
      onCancel={() => finish(new ApiError(0, 'step_up_cancelled', 'Step-up cancelled'))}
    />
  ) : null;
  return { run, prompt };
}

function StepUpForm({ onConfirmed, onCancel }: { onConfirmed: () => void; onCancel: () => void }) {
  const titleId = useId();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // React events bubble through the component tree: never submit a form around this one.
    event.stopPropagation();
    setBusy(true);
    setError(null);
    try {
      await authApi.stepUp(password);
      setPassword('');
      onConfirmed();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <form className="confirm step-up" role="dialog" aria-labelledby={titleId} onSubmit={submit}>
      <p id={titleId}><b>{t('Confirm your password')}</b></p>
      <p className="muted small">
        {t('Admin actions require re-entering your password. After confirming, you have 5 minutes to perform other admin actions without entering it again. After 5 wrong attempts the account is locked for 15 minutes.')}
      </p>
      <PasswordField label={t('Your password')} autoComplete="current-password" maxLength={128} autoFocus
        value={password} onChange={setPassword} />
      <ErrorBox error={error} />
      <div className="row">
        <button type="submit" className="primary" disabled={busy || password.length === 0}>{t('Confirm password')}</button>
        <button type="button" onClick={onCancel} disabled={busy}>{t('Cancel')}</button>
      </div>
    </form>
  );
}
