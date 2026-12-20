import { FormEvent, useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { ApiError } from '../api/client';
import { authApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { flash } from '../flash';
import { PageTitle } from '../pageTitle';
import { t } from '../i18n';
import { passwordHint, PasswordField } from '../passwordField';
import { ErrorBox, Field } from '../ui';
import { clearPremiumIntent, peekPremiumIntent, rememberPremiumIntent } from '../signupIntent';

export const INVALID_LOGIN = 'Incorrect email or password, or the account is locked.';
// The Backend words these neutrally on purpose (no account enumeration); the
// UI text keeps that: it never says whether the address exists.
const REGISTER_ACCEPTED = 'If this address can be registered, check your inbox for the next step.';
const RESEND_ACCEPTED = 'If this address belongs to an unverified account, check your inbox.';
const FORGOT_ACCEPTED = 'If this address belongs to an active account, check your inbox for a password reset link.';

/** Small helper: run an async submit with busy/error state. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/**
 * Where to go after signing in (L13): the page the visitor came from, unless
 * this account may not open it (an Admin signed out there, then a user signed in,
 * or the reverse: an Admin does not use the pages of users and guests).
 */
export function pageAfterLogin(role: string, from: string | undefined): string {
  if (!from) return role === 'admin' ? '/admin' : '/recommendations';
  if (role === 'admin') return USER_PAGE.test(from) ? '/admin' : from;
  return /^\/admin(\/|\?|$)/.test(from) ? '/recommendations' : from;
}

/** Pages of users and guests (App.tsx routes without 'admin'); public pages are not listed. */
const USER_PAGE = /^\/(recommendations|meal-plans|reports|support|profile|offers|notifications|account\/payment-result|recipes\/(saved|rated|not-suggested))(\/|\?|$)/;

export function LoginPage() {
  const { login, trial, ready, user } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useSubmit();
  const state = location.state as { from?: string } | null;
  // One-shot notice (account deleted, ch.43); read during render, cleared after mount.
  const [notice] = useState(() => flash.peek());
  useEffect(() => flash.clear(), []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      try {
        await login(email, password); // then the redirect below
      } catch (e) {
        // The Backend answers every failed login with the same 401 (no account
        // enumeration); show one neutral text without guessing the reason.
        if (e instanceof ApiError && e.status === 401) throw new Error(INVALID_LOGIN);
        throw e;
      }
    });
  };

  // Ch.144: chosen Premium before registering; read once, on the first render that has the account.
  const [intent] = useState(() => (state?.from ? null : peekPremiumIntent()));
  // Just signed in, or opened while signed in.
  if (ready && user) {
    if (intent) clearPremiumIntent();
    return <Navigate to={user.role === 'user' && intent ? intent : pageAfterLogin(user.role, state?.from)} replace />;
  }
  return (
    <form className="card narrow" onSubmit={submit}>
      <PageTitle>{t('Sign in')}</PageTitle>
      {notice && <p className="ok" role="status">{t(notice)}</p>}
      {trial === 'active' && (
        <p className="muted">
          {t('Trial meal plans and preferences are not added to your account. After you sign out, you can continue the trial from the home page of this browser until it expires.')}
        </p>
      )}
      <Field label={t('Email')}>
        <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <PasswordField label={t('Password')} autoComplete="current-password" value={password} onChange={setPassword} />
      <ErrorBox error={error} />
      <button type="submit" className="primary" disabled={busy}>{t('Sign in')}</button>
      <p className="small links">
        <Link to="/forgot-password">{t('Forgot password?')}</Link> <Link to="/register">{t('Create account')}</Link>{' '}
        <Link to="/verify-email">{t('Verify email')}</Link>
      </p>
      <p className="muted small">{t('After 5 wrong attempts the account is locked for 15 minutes.')}</p>
    </form>
  );
}

