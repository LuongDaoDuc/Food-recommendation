import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { adminApi, AdminMlStatus, AdminUser, AuditEvent, EmailOutboxItem } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { PageTitle } from '../pageTitle';
import { Pager } from '../paging';
import { useStepUp } from '../stepUp';
import { dateTime, ErrorBox, label } from '../ui';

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
      {tiles.map(([name, value]) => <div key={name} className="tile"><b>{value}</b><span>{name}</span></div>)}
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
      <h3>Recommendation engine</h3>
      <ErrorBox error={ml.error} />
      {ml.isLoading && <p className="muted">Loading…</p>}
      {ml.data && !ml.error && (
        <p>
          {ML_STATUS_TEXT[ml.data.status]}
          {ml.data.recipes !== null && `, ${ml.data.recipes.toLocaleString('en-US')} recipes`}
          <br />
          <span className="muted small">Checked {dateTime(ml.data.checkedAt)}</span>
        </p>
      )}
    </div>
  );
}

function Users() {
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [st, setSt] = useState('');
  const [page, setPage] = useState(1);
  const users = useQuery({
    queryKey: ['admin', 'users', q, role, st, page],
    queryFn: () => adminApi.users({ q: q.trim() || undefined, role: role || undefined, status: st || undefined, page, limit: 20 }),
  });
  const pages = users.data ? Math.max(1, Math.ceil(users.data.total / users.data.limit)) : 1;
  return (
    <div className="card">
      <h3>Accounts</h3>
      <div className="row">
        <input aria-label="Search by email" placeholder="Search by email" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select aria-label="Role" value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
          <option value="">All roles</option>
          <option value="user">{label('user')}</option>
          <option value="admin">{label('admin')}</option>
        </select>
        <select aria-label="Account status" value={st} onChange={(e) => { setSt(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {STATUS_FILTERS.map((s) => <option key={s} value={s}>{label(s === 'active' ? 'active_status' : s)}</option>)}
        </select>
      </div>
      <ErrorBox error={users.error} />
      <table className="table">
        <thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Sessions</th><th>Last sign-in</th></tr></thead>
        <tbody>
          {users.data?.items.map((u) => (
            <tr key={u.id}>
              <td><Link to={`/admin/users/${u.id}`}>{u.email}</Link></td>
              <td>{label(u.role)}</td>
              <td>{status(u)}</td>
              <td>{u.activeSessions}</td>
              <td className="muted">{dateTime(u.lastLoginAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
        <span>Page {page}/{pages}, {users.data?.total ?? 0} accounts</span>
        <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</button>
      </div>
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
    parts.push(event.eventType.startsWith('admin.') ? reason : AUDIT_REASON_TEXT[reason] ?? reason);
  }
  return parts.join(': ') || '—';
}

function Person({ email, id }: { email: string | null; id: string | null }) {
  return <td title={id ?? undefined}>{email ?? id?.slice(0, 8) ?? '—'}</td>;
}

export function AuditList({ userId }: { userId?: string }) {
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const audit = useQuery({
    queryKey: ['admin', 'audit', userId, type, page],
    queryFn: () => adminApi.audit({ userId, type: type || undefined, page, limit: 50 }),
  });
  return (
    <div className="card">
      <h3>Audit log</h3>
      <input aria-label="Event type" placeholder="Filter by event type prefix, e.g. admin." value={type}
        onChange={(e) => { setType(e.target.value.toLowerCase().replace(/[^a-z_.]/g, '')); setPage(1); }} />
      <ErrorBox error={audit.error} />
      <table className="table small">
        <thead><tr><th>Time</th><th>Event</th><th>Outcome</th><th>Actor</th><th>Target</th><th>Details</th></tr></thead>
        <tbody>
          {audit.data?.items.map((e) => (
            <tr key={e.id}>
              <td>{dateTime(e.occurredAt)}</td>
              <td><code>{e.eventType}</code></td>
              <td>{e.outcome}</td>
              <Person email={e.actorEmail} id={e.actorUserId} />
              <Person email={e.targetEmail} id={e.targetUserId} />
              <td>{auditDetails(e)}</td>
            </tr>
          ))}
          {audit.data && audit.data.items.length === 0 && (
            <tr><td colSpan={6} className="muted">No events.</td></tr>
          )}
        </tbody>
      </table>
      <Pager name="Audit log pages" page={page} data={audit.data} busy={audit.isFetching} go={setPage} />
    </div>
  );
}

const OUTBOX_STATUS_TEXT: Record<string, string> = {
  pending: 'Pending', processing: 'Sending', retry_wait: 'Waiting to retry', sent: 'Sent',
  dead_letter: 'Failed', expired: 'Expired before sending', cancelled: 'Cancelled',
};
const MESSAGE_TYPE_TEXT: Record<string, string> = {
  verify_email: 'Email verification', password_reset: 'Password reset',
};

/** Readable hint for a stored delivery error code (the raw code is shown next to it). */
export function deliveryErrorText(code: string | null): string {
  if (!code) return '—';
  if (/^smtp_5\d\d$/.test(code)) return 'Permanently rejected by the mail server';
  if (/^smtp_4\d\d$/.test(code)) return 'Temporarily rejected by the mail server';
  const known: Record<string, string> = {
    eauth: 'Wrong SMTP credentials', econnection: 'Cannot connect to the mail server',
    etimedout: 'Mail server timed out', eenvelope: 'Invalid recipient address',
    lease_expired: 'Sending process was interrupted', decrypt_failed: 'Could not decrypt the email content',
    payload_invalid: 'Invalid email content', token_inactive: 'Code already used or replaced',
    send_failed: 'Sending failed',
  };
  return known[code] ?? 'Other error';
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
      setDone(`Created a new "${MESSAGE_TYPE_TEXT[item.messageType] ?? item.messageType}" email for ${item.email} (${OUTBOX_STATUS_TEXT[result.outbox.status] ?? result.outbox.status}).`);
      setTarget(null);
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.limit)) : 1;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (target) resend.mutate(target);
  };
  return (
    <div className="card" aria-labelledby="email-outbox-title">
      <h3 id="email-outbox-title">Email outbox</h3>
      <ErrorBox error={summary.error} />
      {summary.data && (
        <p className="small">
          {Object.entries(summary.data.byStatus).map(([s, n]) => `${OUTBOX_STATUS_TEXT[s] ?? s}: ${n}`).join(', ')}
          <br />
          <span className="muted">
            Failed in the last 24 hours: {summary.data.deadLetterLast24h}
            {summary.data.deadLetterErrors.length > 0 && `; common errors: ${summary.data.deadLetterErrors
              .map((e) => `${e.code ?? '—'} (${e.count})`).join(', ')}`}
            {summary.data.oldestWaitingAt && `; oldest waiting since ${dateTime(summary.data.oldestWaitingAt)}`}
          </span>
        </p>
      )}
      <div className="row">
        <select aria-label="Email status" value={st} onChange={(e) => { setSt(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {Object.entries(OUTBOX_STATUS_TEXT).map(([s, t]) => <option key={s} value={s}>{t}</option>)}
        </select>
        <select aria-label="Email type" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
          <option value="">All email types</option>
          {Object.entries(MESSAGE_TYPE_TEXT).map(([s, t]) => <option key={s} value={s}>{t}</option>)}
        </select>
      </div>
      <p className="muted small">The content and code of a failed email are erased, so "Resend" creates a new link and invalidates the old one.</p>
      {done && <p className="ok" role="status">{done}</p>}
      <ErrorBox error={list.error} />
      <table className="table small">
        <thead><tr><th>Created</th><th>Email</th><th>Type</th><th>Status</th><th>Attempts</th><th>Error</th><th></th></tr></thead>
        <tbody>
          {list.data?.items.map((m) => (
            <tr key={m.id}>
              <td>{dateTime(m.createdAt)}</td>
              <td><Link to={`/admin/users/${m.userId}`}>{m.email}</Link></td>
              <td>{MESSAGE_TYPE_TEXT[m.messageType] ?? m.messageType}</td>
              <td>{OUTBOX_STATUS_TEXT[m.status] ?? m.status}</td>
              <td>{m.attemptCount}/{m.maxAttempts}</td>
              <td>{deliveryErrorText(m.lastErrorCode)}{m.lastErrorCode && <> <code>{m.lastErrorCode}</code></>}</td>
              <td>
                {m.resendable && (
                  <button type="button" disabled={resend.isPending}
                    onClick={() => { setTarget(m); setDone(null); resend.reset(); }}>Resend</button>
                )}
              </td>
            </tr>
          ))}
          {list.data && list.data.items.length === 0 && (
            <tr><td colSpan={7} className="muted">No emails.</td></tr>
          )}
        </tbody>
      </table>
      <div className="row">
        <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
        <span>Page {page}/{pages}, {list.data?.total ?? 0} emails</span>
        <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</button>
      </div>
      {target && (
        <form onSubmit={submit} className="confirm">
          <p><b>Resend {MESSAGE_TYPE_TEXT[target.messageType]?.toLowerCase()} to {target.email}</b> — the reason will be written to the audit log.</p>
          <input disabled={resend.isPending} required minLength={3} maxLength={200} aria-label="Reason" placeholder="Reason (3–200 characters)" value={reason}
            onChange={(e) => setReason(e.target.value)} />
          <div className="row">
            <button type="submit" className="primary" disabled={resend.isPending}>Confirm resend</button>
            <button type="button" onClick={() => setTarget(null)} disabled={resend.isPending}>Cancel</button>
          </div>
        </form>
      )}
      {stepUp.prompt}
      <ErrorBox error={resend.error} />
    </div>
  );
}

export function AdminPage() {
  return (
    <section>
      <PageTitle>Admin</PageTitle>
      <Stats />
      <MlStatus />
      <Users />
      <EmailOutbox />
      <AuditList />
    </section>
  );
}

type Action = 'disable' | 'enable' | 'make-admin' | 'make-user' | 'unlock' | 'revoke';

const ACTION_TEXT: Record<Action, string> = {
  disable: 'Disable account', enable: 'Enable account', 'make-admin': 'Grant admin role',
  'make-user': 'Demote to user', unlock: 'Remove sign-in lock', revoke: 'Sign out all sessions',
};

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

  if (target.isLoading) return <p className="muted">Loading…</p>;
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
      <p className="back"><Link to="/admin">All users</Link></p>
      {/* The tab title is kept in the browser history: no email there. */}
      <PageTitle title="Account details">{u.email}</PageTitle>
      <div className="card">
        <p>{label(u.role)}, {status(u)}, {u.activeSessions} active session{u.activeSessions === 1 ? '' : 's'}</p>
        <p className="muted small">Created {dateTime(u.createdAt)}; last sign-in {dateTime(u.lastLoginAt)}
          {isLocked(u) ? `; locked until ${dateTime(u.lockedUntil)}` : ''}</p>
        <p className="muted small">Administrators cannot see users' health data (by design).</p>
        <div className="row">
          {actions.map((a) => (
            <button key={a} type="button" className={a === 'disable' ? 'danger' : ''}
              disabled={run.isPending || (self && (a === 'disable' || a === 'make-user'))}
              title={self && (a === 'disable' || a === 'make-user') ? 'You cannot disable or demote yourself' : undefined}
              onClick={() => { setAction(a); run.reset(); }}>{ACTION_TEXT[a]}</button>
          ))}
        </div>
        {action && (
          <form onSubmit={submit} className="confirm">
            <p><b>{ACTION_TEXT[action]}</b> — the reason will be written to the audit log.</p>
            <input disabled={run.isPending} required minLength={3} maxLength={200} aria-label="Reason" placeholder="Reason (3–200 characters)" value={reason}
              onChange={(e) => setReason(e.target.value)} />
            <div className="row">
              <button type="submit" className="primary" disabled={run.isPending}>Confirm</button>
              <button type="button" onClick={() => setAction(null)} disabled={run.isPending}>Cancel</button>
            </div>
          </form>
        )}
        {stepUp.prompt}
        <ErrorBox error={run.error} />
      </div>
      <AuditList userId={u.id} />
    </section>
  );
}
