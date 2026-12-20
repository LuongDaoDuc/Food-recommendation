import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { setSession } from '../api/client';
import { flash } from '../flash';
import { authApi } from '../api/endpoints';
import { PageTitle } from '../pageTitle';
import { t } from '../i18n';
import { passwordHint, PasswordField } from '../passwordField';
import { dateTime, ErrorBox, label } from '../ui';
import { HealthSharing, MyData } from './PrivacySettings';
import { ServicePlanCard } from '../premium';
import { initialOf } from '../accountMenu';
import { SponsoredSettingsCard } from '../sponsored';

export const ACCOUNT_DELETED_NOTICE = 'Your account and all of its data have been deleted.';

/**
 * Ch.139: one column of cards in two groups. What the account does in the app
 * comes first; sign-in, devices and deleting the account come last. An Admin
 * only administers, so their page has the summary and the security group.
 */
export function AccountPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: authApi.me });
  const admin = me.data?.role === 'admin';
  // Ch.140: "Upgrade to Premium" on /pricing opens /account#service-plan; the card exists once the account is known.
  const { hash } = useLocation();
  const loaded = Boolean(me.data);
  useEffect(() => {
    if (loaded && hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView?.();
  }, [loaded, hash]);
  return (
    <section className="account-page">
      <PageTitle>{t('Account')}</PageTitle>
      <div className="card account-summary">
        <ErrorBox error={me.error} />
        {me.isPending && <p className="muted" role="status">{t('Loading…')}</p>}
        {me.data && (
          <>
            <span className="avatar large" aria-hidden="true">{initialOf(me.data.email)}</span>
            <div>
              <p className="account-email">{me.data.email}</p>
              <p className="account-facts">
                <span>{label(me.data.role)}</span>
                <span className={me.data.emailVerified ? 'pill ok' : 'pill warn'}>
                  {me.data.emailVerified ? t('email verified') : t('email not verified')}
                </span>
              </p>
            </div>
          </>
        )}
      </div>
      {me.data && !admin && (
        <>
          <p className="account-group">{t('Using the app')}</p>
          <ServicePlanCard />
          <SponsoredSettingsCard />
          <div className="card">
            <h2>{t('Your recipes')}</h2>
            <p>{t('The recipes you rated, saved or do not want suggested are with the other recipes.')}</p>
            <p className="links">
              <Link to="/recipes/rated">{t('Rated recipes')}</Link>
              <Link to="/recipes/saved">{t('Saved recipes')}</Link>
              <Link to="/recipes/not-suggested">{t('Recipes not suggested')}</Link>
              <Link to="/reports">{t('Your reports')}</Link>
              <Link to="/support">{t('Your questions')}</Link>
            </p>
          </div>
          <HealthSharing />
          <MyData />
        </>
      )}
      {me.data && (
        <>
          <p className="account-group">{t('Sign-in and security')}</p>
          <ChangePassword />
          <Devices />
          {!admin && <DeleteAccount />}
        </>
      )}
    </section>
  );
}