export function RegisterPage() {
  const [params] = useSearchParams();
  const premium = params.get('next') === 'premium';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (password !== confirm) throw new Error('The two passwords do not match.');
      await authApi.register(email, password);
      if (premium) rememberPremiumIntent();
      setDone(REGISTER_ACCEPTED);
    });
  };

  if (done) {
    return (
      <div className="card narrow">
        <PageTitle>{t('Check your email')}</PageTitle>
        <p>{t(done)}</p>
        <p>
          {t('Open the verification link in the email, or paste the code on the')}{' '}
          <Link to="/verify-email">{t('verify email')}</Link>{' '}
          {t('page. You will need the password you just chose.')}
        </p>
      </div>
    );
  }
  return (
    <form className="card narrow" onSubmit={submit}>
      <PageTitle>{t('Create account')}</PageTitle>
      {premium && (
        <p className="muted" data-signup-premium>
          {t('You chose Premium. After you verify your email and sign in on this browser, the page to buy it opens.')}
        </p>
      )}
      <Field label={t('Email')}>
        <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <PasswordField label={t('Password')} hint={passwordHint()} autoComplete="new-password" checkPolicy value={password}
        onChange={setPassword} />
      <PasswordField label={t('Confirm password')} autoComplete="new-password" value={confirm} onChange={setConfirm} />
      <ErrorBox error={error} />
      <button type="submit" className="primary" disabled={busy}>{t('Register')}</button>
      <p className="muted small links">
        <Link to="/privacy">{t('How your data is used')}</Link> <Link to="/terms">{t('Terms of use')}</Link>
      </p>
    </form>
  );
}

/**
 * Token from an e-mail link (?token=…): read once, then removed from the
 * address bar (replace, no history entry) so it is not left in the browser
 * history or shown on screen-shares. index.html also sets no-referrer.
 */
function useTokenFromLink(): [string, (value: string) => void] {
  const [params, setParams] = useSearchParams();
  const [token, setToken] = useState(params.get('token') ?? '');
  useEffect(() => {
    if (params.has('token')) {
      const next = new URLSearchParams(params);
      next.delete('token');
      setParams(next, { replace: true });
    }
  }, [params, setParams]);
  return [token, setToken];
}

export function VerifyEmailPage() {
  const [token, setToken] = useTokenFromLink();
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const verify = useSubmit();
  const resend = useSubmit();

  return (
    <div className="card narrow">
      <PageTitle>{t('Verify email')}</PageTitle>
      <form onSubmit={(e) => {
        e.preventDefault();
        void verify.run(async () => {
          await authApi.verifyEmail(token.trim(), password);
          setPassword('');
          setMessage('Your email has been verified. You can now sign in.');
        });
      }}>
        <Field label={t('Verification code')}>
          <input required value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <PasswordField label={t('Password you registered with')} autoComplete="current-password"
          hint={t('This stops someone else from activating an account with your email.')} value={password}
          onChange={setPassword} />
        <ErrorBox error={verify.error} />
        <button type="submit" className="primary" disabled={verify.busy}>{t('Verify')}</button>
      </form>
      {message && <p className="ok">{t(message)} <Link to="/login">{t('Sign in')}</Link></p>}
      <hr />
      <form onSubmit={(e) => {
        e.preventDefault();
        void resend.run(async () => {
          await authApi.resendVerification(email);
          setMessage(RESEND_ACCEPTED);
        });
      }}>
        <Field label={t("Didn't get it? Resend to email")}>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <ErrorBox error={resend.error} />
        <button type="submit" disabled={resend.busy}>{t('Resend (every 60 seconds)')}</button>
      </form>
    </div>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();
  return (
    <form className="card narrow" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        await authApi.forgotPassword(email);
        setMessage(FORGOT_ACCEPTED);
      });
    }}>
      <PageTitle>{t('Forgot password')}</PageTitle>
      <Field label={t('Email')}>
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <ErrorBox error={error} />
      {message && (
        <p className="ok">
          {t(message)} {t('The link is valid for 30 minutes.')} <Link to="/reset-password">{t('Enter code')}</Link>
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>{t('Send reset link')}</button>
    </form>
  );
}

export function ResetPasswordPage() {
  const [token, setToken] = useTokenFromLink();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  if (done) {
    return (
      <div className="card narrow">
        <p className="ok">{t('Your new password is set. All old sessions have been signed out.')}</p>
        <Link to="/login" className="button primary">{t('Sign in')}</Link>
      </div>
    );
  }
  return (
    <form className="card narrow" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        await authApi.resetPassword(token.trim(), password);
        setDone(true);
      });
    }}>
      <PageTitle>{t('Reset password')}</PageTitle>
      <Field label={t('Reset code')}>
        <input required value={token} onChange={(e) => setToken(e.target.value)} />
      </Field>
      <PasswordField label={t('New password')} hint={passwordHint()} autoComplete="new-password" checkPolicy value={password}
        onChange={setPassword} />
      <ErrorBox error={error} />
      <button type="submit" className="primary" disabled={busy}>{t('Set password')}</button>
    </form>
  );
}
