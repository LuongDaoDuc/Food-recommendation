import { FormEvent, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { RecipeReport, recipeReportApi, REPORT_CATEGORIES, ReportCategory } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { t } from '../i18n';
import { dateText, ErrorBox } from '../ui';

/** Ch.131: what each category means to the person reporting. */
export const REPORT_CATEGORY_TEXT: Record<ReportCategory, string> = {
  ingredients: 'Ingredients are wrong or missing',
  nutrition: 'Nutrition numbers look wrong',
  photo: 'The photo shows another dish',
  translation: 'The Vietnamese translation is wrong',
  other: 'Something else',
};

export const REPORT_STATUS_TEXT: Record<RecipeReport['status'], string> = {
  open: 'Waiting for an administrator',
  resolved: 'Resolved',
  dismissed: 'Closed: no error was found',
};

/** The local calendar day of an ISO time, for dateText. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Status, with what was done about the recipe and the administrator's reply. */
export function ReportOutcome({ report }: { report: RecipeReport }) {
  return (
    <>
      <span className={report.status === 'open' ? 'pill waiting' : report.status === 'resolved' ? 'pill ok' : 'pill closed'}>{t(REPORT_STATUS_TEXT[report.status])}</span>
      {report.recipeHidden && <span className="muted small"> {t('The recipe was hidden from search, recommendations and new meal plans after this report.')}</span>}
      {/* A span: this sits inside a paragraph on the recipe page. */}
      {report.reply && <span className="report-reply small"><span className="muted">{t('Reply:')}</span> {report.reply}</span>}
    </>
  );
}

/** Ch.131 (U2, G2): on the recipe page, for accounts and guests. */
export function RecipeReportBox({ recipeId }: { recipeId: number }) {
  const { role } = useAuth();
  const formId = useId();
  const queryClient = useQueryClient();
  const hasSession = role !== 'anonymous';
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ReportCategory | ''>('');
  const [message, setMessage] = useState('');
  const current = useQuery({
    queryKey: ['recipe-report', recipeId], queryFn: () => recipeReportApi.openFor(recipeId), enabled: hasSession,
  });
  const send = useMutation({
    mutationFn: () => recipeReportApi.create(recipeId, {
      category: category as ReportCategory, ...(message.trim() ? { message: message.trim() } : {}),
    }),
    onSuccess: (report) => {
      queryClient.setQueryData(['recipe-report', recipeId], { report });
      void queryClient.invalidateQueries({ queryKey: ['my-recipe-reports'] });
      setOpen(false);
      setCategory('');
      setMessage('');
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send.mutate();
  };

  if (!hasSession) {
    return (
      <p className="muted small recipe-report">
        {t('Something wrong with this recipe?')}{' '}
        <Link to="/login" state={{ from: `/recipes/${recipeId}` }}>{t('Sign in')}</Link>{' '}
        {t('or start a trial on the home page to report it.')}
      </p>
    );
  }
  const report = current.data?.report ?? null;
  return (
    <div className="recipe-report">
      {report ? (
        <p className="muted small">
          {t('You reported this recipe on {date}.', { date: dateText(localDay(report.createdAt)) })}{' '}
          <ReportOutcome report={report} />{' '}
          <Link to="/reports">{t('Your reports')}</Link>
        </p>
      ) : (
        <p className="muted small">
          {t('Something wrong with this recipe?')}{' '}
          <button type="button" className="link" aria-expanded={open} aria-controls={formId} onClick={() => setOpen(!open)}>
            {t('Report a problem')}
          </button>
        </p>
      )}
      {open && !report && (
        <form id={formId} className="card report-form" onSubmit={submit}>
          <h2>{t('Report a problem')}</h2>
          <p className="muted small">
            {t('An administrator reads it and may hide the recipe. The recipe data itself is not edited: it stays as published by Food.com.')}
          </p>
          <fieldset>
            <legend>{t('What is wrong?')}</legend>
            {REPORT_CATEGORIES.map((key) => (
              <label key={key} className="inline">
                <input type="radio" name={`${formId}-category`} value={key} required checked={category === key}
                  onChange={() => setCategory(key)} />
                {t(REPORT_CATEGORY_TEXT[key])}
              </label>
            ))}
          </fieldset>
          <label>
            {category === 'other' ? t('Details (required)') : t('Details (optional)')}
            <textarea rows={3} maxLength={1000} minLength={category === 'other' ? 5 : undefined}
              required={category === 'other'} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          <p className="muted small">{t('Do not write personal or health details here.')}</p>
          <ErrorBox error={send.error} />
          <div className="row">
            <button type="submit" className="primary" disabled={send.isPending}>{t('Send report')}</button>
            <button type="button" onClick={() => setOpen(false)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
      <ErrorBox error={current.error} />
    </div>
  );
}
