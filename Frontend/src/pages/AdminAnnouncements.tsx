import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { adminApi, AdminAnnouncement, MAX_ANNOUNCEMENT_DAYS } from '../api/endpoints';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { useStepUp } from '../stepUp';
import { dateTime, ErrorBox } from '../ui';
import { AdminSubNav } from './AdminMoneyNav';

const STATE_TEXT = { active: 'Shown', expired: 'Expired', withdrawn: 'Withdrawn' } as const;

/** Ch.133 (A5): announcements to every account, in English and Vietnamese, for 1–30 days. */
export function AdminAnnouncementsPage() {
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['admin', 'announcements', page], queryFn: () => adminApi.announcements(page), placeholderData: keepPreviousData,
  });
  const full = list.data ? list.data.active >= list.data.maxActive : false;
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Announcements')}</PageTitle>
      <AdminSubNav group="operations" />
      <p className="muted">
        {t('Every account sees an announcement on its Notifications page until it expires or you withdraw it. Trials do not see it, and nothing is sent by email.')}
      </p>
      {list.data && (
        <p className="small">
          {t('{n} of at most {max} shown now.', { n: num(list.data.active), max: num(list.data.maxActive) })}
        </p>
      )}
      {full ? <p className="muted">{t('Withdraw an announcement before publishing another.')}</p> : <PublishForm />}
      <ErrorBox error={list.error} />
      {list.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {list.data?.total === 0 && <p className="muted">{t('No announcement yet.')}</p>}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((item) => <AnnouncementRow key={item.id} item={item} />)}
        </ul>
      )}
      <Pager name={t('Announcement pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </section>
  );
}

function PublishForm() {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const empty = { titleEn: '', bodyEn: '', titleVi: '', bodyVi: '', days: '7', reason: '' };
  const [form, setForm] = useState(empty);
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const publish = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.publishAnnouncement({
      titleEn: form.titleEn.trim(), bodyEn: form.bodyEn.trim(), titleVi: form.titleVi.trim(), bodyVi: form.bodyVi.trim(),
      days: Number(form.days), reason: form.reason.trim(),
    })),
    onSuccess: () => {
      setForm(empty);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'announcements'] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    publish.mutate();
  };
  return (
    <>
      <form className="card report-form announcement-form" onSubmit={submit}>
        <h2>{t('New announcement')}</h2>
        <div className="announcement-langs">
          <fieldset>
            <legend>{t('English')}</legend>
            <label>{t('Title')}<input required minLength={3} maxLength={120} lang="en" value={form.titleEn} onChange={set('titleEn')} /></label>
            <label>{t('Text')}<textarea required rows={4} minLength={5} maxLength={1000} lang="en" value={form.bodyEn} onChange={set('bodyEn')} /></label>
          </fieldset>
          <fieldset>
            <legend>{t('Vietnamese')}</legend>
            <label>{t('Title')}<input required minLength={3} maxLength={120} lang="vi" value={form.titleVi} onChange={set('titleVi')} /></label>
            <label>{t('Text')}<textarea required rows={4} minLength={5} maxLength={1000} lang="vi" value={form.bodyVi} onChange={set('bodyVi')} /></label>
          </fieldset>
        </div>
        <div className="row">
          <label>
            {t('Shown for (days, 1–{max})', { max: num(MAX_ANNOUNCEMENT_DAYS) })}
            <input type="number" required min={1} max={MAX_ANNOUNCEMENT_DAYS} step={1} value={form.days} onChange={set('days')} />
          </label>
          <label className="grow">
            {t('Reason for the audit log')}
            <input required minLength={3} maxLength={200} value={form.reason} onChange={set('reason')} />
          </label>
        </div>
        <ErrorBox error={publish.error} />
        <div className="row"><button type="submit" className="primary" disabled={publish.isPending}>{t('Publish')}</button></div>
      </form>
      {/* Outside the form: the password form inside it would submit this one too (ch.131). */}
      {stepUp.prompt}
    </>
  );
}

function AnnouncementRow({ item }: { item: AdminAnnouncement }) {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const withdraw = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.withdrawAnnouncement(item.id, reason.trim())),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'announcements'] }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    withdraw.mutate();
  };
  const pill = item.state === 'active' ? 'pill ok' : 'pill closed';
  return (
    <li className="card" data-admin-announcement={item.id}>
      <p><span className={pill}>{t(STATE_TEXT[item.state])}</span> <strong lang="en">{item.titleEn}</strong></p>
      <p className="small" lang="en">{item.bodyEn}</p>
      <p className="small" lang="vi"><strong>{item.titleVi}</strong>: {item.bodyVi}</p>
      <p className="muted small">
        {item.state === 'withdrawn' && item.withdrawnAt
          ? t('Published {from}, withdrawn {to}.', { from: dateTime(item.createdAt), to: dateTime(item.withdrawnAt) })
          : t('Published {from}, shown until {to}.', { from: dateTime(item.createdAt), to: dateTime(item.expiresAt) })}
      </p>
      {item.state === 'active' && !asking && (
        <div className="row"><button type="button" onClick={() => setAsking(true)}>{t('Withdraw')}</button></div>
      )}
      {item.state === 'active' && asking && (
        <form className="row support-close" onSubmit={submit}>
          <input required minLength={3} maxLength={200} aria-label={t('Reason for the audit log')}
            placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="submit" disabled={withdraw.isPending}>{t('Withdraw announcement')}</button>
          <button type="button" className="link" onClick={() => setAsking(false)}>{t('Cancel')}</button>
        </form>
      )}
      {stepUp.prompt}
      <ErrorBox error={withdraw.error} />
    </li>
  );
}
