import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { adminApi, AdminRecipeReport, HiddenRecipe, ReportStatus } from '../api/endpoints';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { useStepUp } from '../stepUp';
import { dateTime, ErrorBox } from '../ui';
import { REPORT_CATEGORY_TEXT, REPORT_STATUS_TEXT } from './RecipeReport';
import { AdminSubNav } from './AdminMoneyNav';

const STATUS_TABS: ReportStatus[] = ['open', 'resolved', 'dismissed'];
const TAB_TEXT: Record<ReportStatus, string> = { open: 'Waiting', resolved: 'Resolved', dismissed: 'No error found' };

/** Ch.131 (A3): reports of accounts and guests, and the recipes hidden after them. */
export function AdminReportsPage() {
  const [status, setStatus] = useState<ReportStatus>('open');
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['admin', 'recipe-reports', status, page],
    queryFn: () => adminApi.recipeReports({ status, page }),
    placeholderData: keepPreviousData,
  });
  const choose = (next: ReportStatus) => {
    setStatus(next);
    go(1, { replace: true });
  };
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Recipe reports')}</PageTitle>
      <AdminSubNav group="operations" />
      <p className="muted">
        {t('Hiding a recipe takes it out of search, recommendations, new meal plans and swaps. Saved meal plans keep it with a note. The recipe data is never edited. You do not see who reported, only whether it was an account or a trial.')}
      </p>
      <div className="plan-toolbar" role="group" aria-label={t('Show reports')}>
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
        <p className="muted">{status === 'open' ? t('No report is waiting.') : t('No report here yet.')}</p>
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((report) => <ReportRow key={report.id} report={report} />)}
        </ul>
      )}
      <Pager name={t('Report pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
      <HiddenRecipes />
    </section>
  );
}

function ReportRow({ report }: { report: AdminRecipeReport }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="card" data-admin-report={report.id}>
      <p>
        <Link to={`/recipes/${report.recipeId}`} lang="en">{report.recipeName}</Link>
        {report.hiddenNow && <> <span className="pill warn">{t('Hidden')}</span></>}
      </p>
      <p className="small">
        <b>{t(REPORT_CATEGORY_TEXT[report.category])}</b>
        {report.message && <>: <q>{report.message}</q></>}
      </p>
      <p className="muted small">
        {report.reporter === 'account'
          ? t('From an account, {time}.', { time: dateTime(report.createdAt) })
          : t('From a trial, {time}.', { time: dateTime(report.createdAt) })}
        {report.status === 'open' && report.openForRecipe > 1 && (
          <> {t('{n} reports of this recipe are waiting.', { n: num(report.openForRecipe) })}</>
        )}
      </p>
      {report.status !== 'open' && (
        <p className="small">
          <span className={report.status === 'resolved' ? 'pill ok' : 'pill closed'}>{t(REPORT_STATUS_TEXT[report.status])}</span>{' '}
          <span className="muted">{dateTime(report.resolvedAt)}</span>
          {report.reply && <><br /><span className="muted">{t('Reply:')}</span> {report.reply}</>}
        </p>
      )}
      {report.status === 'open' && (
        open ? <ResolveForm report={report} onClose={() => setOpen(false)} /> : (
          <div className="row"><button type="button" onClick={() => setOpen(true)}>{t('Review')}</button></div>
        )
      )}
    </li>
  );
}

