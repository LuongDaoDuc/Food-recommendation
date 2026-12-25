import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { SUPPORT_CATEGORIES, supportApi, SupportCategory, SupportStatus, SupportTicket } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { dateTime, ErrorBox } from '../ui';

/** Ch.132: what each category means to the person asking. */
export const SUPPORT_CATEGORY_TEXT: Record<SupportCategory, string> = {
  account: 'My account or signing in',
  meal_plans: 'Meal plans',
  recipes: 'Recipes or recommendations',
  // Not "Something else": the recipe-report form uses that, translated as another error.
  other: 'Another topic',
};

export const SUPPORT_STATUS_TEXT: Record<SupportStatus, string> = {
  open: 'Waiting for an administrator',
  answered: 'Answered',
  closed: 'Closed',
};

export function SupportStatusPill({ status }: { status: SupportStatus }) {
  const kind = status === 'answered' ? 'pill ok' : status === 'open' ? 'pill waiting' : 'pill closed';
  return <span className={kind}>{t(SUPPORT_STATUS_TEXT[status])}</span>;
}

/** The conversation, oldest first; the administrator is never named. */
export function SupportThread({ ticket, personLabel }: { ticket: SupportTicket; personLabel: string }) {
  return (
    <ol className="support-thread">
      {ticket.messages.map((message, index) => (
        <li key={index} className={message.author === 'admin' ? 'from-admin' : 'from-person'}>
          <p className="muted small">
            <b>{message.author === 'admin' ? t('Administrator') : personLabel}</b> {dateTime(message.createdAt)}
          </p>
          <p className="support-body">{message.body}</p>
        </li>
      ))}
    </ol>
  );
}

/** Ch.132 (U3, G4): questions of this account or trial, and a form for a new one. */
export function SupportPage() {
  const [page, go] = usePage();
  const { role } = useAuth();
  // Ch.173: "Ask for a refund" next to a payment (premium.tsx) opens this page with the order code.
  const asked = useSearchParams()[0].get('refund') ?? '';
  const refund = role === 'user' && /^[A-Za-z0-9]{8,32}$/.test(asked) ? asked : null;
  const list = useQuery({
    queryKey: ['support', page], queryFn: () => supportApi.list(page), placeholderData: keepPreviousData,
  });
  return (
    <section>
      <PageTitle>{t('Help and support')}</PageTitle>
      <p className="muted">
        {t('Ask the administrators about your account, meal plans or recipes. For a mistake in one recipe, use “Report a problem” on the recipe page instead.')}
      </p>
      <AskForm key={refund ?? ''} refund={refund} full={list.data !== undefined && list.data.open >= list.data.maxOpen} maxOpen={list.data?.maxOpen ?? 3} />
      <h2>{t('Your questions')}</h2>
      <ErrorBox error={list.error} />
      {list.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {list.data?.total === 0 && <p className="muted">{t('You have not asked anything yet.')}</p>}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((item) => (
            <li key={item.id} className="card" data-support={item.id}>
              <p><Link to={`/support/${item.id}`}>{item.subject}</Link></p>
              <p className="small">
                <SupportStatusPill status={item.status} />{' '}
                <span className="muted">
                  {t(SUPPORT_CATEGORY_TEXT[item.category])}.{' '}
                  {item.messageCount === 1
                    ? t('1 message, last {time}.', { time: dateTime(item.updatedAt) })
                    : t('{n} messages, last {time}.', { n: num(item.messageCount), time: dateTime(item.updatedAt) })}
                </span>
              </p>
            </li>
          ))}
        </ul>
      )}
      <Pager name={t('Question pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </section>
  );
}

