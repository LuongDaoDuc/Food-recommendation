import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { adminApi, AdminMlStatus, AdminUser, AuditEvent, EmailOutboxItem } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { locale, num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager } from '../paging';
import { useStepUp } from '../stepUp';
import { dateTime, dayOfTime, ErrorBox, label } from '../ui';
import { vnd } from '../premium';
import { PersonHealth } from './AdminHealth';

const STATUS_FILTERS = ['active', 'disabled', 'locked', 'unverified'] as const;

const isLocked = (u: AdminUser): boolean => u.lockedUntil !== null && new Date(u.lockedUntil) > new Date();

/** The first that applies; the Backend's status filter and counts use the same order. */
function status(u: AdminUser): string {
  if (!u.isActive) return label('disabled');
  if (isLocked(u)) return label('locked');
  if (!u.emailVerified) return label('unverified');
  return label('active_status');
}

function Stats() {
  const stats = useQuery({ queryKey: ['admin', 'stats'], queryFn: adminApi.stats });
  if (stats.error) return <ErrorBox error={stats.error} />;
  if (!stats.data) return null;
  const s = stats.data;
  const tiles: [string, number][] = [
    ['Accounts', s.users], ['Admins', s.admins], ['Active', s.active], ['Disabled', s.disabled],
    ['Unverified', s.unverified], ['Locked now', s.lockedNow], ['Active sessions', s.activeSessions],
    ['Meal plans', s.mealPlans], ['Ratings', s.ratings], ['Audit events (24h)', s.auditEventsLast24h],
    ['Failed emails', s.emailDeadLetter],
  ];
  return (
    <div className="tiles">
      {tiles.map(([name, value]) => <div key={name} className="tile"><b>{value}</b><span>{t(name)}</span></div>)}
    </div>
  );
}

const ML_STATUS_TEXT: Record<AdminMlStatus['status'], string> = {
  ready: 'Ready',
  loading: 'Starting up (about 1–2 minutes)',
  failed: 'Failed to load its data. Check the log of the recommendation service, then restart it',
  unreachable: 'Not responding. Check that the recommendation service is running',
};

/** View only. Checked every minute, or every 10 seconds until it is ready. */
export function MlStatus() {
  const ml = useQuery({
    queryKey: ['admin', 'ml-status'],
    queryFn: adminApi.mlStatus,
    refetchInterval: (query) => (query.state.data?.status === 'ready' ? 60_000 : 10_000),
  });
  return (
    <div className="card">
      <h2>{t('Recommendation engine')}</h2>
      <ErrorBox error={ml.error} />
      {ml.isLoading && <p className="muted">{t('Loading…')}</p>}
      {ml.data && !ml.error && (
        <p>
          {t(ML_STATUS_TEXT[ml.data.status])}
          {ml.data.recipes !== null && `, ${t('{n} recipes', { n: ml.data.recipes.toLocaleString(locale()) })}`}
          <br />
          <span className="muted small">{t('Checked {time}', { time: dateTime(ml.data.checkedAt) })}</span>
        </p>
      )}
    </div>
  );
}

