import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { adminApi, AdminSupportTicket, SupportStatus } from '../api/endpoints';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { useStepUp } from '../stepUp';
import { dateTime, ErrorBox } from '../ui';
import { SUPPORT_CATEGORY_TEXT, SupportStatusPill, SupportThread } from './SupportPage';
import { AdminSubNav } from './AdminMoneyNav';

const STATUS_TABS: SupportStatus[] = ['open', 'answered', 'closed'];
const TAB_TEXT: Record<SupportStatus, string> = { open: 'Waiting', answered: 'Answered', closed: 'Closed' };
const LANGUAGE_TEXT = { en: 'English', vi: 'Vietnamese' } as const;

/** Ch.132 (A4): the support inbox. Administrators never see who asked. */
export function AdminSupportPage() {
  const [status, setStatus] = useState<SupportStatus>('open');
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['admin', 'support', status, page],
    queryFn: () => adminApi.support({ status, page }),
    placeholderData: keepPreviousData,
  });
  const choose = (next: SupportStatus) => {
    setStatus(next);
    go(1, { replace: true });
  };
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Support questions')}</PageTitle>
      <AdminSubNav group="operations" />
      <p className="muted">
        {t('You see whether a question came from an account or a trial, never which one or its email address. Accounts read your answer on the web. A trial gets one answer by email; the question then closes and the address is deleted.')}
      </p>
      <div className="plan-toolbar" role="group" aria-label={t('Show questions')}>
        {STATUS_TABS.map((key) => (
          <button key={key} type="button" className={status === key ? 'on' : undefined} aria-pressed={status === key}
            onClick={() => choose(key)}>
            {t(TAB_TEXT[key])}
            {key === 'open' && list.data ? ` (${num(list.data.open)})` : ''}
          </button>
        ))}
      </div>
      <ErrorBox error={list.error} />
      {list.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {list.data?.total === 0 && (
        <p className="muted">{status === 'open' ? t('No question is waiting.') : t('No question here yet.')}</p>
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((item) => (
            <li key={item.id} className="card" data-admin-support={item.id}>
              <p>
                {item.priority && <><span className="pill ok" data-support-priority>{t('Premium, answer first')}</span>{' '}</>}
                <Link to={`/admin/support/${item.id}`}>{item.subject}</Link>
              </p>
              <p className="muted small">
                {t(SUPPORT_CATEGORY_TEXT[item.category])}.{' '}
                {item.asker === 'account'
                  ? t('From an account, last message {time}.', { time: dateTime(item.updatedAt) })
                  : t('From a trial, last message {time}.', { time: dateTime(item.updatedAt) })}
              </p>
            </li>
          ))}
        </ul>
      )}
      <Pager name={t('Question pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </section>
  );
}

/** Ch.132 (A4): one question; answer it or close it. Both need a recent password check. */
export function AdminSupportTicketPage() {
  const { id = '' } = useParams();
  const ticket = useQuery({ queryKey: ['admin', 'support', 'ticket', id], queryFn: () => adminApi.supportTicket(id) });
  const data = ticket.data;
  return (
    <section>
      <p className="back"><Link to="/admin/support">{t('Support questions')}</Link></p>
      <PageTitle>{data ? data.subject : t('Question')}</PageTitle>
      <ErrorBox error={ticket.error} />
      {ticket.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {data && (
        <>
          <p className="small">
            <SupportStatusPill status={data.status} />{' '}
            {data.priority && <><span className="pill ok" data-support-priority>{t('Premium, answer first')}</span>{' '}</>}
            <span className="muted">
              {t(SUPPORT_CATEGORY_TEXT[data.category])}.{' '}
              {data.asker === 'account' ? t('From an account.') : t('From a trial.')}{' '}
              {t('Asked in {language}.', { language: t(LANGUAGE_TEXT[data.language]) })}
            </span>
          </p>
          <SupportThread ticket={data} personLabel={data.asker === 'account' ? t('Account') : t('Trial')} />
          {data.status !== 'closed' && <ReplyForm ticket={data} />}
          {data.status !== 'closed' && <CloseForm ticket={data} />}
        </>
      )}
    </section>
  );
}

function useSaved(id: string) {
  const queryClient = useQueryClient();
  return (next: AdminSupportTicket) => {
    queryClient.setQueryData(['admin', 'support', 'ticket', id], next);
    void queryClient.invalidateQueries({ queryKey: ['admin'], predicate: (q) => q.queryKey[2] !== 'ticket' });
  };
}

function ReplyForm({ ticket }: { ticket: AdminSupportTicket }) {
  const stepUp = useStepUp();
  const saved = useSaved(ticket.id);
  const [message, setMessage] = useState('');
  const guest = ticket.asker === 'guest';
  const send = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.supportReply(ticket.id, message.trim())),
    onSuccess: (next) => { saved(next); setMessage(''); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };
  return (
    <>
      <form className="card report-form support-reply" onSubmit={submit}>
        <h2>{t('Answer')}</h2>
        <p className="muted small">
          {guest
            ? t('Sent by email in {language}, once. The question then closes and the address is deleted, so answer everything at once.', {
                language: t(LANGUAGE_TEXT[ticket.language]),
              })
            : t('The account reads it on the Help and support page and can reply.')}
        </p>
        <label>
          {t('Your answer')}
          <textarea required rows={5} minLength={2} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <ErrorBox error={send.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={send.isPending}>
            {guest ? t('Send answer by email') : t('Send answer')}
          </button>
        </div>
      </form>
      {/* Outside the form: the password form inside it would submit this one too (ch.131). */}
      {stepUp.prompt}
    </>
  );
}

function CloseForm({ ticket }: { ticket: AdminSupportTicket }) {
  const stepUp = useStepUp();
  const saved = useSaved(ticket.id);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const close = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.supportClose(ticket.id, reason.trim())),
    onSuccess: saved,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    close.mutate();
  };
  if (!asking) {
    return (
      <div className="row support-close">
        <button type="button" onClick={() => setAsking(true)}>{t('Close without answering')}</button>
      </div>
    );
  }
  return (
    <>
      <form className="row support-close" onSubmit={submit}>
        <input required minLength={3} maxLength={200} aria-label={t('Reason for the audit log')}
          placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
        <button type="submit" disabled={close.isPending}>{t('Close question')}</button>
        <button type="button" className="link" onClick={() => setAsking(false)}>{t('Cancel')}</button>
      </form>
      {stepUp.prompt}
      <ErrorBox error={close.error} />
    </>
  );
}