function AskForm({ refund, full, maxOpen }: { refund: string | null; full: boolean; maxOpen: number }) {
  const { role } = useAuth();
  const guest = role === 'guest';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<SupportCategory | ''>(refund ? 'account' : '');
  const [subject, setSubject] = useState(refund ? t('Refund request, order {ref}', { ref: refund }) : '');
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const send = useMutation({
    mutationFn: () => supportApi.create({
      subject: subject.trim(), category: category as SupportCategory, message: message.trim(),
      ...(guest ? { email: email.trim() } : {}),
    }),
    onSuccess: (ticket) => {
      void queryClient.invalidateQueries({ queryKey: ['support'] });
      navigate(`/support/${ticket.id}`);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };
  if (full) {
    return (
      <p className="card muted">
        {t('You have {n} open questions, the most at once. Close one you no longer need to ask another.', { n: num(maxOpen) })}
      </p>
    );
  }
  return (
    <form className="card report-form support-form" onSubmit={submit}>
      <h2>{refund ? t('Ask for a refund') : t('Ask a question')}</h2>
      {refund && (
        <p className="small" data-refund-request>
          {t('Say below why you are asking. An administrator reads the request and decides; sending it refunds nothing by itself.')}{' '}
          <Link to="/refunds">{t('Refund policy')}</Link>
        </p>
      )}
      <label>
        {t('Topic')}
        <select required value={category} onChange={(e) => setCategory(e.target.value as SupportCategory)}>
          <option value="" disabled>{t('Choose a topic')}</option>
          {SUPPORT_CATEGORIES.map((key) => <option key={key} value={key}>{t(SUPPORT_CATEGORY_TEXT[key])}</option>)}
        </select>
      </label>
      <label>
        {t('Subject')}
        <input required minLength={3} maxLength={150} value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label>
        {t('Your question')}
        <textarea required rows={5} minLength={5} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      {guest ? (
        <>
          <label>
            {t('Email for the answer')}
            <input type="email" required maxLength={254} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <p className="muted small">
            {t('Without an account, the answer comes by email, once, in the language of this page. Your address is deleted when the answer is sent, and administrators never see it. To keep talking, ask a new question.')}
          </p>
        </>
      ) : (
        <p className="muted small">{t('The answer appears on this page. Administrators do not see your email address.')}</p>
      )}
      <p className="muted small">{t('Do not write your password here.')}</p>
      <ErrorBox error={send.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={send.isPending}>{t('Send question')}</button>
      </div>
    </form>
  );
}

/** Why the question is closed; "answered" only when an administrator wrote something. */
function closedText(ticket: SupportTicket): string {
  if (ticket.closedBy !== 'admin') return t('You closed this question.');
  const answered = ticket.messages.some((message) => message.author === 'admin');
  if (!ticket.answerByEmail) return t('An administrator closed this question.');
  return answered
    ? t('An administrator answered by email and closed this question. Your email address has been deleted.')
    : t('An administrator closed this question without an answer. Your email address has been deleted.');
}

/** Ch.132: one question with its conversation; reply or close it. */
export function SupportTicketPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');
  const ticket = useQuery({ queryKey: ['support', 'ticket', id], queryFn: () => supportApi.get(id) });
  const saved = (next: SupportTicket) => {
    queryClient.setQueryData(['support', 'ticket', id], next);
    void queryClient.invalidateQueries({ queryKey: ['support'], exact: false, predicate: (q) => q.queryKey[1] !== 'ticket' });
  };
  const reply = useMutation({
    mutationFn: () => supportApi.addMessage(id, message.trim()),
    onSuccess: (next) => { saved(next); setMessage(''); },
  });
  const close = useMutation({ mutationFn: () => supportApi.close(id), onSuccess: saved });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    reply.mutate();
  };
  const data = ticket.data;
  return (
    <section>
      <p className="back"><Link to="/support">{t('Help and support')}</Link></p>
      <PageTitle>{data ? data.subject : t('Question')}</PageTitle>
      <ErrorBox error={ticket.error} />
      {ticket.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {data && (
        <>
          <p className="small">
            <SupportStatusPill status={data.status} />{' '}
            <span className="muted">{t(SUPPORT_CATEGORY_TEXT[data.category])}.</span>
          </p>
          <SupportThread ticket={data} personLabel={t('You')} />
          {data.status === 'closed' ? (
            <p className="muted">
              {closedText(data)}{' '}
              <Link to="/support">{t('Ask a new question')}</Link>
            </p>
          ) : (
            <>
              {data.answerByEmail && (
                <p className="muted small">{t('The answer will come by email. This trial page may be gone by then.')}</p>
              )}
              <form className="report-form support-reply" onSubmit={submit}>
                <label>
                  {t('Add a message')}
                  <textarea required rows={3} minLength={5} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />
                </label>
                <ErrorBox error={reply.error} />
                <div className="row">
                  <button type="submit" className="primary" disabled={reply.isPending}>{t('Send message')}</button>
                </div>
              </form>
              <div className="row support-close">
                <button type="button" disabled={close.isPending} onClick={() => close.mutate()}>{t('Close this question')}</button>
              </div>
              <ErrorBox error={close.error} />
            </>
          )}
        </>
      )}
    </section>
  );
}