export function Users() {
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [st, setSt] = useState('');
  const [shares, setShares] = useState(false);
  const [tier, setTier] = useState<'' | 'free' | 'premium'>('');
  const [page, setPage] = useState(1);
  const users = useQuery({
    queryKey: ['admin', 'users', q, role, st, shares, tier, page],
    queryFn: () => adminApi.users({
      q: q.trim() || undefined, role: role || undefined, status: st || undefined,
      sharesHealth: shares ? 'true' : undefined, tier: tier || undefined, page, limit: 20,
    }),
  });
  return (
    <div className="card">
      <h2>{t('Accounts')}</h2>
      <div className="row filters">
        <input aria-label={t('Search by email')} placeholder={t('Search by email')} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select aria-label={t('Role')} value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
          <option value="">{t('All roles')}</option>
          <option value="user">{label('user')}</option>
          <option value="admin">{label('admin')}</option>
        </select>
        <select aria-label={t('Account status')} value={st} onChange={(e) => { setSt(e.target.value); setPage(1); }}>
          <option value="">{t('All statuses')}</option>
          {STATUS_FILTERS.map((s) => <option key={s} value={s}>{label(s === 'active' ? 'active_status' : s)}</option>)}
        </select>
        <select aria-label={t('Service plan')} value={tier}
          onChange={(e) => { setTier(e.target.value as '' | 'free' | 'premium'); setPage(1); }}>
          <option value="">{t('Free and Premium')}</option>
          <option value="free">{t('Free')}</option>
          <option value="premium">{t('Premium')}</option>
        </select>
        <label className="small">
          <input type="checkbox" checked={shares} onChange={(e) => { setShares(e.target.checked); setPage(1); }} />{' '}
          {t('Shares health data')}
        </label>
      </div>
      <ErrorBox error={users.error} />
      {/* Ch.148 (round 3): one block per row on a phone. */}
      <table className="table stack">
        <thead><tr><th>{t('Email')}</th><th>{t('Role')}</th><th>{t('Service plan')}</th><th>{t('Status')}</th><th>{t('Sessions')}</th><th>{t('Last sign-in')}</th></tr></thead>
        <tbody>
          {users.data?.items.map((u) => (
            <tr key={u.id}>
              <td><Link to={`/admin/users/${u.id}`}>{u.email}</Link></td>
              <td data-label={t('Role')}>{label(u.role)}</td>
              <td data-label={t('Service plan')} data-tier={u.tier}>{u.tier === 'premium' ? <span className="pill ok">{t('Premium')}</span> : t('Free')}</td>
              <td data-label={t('Status')}>{status(u)}</td>
              <td data-label={t('Sessions')}>{u.activeSessions}</td>
              <td className="muted nowrap" data-label={t('Last sign-in')}>{dateTime(u.lastLoginAt)}</td>
            </tr>
          ))}
          {users.data && users.data.items.length === 0 && (
            <tr><td colSpan={6} className="muted">{t('No account matches these filters.')}</td></tr>
          )}
        </tbody>
      </table>
      {users.data && <p className="muted small">{t(users.data.total === 1 ? '{n} account' : '{n} accounts', { n: num(users.data.total) })}</p>}
      <Pager name={t('Account pages')} page={page} data={users.data} busy={users.isFetching} go={setPage} />
    </div>
  );
}

const AUDIT_REASON_TEXT: Record<string, string> = {
  password: 'Wrong password', current_password: 'Wrong password', locked: 'Account locked',
};

/** The reason an admin gave (as written), or why the attempt was refused; "from → to" for a role change. */
export function auditDetails(event: Pick<AuditEvent, 'eventType' | 'metadata'>): string {
  if (!event.metadata || typeof event.metadata !== 'object') return '—';
  const { reason, from, to } = event.metadata as Record<string, unknown>;
  const parts: string[] = [];
  if (event.eventType === 'admin.role_changed' && typeof from === 'string' && typeof to === 'string') {
    parts.push(`${label(from)} → ${label(to)}`);
  }
  if (typeof reason === 'string') {
    parts.push(event.eventType.startsWith('admin.') ? reason : AUDIT_REASON_TEXT[reason] ? t(AUDIT_REASON_TEXT[reason]) : reason);
  }
  return parts.join(': ') || '—';
}