/** POST /auth/change-password; every device is signed out, so the login page follows. */
function ChangePassword() {
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const change = useMutation({
    mutationFn: () => authApi.changePassword(current, next),
    onSuccess: () => navigate('/login', { replace: true }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change.mutate();
  };
  return (
    <form className="card" onSubmit={submit} aria-labelledby="password-title">
      <h2 id="password-title">{t('Change password')}</h2>
      <div className="account-form">
        <PasswordField label={t('Current password')} autoComplete="current-password" value={current} onChange={setCurrent} />
        <PasswordField label={t('New password')} hint={`${passwordHint()} ${t('All devices will be signed out.')}`}
          autoComplete="new-password" checkPolicy value={next} onChange={setNext} />
        <ErrorBox error={change.error} />
        <button type="submit" className="primary" disabled={change.isPending}>{t('Change password')}</button>
      </div>
    </form>
  );
}

/** Signed-in devices (GET /auth/sessions); sign out one or all others. */
function Devices() {
  const queryClient = useQueryClient();
  const sessions = useQuery({ queryKey: ['my-sessions'], queryFn: authApi.sessions });
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['my-sessions'] });
  const revoke = useMutation({
    mutationFn: authApi.revokeSession,
    onSuccess: () => {
      setNotice(t('Device signed out.'));
      return refresh();
    },
  });
  const revokeOthers = useMutation({
    mutationFn: authApi.revokeOtherSessions,
    onSuccess: (result) => {
      setNotice(result.revoked === 0
        ? t('There are no other devices.')
        : t(result.revoked === 1 ? 'Signed out {n} other device.' : 'Signed out {n} other devices.', { n: result.revoked }));
      return refresh();
    },
  });
  const items = sessions.data?.items ?? [];
  const others = items.filter((s) => !s.current).length;
  return (
    <div className="card" aria-labelledby="devices-title">
      <h2 id="devices-title">{t('Signed-in devices')}</h2>
      <p className="muted small">
        {t('Each sign-in is one session, for up to 7 days. The device name comes from the browser at sign-in. IP addresses are not stored.')}
      </p>
      <ErrorBox error={sessions.error ?? revoke.error ?? revokeOthers.error} />
      {notice && <p className="ok" role="status">{notice}</p>}
      {sessions.isPending && <p className="muted" role="status">{t('Loading…')}</p>}
      <table className="table">
        <thead>
          <tr><th>{t('Device')}</th><th>{t('Signed in')}</th><th>{t('Last active')}</th><th>{t('Expires')}</th><th /></tr>
        </thead>
        <tbody>
          {items.map((s) => (
            <tr key={s.id} data-testid="device-row">
              <td>
                {s.deviceLabel ?? t('Unknown device')}
                {s.current && <> <span className="pill ok">{t('This device')}</span></>}
              </td>
              <td>{dateTime(s.createdAt)}</td>
              <td>{dateTime(s.lastUsedAt)}</td>
              <td className="muted">{dateTime(s.expiresAt)}</td>
              <td>
                {!s.current && (
                  <button type="button" className="link danger" disabled={revoke.isPending}
                    onClick={() => revoke.mutate(s.id)} aria-label={t('Sign out {device} ({time})', { device: s.deviceLabel ?? t('device'), time: dateTime(s.createdAt) })}>
                    {t('Sign out')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="danger" disabled={others === 0 || revokeOthers.isPending}
        onClick={() => revokeOthers.mutate()}>
        {t('Sign out all other devices')}
      </button>
    </div>
  );
}

/** POST /auth/delete-account: password + explicit confirmation. */
function DeleteAccount() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const remove = useMutation({
    mutationFn: () => authApi.deleteAccount(password),
    onSuccess: () => {
      // The notice goes through flash: the guard's own redirect may win (see flash.ts).
      flash.set(ACCOUNT_DELETED_NOTICE);
      setSession(null);
      navigate('/login', { replace: true });
      queryClient.clear();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (confirmed) remove.mutate();
  };
  return (
    <form className="card danger-zone" onSubmit={submit} aria-labelledby="delete-title">
      <h2 id="delete-title">{t('Delete account')}</h2>
      <p>
        {t('Permanently deletes your account, health profile, preferences, meal plans, ratings, saved recipes and notes. This cannot be undone. All devices will be signed out. Security logs are kept but no longer linked to the account.')}
      </p>
      <div className="account-form">
        <PasswordField label={t('Current password')} autoComplete="current-password" value={password} onChange={setPassword} />
        <label className="inline">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
          {t('I understand my data will be permanently deleted.')}
        </label>
        <ErrorBox error={remove.error} />
        <button type="submit" className="danger" disabled={!confirmed || remove.isPending}>{t('Permanently delete account')}</button>
      </div>
    </form>
  );
}
