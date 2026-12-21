import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { setSession } from '../api/client';
import { flash } from '../flash';
import { authApi, profileApi } from '../api/endpoints';
import { PageTitle } from '../pageTitle';
import { t } from '../i18n';
import { passwordHint, PasswordField } from '../passwordField';
import { dateTime, dayOfTime, ErrorBox, label } from '../ui';
import { HealthSharing, MyData } from './PrivacySettings';
import { premiumUntil, ServicePlanCard, useSubscription } from '../premium';
import { initialOf } from '../accountMenu';
import { SponsoredSettingsCard } from '../sponsored';
import { PlanReminderCard } from '../planReminder';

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
              {!admin && <DisplayName />}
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
      {/* Ch.148: a long page on a phone; jump to a part instead of scrolling for it. */}
      {me.data && (
        <nav className="account-index" aria-label={t('On this page')}>
          {!admin && (
            <>
              <a href="#service-plan">{t('Plan and payments')}</a>
              <a href="#sponsored">{t('Sponsored suggestions')}</a>
              <a href="#email-reminders">{t('Email reminders')}</a>
              <a href="#your-recipes">{t('Your recipes')}</a>
              <a href="#health-sharing">{t('Privacy')}</a>
            </>
          )}
          <a href="#security">{t('Sign-in and security')}</a>
        </nav>
      )}
      {me.data && !admin && (
        <>
          <p className="account-group">{t('Using the app')}</p>
          <ServicePlanCard />
          <SponsoredSettingsCard />
          <PlanReminderCard />
          <div className="card" id="your-recipes">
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
          <p className="account-group" id="security">{t('Sign-in and security')}</p>
          <ChangePassword />
          <Devices />
          {!admin && <DeleteAccount />}
        </>
      )}
    </section>
  );
}

/** POST /auth/change-password; every device is signed out, so the login page follows. */
/**
 * Ch.148 (round 2): the name belongs with the account, not with food preferences. The profile is saved whole, so
 * the preferences are sent back as they are.
 */
function DisplayName() {
  const queryClient = useQueryClient();
  const profile = useQuery({ queryKey: ['profile'], queryFn: profileApi.get });
  const [name, setName] = useState<string | null>(null);
  const shown = name ?? profile.data?.displayName ?? '';
  const save = useMutation({
    mutationFn: () => {
      const p = profile.data!;
      return profileApi.put({
        dietaryFlags: p.dietaryFlags, cuisines: p.cuisines, favoriteIngredients: p.favoriteIngredients,
        excludedIngredients: p.excludedIngredients, maxCookMinutes: p.maxCookMinutes, bloodType: p.bloodType ?? null,
        displayName: shown.trim() || null,
      });
    },
    onSuccess: (data) => { queryClient.setQueryData(['profile'], data); setName(null); },
  });
  if (!profile.data) return null;
  return (
    <form className="row display-name" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <input aria-label={t('Display name')} placeholder={t('Display name')} maxLength={80} value={shown}
        onChange={(e) => { setName(e.target.value); save.reset(); }} />
      <button type="submit" disabled={save.isPending || shown === (profile.data.displayName ?? '')}>{t('Save name')}</button>
      {save.isSuccess && <span className="ok small" role="status">{t('Saved.')}</span>}
      <ErrorBox error={save.error} />
    </form>
  );
}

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
      {/* Ch.148: "stack": one block per device on a phone instead of five columns that scroll. */}
      <table className="table stack">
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
              <td data-label={t('Signed in')}>{dateTime(s.createdAt)}</td>
              <td data-label={t('Last active')}>{dateTime(s.lastUsedAt)}</td>
              <td className="muted" data-label={t('Expires')}>{dateTime(s.expiresAt)}</td>
              <td className="stack-action">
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
  // Ch.158: Premium that is paid for ends with the account and is not refunded, so it is said here.
  const subscription = useSubscription();
  const until = subscription.data?.tier === 'premium' ? premiumUntil(subscription.data) : null;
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
      {until && (
        <p className="warn" data-delete-premium>
          {t('You have Premium until {date}. Deleting the account ends it at once and does not refund it; ask support for a refund first.', { date: dayOfTime(until) })}{' '}
          <Link to="/support">{t('Help and support')}</Link>
        </p>
      )}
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