/** Ch.148: what happened, in words; the stored code stays in the tooltip and in the filter. */
const EVENT_TEXT: Record<string, string> = {
  'auth.login': 'Sign-in', 'auth.logout': 'Sign-out', 'auth.step_up': 'Password asked again',
  'auth.account_locked': 'Account locked after failed sign-ins', 'auth.password_change': 'Password changed',
  'auth.password_reset': 'Password reset', 'auth.password_reset_requested': 'Password reset requested',
  'auth.refresh_reuse_detected': 'Old session key reused (sessions ended)', 'auth.session_revoked': 'Session ended',
  'auth.sessions_revoked_others': 'Other sessions ended', 'auth.account_delete': 'Account deletion requested',
  'auth.account_deleted': 'Account deleted', 'account.provisioned_by_operator': 'Account created by script',
  'plan.share_created': 'Meal plan link made', 'plan.share_revoked': 'Meal plan link stopped',
  'privacy.data_exported': 'Data downloaded', 'privacy.health_sharing_granted': 'Health sharing allowed',
  'privacy.health_sharing_withdrawn': 'Health sharing withdrawn', 'payment.created': 'Payment started',
  'payment.paid': 'Payment received', 'payment.failed': 'Payment failed', 'subscription.cancelled': 'Premium cancelled',
  'sponsored.opt_in': 'Sponsored offers turned on', 'sponsored.opt_out': 'Sponsored offers turned off',
  'admin.user_disabled': 'Admin: account disabled', 'admin.user_enabled': 'Admin: account enabled',
  'admin.user_unlocked': 'Admin: sign-in lock removed', 'admin.role_changed': 'Admin: role changed',
  'admin.sessions_revoked': 'Admin: sessions ended', 'admin.email_resent': 'Admin: email resent',
  'admin.health_viewed': 'Admin: health data viewed', 'admin.recipe_hidden': 'Admin: recipe hidden',
  'admin.recipe_unhidden': 'Admin: recipe shown again', 'admin.recipe_report_resolved': 'Admin: recipe report closed',
  'admin.support_replied': 'Admin: support answer', 'admin.support_closed': 'Admin: support question closed',
  'admin.announcement_published': 'Admin: notice published', 'admin.announcement_withdrawn': 'Admin: notice withdrawn',
  'admin.service_plan_updated': 'Admin: service plan changed', 'admin.discount_code_created': 'Admin: discount code created',
  'admin.discount_code_disabled': 'Admin: discount code turned off', 'admin.payment_refunded': 'Admin: payment refunded',
  'admin.payment_refund_failed': 'Admin: refund failed', 'admin.payment_refund_unknown': 'Admin: refund without a reliable answer',
  'admin.payment_refund_settled': 'Admin: refund settled by hand', 'admin.sponsor_created': 'Admin: sponsor added',
  'admin.sponsor_updated': 'Admin: sponsor changed', 'admin.sponsor_logo_set': 'Admin: sponsor logo set',
  'admin.sponsor_campaign_created': 'Admin: campaign added', 'admin.sponsor_campaign_updated': 'Admin: campaign changed',
  'admin.sponsor_campaign_disabled': 'Admin: campaign turned off', 'admin.sponsor_campaign_image_set': 'Admin: campaign picture set',
  'admin.sponsored_product_created': 'Admin: product added', 'admin.sponsored_product_updated': 'Admin: product changed',
  'admin.sponsored_product_image_set': 'Admin: product picture set',
};
const OUTCOME_TEXT: Record<string, string> = {
  success: 'Done', failure: 'Failed', blocked: 'Refused', resolved: 'Resolved',
};
export const eventText = (code: string): string => (EVENT_TEXT[code] ? t(EVENT_TEXT[code]) : code);
const outcomeText = (code: string): string => (OUTCOME_TEXT[code] ? t(OUTCOME_TEXT[code]) : code);

function Person({ email, id, label: name }: { email: string | null; id: string | null; label: string }) {
  return <td title={id ?? undefined} data-label={name}>{email ?? id?.slice(0, 8) ?? '—'}</td>;
}

