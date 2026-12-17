import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { setSession } from '../api/client';
import { flash } from '../flash';
import { authApi, recipeApi } from '../api/endpoints';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { t } from '../i18n';
import { passwordHint, PasswordField } from '../passwordField';
import { dateTime, ErrorBox, kcal, label } from '../ui';

export const ACCOUNT_DELETED_NOTICE = 'Your account and all of its data have been deleted.';

export function AccountPage() {
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ['me'], queryFn: authApi.me });
  // The page is in the address, so Back from a recipe returns to the same page.
  const [page, go] = usePage();
  const ratings = useQuery({
    queryKey: ['my-ratings', page],
    queryFn: () => recipeApi.myRatings(page),
    placeholderData: keepPreviousData,
  });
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
    <section>
      <PageTitle>{t('Account')}</PageTitle>
      <div className="card">
        <ErrorBox error={me.error} />
        {me.data && (
          <p>{me.data.email} ({label(me.data.role)}, {me.data.emailVerified ? t('email verified') : t('email not verified')})</p>
        )}
      </div>
      <form className="card narrow" onSubmit={submit}>
        <h2>{t('Change password')}</h2>
        <PasswordField label={t('Current password')} autoComplete="current-password" value={current} onChange={setCurrent} />
        <PasswordField label={t('New password')} hint={`${passwordHint()} ${t('All devices will be signed out.')}`}
          autoComplete="new-password" checkPolicy value={next} onChange={setNext} />
        <ErrorBox error={change.error} />
        <button type="submit" className="primary" disabled={change.isPending}>{t('Change password')}</button>
      </form>
      <Devices />
      <div className="card">
        <h2>{t('Recipes you have rated')}</h2>
        <ErrorBox error={ratings.error} />
        {ratings.data?.total === 0 && <p className="muted">{t('None yet. Rate recipes on a recipe page.')}</p>}
        <table className="table">
          <tbody>
            {ratings.data?.items.map((r) => (
              <tr key={r.recipeId}>
                <td><Link to={`/recipes/${r.recipeId}`}>{r.recipeName ?? `#${r.recipeId}`}</Link></td>
                <td>{'★'.repeat(r.rating)}</td>
                <td>{label(r.category)}</td>
                <td>{kcal(r.calories)}</td>
                <td className="muted">{dateTime(r.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager name={t('Rating pages')} page={page} data={ratings.data} busy={ratings.isFetching} go={go} />
      </div>
      <DeleteAccount />
    </section>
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
    <form className="card narrow" onSubmit={submit} aria-labelledby="delete-title">
      <h2 id="delete-title" className="error">{t('Delete account')}</h2>
      <p className="small">
        {t('Permanently deletes your account, health profile, preferences, meal plans and recipe ratings. This cannot be undone. All devices will be signed out. Security logs are kept but no longer linked to the account.')}
      </p>
      <PasswordField label={t('Current password')} autoComplete="current-password" value={password} onChange={setPassword} />
      <label className="small">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
        {t('I understand my data will be permanently deleted.')}
      </label>
      <ErrorBox error={remove.error} />
      <button type="submit" className="danger" disabled={!confirmed || remove.isPending}>{t('Permanently delete account')}</button>
    </form>
  );
}