function ResolveForm({ report, onClose }: { report: AdminRecipeReport; onClose: () => void }) {
  const queryClient = useQueryClient();
  const stepUp = useStepUp();
  const [outcome, setOutcome] = useState<'resolved' | 'dismissed'>('resolved');
  // Not ticked: hiding a recipe for everyone is a choice, not the default of a review.
  const [hide, setHide] = useState(false);
  const [reply, setReply] = useState('');
  const [reason, setReason] = useState('');
  const canHide = outcome === 'resolved' && !report.hiddenNow;
  const several = report.openForRecipe > 1;
  const save = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.resolveReport(report.id, {
      status: outcome, hideRecipe: canHide && hide, reply: reply.trim() || undefined, reason: reason.trim(),
    })),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin'] }); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  const name = `outcome-${report.id}`;
  return (
    <>
    <form className="report-resolve" onSubmit={submit}>
      <fieldset className="plan-scope">
        <legend>{t('Outcome')}</legend>
        <label className="inline">
          <input type="radio" name={name} checked={outcome === 'resolved'} onChange={() => setOutcome('resolved')} />
          {t('The problem is real')}
        </label>
        <label className="inline">
          <input type="radio" name={name} checked={outcome === 'dismissed'} onChange={() => setOutcome('dismissed')} />
          {t('No error found')}
        </label>
      </fieldset>
      {canHide && (
        <label className="inline">
          <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
          {several
            ? t('Hide the recipe and resolve all {n} reports of it', { n: num(report.openForRecipe) })
            : t('Hide the recipe')}
        </label>
      )}
      <label>
        {t('Reply to the person who reported it (optional)')}
        <textarea rows={2} maxLength={500} value={reply} onChange={(e) => setReply(e.target.value)} />
      </label>
      <label>
        {t('Reason for the audit log')}
        <input required minLength={3} maxLength={200} placeholder={t('Reason (3–200 characters)')}
          value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <ErrorBox error={save.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={save.isPending}>{t('Save outcome')}</button>
        <button type="button" disabled={save.isPending} onClick={onClose}>{t('Cancel')}</button>
      </div>
    </form>
    {/* Outside the form: the password form inside it would submit this one too. */}
    {stepUp.prompt}
    </>
  );
}

function HiddenRecipes() {
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ['admin', 'hidden-recipes', page], queryFn: () => adminApi.hiddenRecipes(page), placeholderData: keepPreviousData,
  });
  const data = list.data;
  return (
    <div className="card">
      <h2>{t('Hidden recipes')}</h2>
      {data && (
        <p className="muted small">{t('{n} of at most {max} recipes are hidden.', { n: num(data.total), max: num(data.max) })}</p>
      )}
      <ErrorBox error={list.error} />
      {data?.total === 0 && <p className="muted">{t('No recipe is hidden.')}</p>}
      {data && data.items.length > 0 && (
        <table className="table">
          <thead><tr><th>{t('Recipe')}</th><th>{t('Reason')}</th><th>{t('Hidden')}</th><th><span className="visually-hidden">{t('Action')}</span></th></tr></thead>
          <tbody>{data.items.map((item) => <HiddenRow key={item.recipeId} item={item} />)}</tbody>
        </table>
      )}
      <Pager name={t('Hidden recipe pages')} page={page} data={data} busy={list.isFetching} go={(next) => setPage(next)} />
    </div>
  );
}

function HiddenRow({ item }: { item: HiddenRecipe }) {
  const queryClient = useQueryClient();
  const stepUp = useStepUp();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const show = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.unhideRecipe(item.recipeId, reason.trim())),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin'] }); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    show.mutate();
  };
  return (
    <tr>
      <td><Link to={`/recipes/${item.recipeId}`} lang="en">{item.recipeName}</Link></td>
      <td>{item.reason}</td>
      <td className="muted">{dateTime(item.hiddenAt)}</td>
      <td>
        {asking ? (
          <>
            <form className="row" onSubmit={submit}>
              <input required minLength={3} maxLength={200} aria-label={t('Reason for showing it again')}
                placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
              <button type="submit" disabled={show.isPending}>{t('Show again')}</button>
              <button type="button" className="link" onClick={() => setAsking(false)}>{t('Cancel')}</button>
            </form>
            {stepUp.prompt}
            <ErrorBox error={show.error} />
          </>
        ) : (
          <button type="button" onClick={() => setAsking(true)}>{t('Show again')}</button>
        )}
      </td>
    </tr>
  );
}