export function AuditList({ userId, limit = 50, folded = false }: { userId?: string; limit?: number; folded?: boolean }) {
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const audit = useQuery({
    queryKey: ['admin', 'audit', userId, type, page, limit],
    queryFn: () => adminApi.audit({ userId, type: type || undefined, page, limit }),
  });
  const content = (
    <>
      <input className="wide-filter" aria-label={t('Event type')} placeholder={t('Filter by event type prefix, e.g. admin.')} value={type}
        onChange={(e) => { setType(e.target.value.toLowerCase().replace(/[^a-z_.]/g, '')); setPage(1); }} />
      <ErrorBox error={audit.error} />
      <table className="table small audit-table stack">
        <thead><tr><th>{t('Time')}</th><th>{t('Event')}</th><th>{t('Outcome')}</th><th>{t('Actor')}</th><th>{t('Target')}</th><th>{t('Details')}</th></tr></thead>
        <tbody>
          {audit.data?.items.map((e) => (
            <tr key={e.id}>
              <td className="nowrap">{dateTime(e.occurredAt)}</td>
              <td title={e.eventType}>{eventText(e.eventType)}</td>
              <td data-outcome={e.outcome} data-label={t('Outcome')}>{outcomeText(e.outcome)}</td>
              <Person email={e.actorEmail} id={e.actorUserId} label={t('Actor')} />
              <Person email={e.targetEmail} id={e.targetUserId} label={t('Target')} />
              <td data-label={t('Details')}>{auditDetails(e)}</td>
            </tr>
          ))}
          {audit.data && audit.data.items.length === 0 && (
            <tr><td colSpan={6} className="muted">{t('No events.')}</td></tr>
          )}
        </tbody>
      </table>
      <Pager name={t('Audit log pages')} page={page} data={audit.data} busy={audit.isFetching} go={setPage} />
    </>
  );
  // Ch.148 (round 3): folded on /admin, where it is looked up now and then; open on an account's page.
  if (folded) {
    return (
      <details className="card audit-fold" data-audit-fold>
        <summary><h2>{t('Audit log')}</h2></summary>
        {content}
      </details>
    );
  }
  return <div className="card"><h2>{t('Audit log')}</h2>{content}</div>;
}

const OUTBOX_STATUS_TEXT: Record<string, string> = {
  pending: 'Pending', processing: 'Sending', retry_wait: 'Waiting to retry', sent: 'Sent',
  dead_letter: 'Failed', expired: 'Expired before sending', cancelled: 'Cancelled',
};
const MESSAGE_TYPE_TEXT: Record<string, string> = {
  verify_email: 'Email verification', password_reset: 'Password reset', support_reply: 'Answer to a guest', plan_reminder: 'Meal plan reminder',
};
const statusText = (s: string) => (OUTBOX_STATUS_TEXT[s] ? t(OUTBOX_STATUS_TEXT[s]) : s);
const typeText = (s: string) => (MESSAGE_TYPE_TEXT[s] ? t(MESSAGE_TYPE_TEXT[s]) : s);

/** Readable hint for a stored delivery error code (the raw code is shown next to it). */
export function deliveryErrorText(code: string | null): string {
  if (!code) return '—';
  if (/^smtp_5\d\d$/.test(code)) return t('Permanently rejected by the mail server');
  if (/^smtp_4\d\d$/.test(code)) return t('Temporarily rejected by the mail server');
  const known: Record<string, string> = {
    eauth: 'Wrong SMTP credentials', econnection: 'Cannot connect to the mail server',
    etimedout: 'Mail server timed out', eenvelope: 'Invalid recipient address',
    lease_expired: 'Sending process was interrupted', decrypt_failed: 'Could not decrypt the email content',
    payload_invalid: 'Invalid email content', token_inactive: 'Code already used or replaced',
    send_failed: 'Sending failed',
  };
  return t(known[code] ?? 'Other error');
}

