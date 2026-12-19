import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { privacyApi } from '../api/endpoints';
import { t } from '../i18n';
import { Pager } from '../paging';
import { download } from '../planExport';
import { dateTime, ErrorBox, todayIso } from '../ui';

/**
 * Must match HEALTH_SHARING_TEXT_VERSION in the Backend (src/privacy/health-sharing.ts).
 * Change both when the text below changes in meaning: everyone is then asked again.
 */
export const CONSENT_TEXT_VERSION = '2026-12-19';

const WHAT_IS_SHARED = [
  'Your sex, age, height, weight, BMI, activity level, goal and calorie target.',
  'Your health conditions, the potassium limit from your doctor if you entered one, and the ingredients you avoid.',
  'For your latest 3 meal plans: how many days meet the targets, and which vitamins and minerals they are short of.',
];

/** Ch.130 (U1): off until the person turns it on; withdrawing works at once. */
export function HealthSharing() {
  const queryClient = useQueryClient();
  const [agreed, setAgreed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const sharing = useQuery({ queryKey: ['health-sharing'], queryFn: privacyApi.sharing });
  const done = (text: string) => {
    setAgreed(false);
    setNotice(text);
    return queryClient.invalidateQueries({ queryKey: ['health-sharing'] });
  };
  const grant = useMutation({
    mutationFn: () => privacyApi.grant(CONSENT_TEXT_VERSION),
    onSuccess: () => done('Administrators can now view your health data.'),
  });
  const withdraw = useMutation({
    mutationFn: privacyApi.withdraw,
    onSuccess: () => done('Administrators can no longer view your health data.'),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setNotice(null);
    if (agreed) grant.mutate();
  };
  const on = sharing.data?.sharing === true;
  return (
    <div className="card" id="health-sharing" aria-labelledby="sharing-title">
      <h2 id="sharing-title">{t('Share your health data with administrators')}</h2>
      <p>
        {t('This is off unless you turn it on. It lets an administrator look into a problem with your meal plans. You can use everything in the app without it.')}
      </p>
      <p>{t('An administrator could then view:')}</p>
      <ul>{WHAT_IS_SHARED.map((line) => <li key={line}>{t(line)}</li>)}</ul>
      <p>
        {t('They cannot change this data, and do not see your dishes, notes or saved recipes. They have to confirm their password and give a reason, and every view is listed below for you.')}
      </p>
      <ErrorBox error={sharing.error ?? grant.error ?? withdraw.error} />
      {notice && <p className="ok" role="status">{t(notice)}</p>}
      {sharing.data && (on ? (
        <>
          <p><b>{t('Sharing is on since {time}.', { time: dateTime(sharing.data.since) })}</b></p>
          <button type="button" className="danger" disabled={withdraw.isPending}
            onClick={() => { setNotice(null); withdraw.mutate(); }}>{t('Stop sharing')}</button>
        </>
      ) : (
        <form onSubmit={submit}>
          <label className="small">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />{' '}
            {t('I know that health data is sensitive personal data, and I agree that administrators may view the data listed above. I can stop this at any time.')}
          </label>
          <p><button type="submit" disabled={!agreed || grant.isPending}>{t('Start sharing')}</button></p>
        </form>
      ))}
      <HealthViews />
    </div>
  );
}

function HealthViews() {
  const [page, setPage] = useState(1);
  const views = useQuery({ queryKey: ['health-sharing', 'views', page], queryFn: () => privacyApi.views(page) });
  return (
    <>
      <h3>{t('Who viewed your health data')}</h3>
      <ErrorBox error={views.error} />
      {views.data && (views.data.total === 0
        ? <p className="muted">{t('Nobody in the last 180 days.')}</p>
        : (
          <table className="table small">
            <thead><tr><th>{t('Time')}</th><th>{t('Administrator')}</th><th>{t('Reason')}</th></tr></thead>
            <tbody>
              {views.data.items.map((view) => (
                <tr key={view.id} data-testid="health-view-row">
                  <td>{dateTime(view.viewedAt)}</td>
                  <td>{view.viewerEmail ?? t('Deleted account')}</td>
                  <td>{view.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      <Pager name={t('Pages of views')} page={page} data={views.data} busy={views.isFetching} go={setPage} />
    </>
  );
}

/** Ch.130 (U8): everything stored about the account, as one file. */
export function MyData() {
  const save = useMutation({
    mutationFn: privacyApi.exportData,
    onSuccess: (data) => download(`my-data-${todayIso()}.json`, JSON.stringify(data, null, 2), 'application/json'),
  });
  return (
    <div className="card" aria-labelledby="my-data-title">
      <h2 id="my-data-title">{t('Your data')}</h2>
      <p>
        {t('Download what is stored about your account: profile, health data, meal plans, ratings, saved recipes, notes, devices and account activity. Your password is never part of the file.')}
      </p>
      <p className="muted small">
        {t('The file is in JSON format, which any text editor opens. It contains health data, so keep it in a safe place.')}
      </p>
      <ErrorBox error={save.error} />
      {save.isSuccess && <p className="ok" role="status">{t('Your file has been created.')}</p>}
      <button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{t('Download my data')}</button>
      <p className="links"><Link to="/privacy">{t('How your data is used')}</Link></p>
    </div>
  );
}