export function EmailOutbox() {
  const queryClient = useQueryClient();
  const [st, setSt] = useState('dead_letter');
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<EmailOutboxItem | null>(null);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const summary = useQuery({ queryKey: ['admin', 'email-summary'], queryFn: adminApi.emailSummary });
  const list = useQuery({
    queryKey: ['admin', 'email-outbox', st, type, page],
    queryFn: () => adminApi.emailOutbox({ status: st || undefined, type: type || undefined, page, limit: 20 }),
  });
  const stepUp = useStepUp();
  const resend = useMutation({
    mutationFn: (item: EmailOutboxItem) => stepUp.run(() => adminApi.resendEmail(item.id, reason.trim())),
    onSuccess: (result, item) => {
      setDone(t('Created a new "{type}" email for {email} ({status}).', {
        type: typeText(item.messageType), email: item.email ?? '', status: statusText(result.outbox.status),
      }));
      setTarget(null);
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (target) resend.mutate(target);
  };
  return (
    <div className="card" aria-labelledby="email-outbox-title">
      <h2 id="email-outbox-title">{t('Email outbox')}</h2>
      <ErrorBox error={summary.error} />
      {summary.data && (
        <p className="small">
          {Object.entries(summary.data.byStatus).map(([s, n]) => `${statusText(s)}: ${n}`).join(', ')}
          <br />
          <span className="muted">
            {t('Failed in the last 24 hours: {n}', { n: summary.data.deadLetterLast24h })}
            {summary.data.deadLetterErrors.length > 0 && `; ${t('common errors: {errors}', {
              errors: summary.data.deadLetterErrors.map((e) => `${e.code ?? '—'} (${e.count})`).join(', '),
            })}`}
            {summary.data.oldestWaitingAt && `; ${t('oldest waiting since {time}', { time: dateTime(summary.data.oldestWaitingAt) })}`}
          </span>
        </p>
      )}
      <div className="row">
        <select aria-label={t('Email status')} value={st} onChange={(e) => { setSt(e.target.value); setPage(1); }}>
          <option value="">{t('All statuses')}</option>
          {Object.keys(OUTBOX_STATUS_TEXT).map((s) => <option key={s} value={s}>{statusText(s)}</option>)}
        </select>
        <select aria-label={t('Email type')} value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
          <option value="">{t('All email types')}</option>
          {Object.keys(MESSAGE_TYPE_TEXT).map((s) => <option key={s} value={s}>{typeText(s)}</option>)}
        </select>
      </div>
      {done && <p className="ok" role="status">{done}</p>}
      <ErrorBox error={list.error} />
      <table className="table small stack">
        <thead><tr><th>{t('Created')}</th><th>{t('Email')}</th><th>{t('Type')}</th><th>{t('Status')}</th><th>{t('Attempts')}</th><th>{t('Error')}</th><th></th></tr></thead>
        <tbody>
          {list.data?.items.map((m) => (
            <tr key={m.id}>
              <td className="nowrap">{dateTime(m.createdAt)}</td>
              <td>
                {m.userId ? <Link to={`/admin/users/${m.userId}`}>{m.email}</Link>
                  : <span className="muted">{t('Guest (address deleted)')}</span>}
              </td>
              <td data-label={t('Type')}>{typeText(m.messageType)}</td>
              <td data-label={t('Status')}>{statusText(m.status)}</td>
              <td data-label={t('Attempts')}>{m.attemptCount}/{m.maxAttempts}</td>
              <td data-label={t('Error')}>{deliveryErrorText(m.lastErrorCode)}{m.lastErrorCode && <> <code>{m.lastErrorCode}</code></>}</td>
              <td className="stack-action">
                {m.resendable && (
                  <button type="button" disabled={resend.isPending}
                    title={t('Send a new email with a new link; the old link stops working')}
                    onClick={() => { setTarget(m); setDone(null); resend.reset(); }}>{t('Resend')}</button>
                )}
              </td>
            </tr>
          ))}
          {list.data && list.data.items.length === 0 && (
            <tr><td colSpan={7} className="muted">{t('No emails.')}</td></tr>
          )}
        </tbody>
      </table>
      <Pager name={t('Email pages')} page={page} data={list.data} busy={list.isFetching} go={setPage} />
      {target && (
        <form onSubmit={submit} className="confirm">
          <p>
            <b>{t('Resend {type} to {email}', { type: typeText(target.messageType).toLowerCase(), email: target.email ?? '' })}</b>
            {' — '}{t('the reason will be written to the audit log.')}
          </p>
          <p className="muted small">{t('The content and code of a failed email are erased, so "Resend" creates a new link and invalidates the old one.')}</p>
          <input disabled={resend.isPending} required minLength={3} maxLength={200} aria-label={t('Reason')}
            placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="row">
            <button type="submit" className="primary" disabled={resend.isPending}>{t('Confirm resend')}</button>
            <button type="button" onClick={() => setTarget(null)} disabled={resend.isPending}>{t('Cancel')}</button>
          </div>
        </form>
      )}
      {stepUp.prompt}
      <ErrorBox error={resend.error} />
    </div>
  );
}

/** Ch.131 (A3): the card on /admin; the work happens on /admin/reports. */
function RecipeReportsCard() {
  const open = useQuery({ queryKey: ['admin', 'recipe-reports', 'open', 1], queryFn: () => adminApi.recipeReports({ status: 'open' }) });
  return (
    <div className="card">
      <h2>{t('Recipe reports')}</h2>
      <ErrorBox error={open.error} />
      {open.data && (
        <p>
          {open.data.open === 0
            ? t('No report is waiting.')
            : open.data.open === 1
              ? t('{n} report is waiting.', { n: num(open.data.open) })
              : t('{n} reports are waiting.', { n: num(open.data.open) })}
        </p>
      )}
      <p className="links"><Link to="/admin/reports">{t('Open recipe reports')}</Link></p>
    </div>
  );
}

/** Ch.132 (A4): the card on /admin; the work happens on /admin/support. */
function SupportCard() {
  const open = useQuery({ queryKey: ['admin', 'support', 'open', 1], queryFn: () => adminApi.support({ status: 'open' }) });
  return (
    <div className="card">
      <h2>{t('Support questions')}</h2>
      <ErrorBox error={open.error} />
      {open.data && (
        <p>
          {open.data.open === 0
            ? t('No question is waiting.')
            : open.data.open === 1
              ? t('{n} question is waiting.', { n: num(open.data.open) })
              : t('{n} questions are waiting.', { n: num(open.data.open) })}
        </p>
      )}
      <p className="links"><Link to="/admin/support">{t('Open support questions')}</Link></p>
    </div>
  );
}

export function AdminPage() {
  return (
    <section>
      <PageTitle>{t('Admin')}</PageTitle>
      <Stats />
      {/* Ch.145: the other Admin pages are in the top menu (Operations, Insights, Money); this page keeps the
          work waiting now and the system itself. */}
      <div className="card-row">
        <RecipeReportsCard />
        <SupportCard />
        <MlStatus />
      </div>
      <Users />
      <EmailOutbox />
      <AuditList limit={20} folded />
    </section>
  );
}

type Action = 'disable' | 'enable' | 'make-admin' | 'make-user' | 'unlock' | 'revoke';

const ACTION_TEXT: Record<Action, string> = {
  disable: 'Disable account', enable: 'Enable account', 'make-admin': 'Grant admin role',
  'make-user': 'Demote to user', unlock: 'Remove sign-in lock', revoke: 'Sign out all sessions',
};

/**
 * Ch.171: disabling an account or making it an administrator leaves its Premium unused (it keeps running out, and
 * administrators have no user features), so the confirmation says so and points to the refund, which the
 * administrator decides on Plans and prices.
 */
function PremiumLeft({ premium, action }: { premium: { until: string; refundableVnd: number }; action: 'disable' | 'make-admin' }) {
  const date = dayOfTime(premium.until);
  const what = action === 'disable'
    ? t('This account has Premium until {date}. Disabling it does not stop or refund that time.', { date })
    : t('This account has Premium until {date}. An administrator account cannot use it, and the time is not stopped or refunded.', { date });
  const refund = premium.refundableVnd === 0
    ? t('Nothing was paid for the time left, so there is nothing to refund.')
    : t('The unused part of what was paid is {amount}; refund it first on Plans and prices if you decide to.', { amount: vnd(premium.refundableVnd) });
  return (
    <p className="warn" data-premium-left>
      {what} {refund} <Link to="/admin/plans">{t('Plans and prices')}</Link>
    </p>
  );
}

export function AdminUserPage() {
  const id = useParams().id ?? '';
  // A new account starts with no action, reason or password prompt from the previous one.
  return <AdminUserDetail key={id} id={id} />;
}

function AdminUserDetail({ id }: { id: string }) {
  const { user: me } = useAuth();
  const queryClient = useQueryClient();
  const target = useQuery({ queryKey: ['admin', 'user', id], queryFn: () => adminApi.user(id) });
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');

  const stepUp = useStepUp();
  const run = useMutation({
    // The confirmed action is passed in, and the buttons and the reason stay
    // locked until it ends (including the password prompt), so what runs is
    // always what is shown.
    mutationFn: async (action: Action) => {
      const r = reason.trim();
      await stepUp.run(async () => {
        if (action === 'disable') await adminApi.setStatus(id, false, r);
        if (action === 'enable') await adminApi.setStatus(id, true, r);
        if (action === 'make-admin') await adminApi.setRole(id, 'admin', r);
        if (action === 'make-user') await adminApi.setRole(id, 'user', r);
        if (action === 'unlock') await adminApi.unlock(id, r);
        if (action === 'revoke') await adminApi.revokeSessions(id, r);
      });
    },
    onSuccess: () => {
      setAction(null);
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });

  if (target.isLoading) return <p className="muted">{t('Loading…')}</p>;
  if (target.error || !target.data) return <ErrorBox error={target.error ?? new Error('Account not found.')} />;
  const u = target.data;
  const self = me?.email.toLowerCase() === u.email.toLowerCase();
  const actions: Action[] = [
    u.isActive ? 'disable' : 'enable',
    u.role === 'admin' ? 'make-user' : 'make-admin',
    ...(isLocked(u) ? (['unlock'] as Action[]) : []),
    'revoke',
  ];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (action) run.mutate(action);
  };
  return (
    <section>
      <p className="back"><Link to="/admin">{t('All users')}</Link></p>
      {/* The tab title is kept in the browser history: no email there. */}
      <PageTitle title={t('Account details')}>{u.email}</PageTitle>
      <div className="card">
        <p>
          {label(u.role)}, {status(u)},{' '}
          {t(u.activeSessions === 1 ? '{n} active session' : '{n} active sessions', { n: u.activeSessions })}
        </p>
        <p className="muted small">
          {t('Created {created}. Last sign-in {last}', { created: dateTime(u.createdAt), last: dateTime(u.lastLoginAt) })}
          {isLocked(u) ? `; ${t('locked until {time}', { time: dateTime(u.lockedUntil) })}` : ''}
        </p>
        <div className="row">
          {actions.map((a) => (
            <button key={a} type="button" className={a === 'disable' ? 'danger' : ''}
              disabled={run.isPending || (self && (a === 'disable' || a === 'make-user'))}
              title={self && (a === 'disable' || a === 'make-user') ? t('You cannot disable or demote yourself') : undefined}
              onClick={() => { setAction(a); run.reset(); }}>{t(ACTION_TEXT[a])}</button>
          ))}
        </div>
        {action && (
          <form onSubmit={submit} className="confirm">
            <p><b>{t(ACTION_TEXT[action])}</b>{' — '}{t('the reason will be written to the audit log.')}</p>
            {(action === 'disable' || action === 'make-admin') && u.premium && (
              <PremiumLeft premium={u.premium} action={action} />
            )}
            <input disabled={run.isPending} required minLength={3} maxLength={200} aria-label={t('Reason')}
              placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className="row">
              <button type="submit" className="primary" disabled={run.isPending}>{t('Confirm')}</button>
              <button type="button" onClick={() => setAction(null)} disabled={run.isPending}>{t('Cancel')}</button>
            </div>
          </form>
        )}
        {stepUp.prompt}
        <ErrorBox error={run.error} />
      </div>
      <PersonHealth userId={u.id} shares={u.sharesHealth} />
      <AuditList userId={u.id} />
    </section>
  );
}
