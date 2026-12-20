import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { adminApi } from '../api/endpoints';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { reasonText } from '../planFeedback';
import { ErrorBox } from '../ui';
import { AdminSubNav } from './AdminMoneyNav';

const shown = (count: number | null) => (count === null ? <span className="muted">{t('Hidden')}</span> : num(count));
const share = (count: number | null, total: number | null) =>
  count === null || !total ? '—' : `${num((count / total) * 100, 0)}%`;

/** Ch.134 (A9): what accounts think of their plans. The Backend hides counts from few accounts. */
export function AdminFeedbackPage() {
  const overview = useQuery({ queryKey: ['admin', 'plan-feedback'], queryFn: adminApi.planFeedback });
  const data = overview.data;
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Meal plan feedback')}</PageTitle>
      <AdminSubNav group="operations" />
      <ErrorBox error={overview.error} />
      {overview.isLoading && <p className="muted">{t('Loading…')}</p>}
      {data && (
        <>
          <p data-feedback-summary>
            {data.accounts === null
              ? t('Fewer than {n} accounts have given feedback, so nothing is shown yet. Accounts have saved {plans}.', {
                n: data.minGroup,
                plans: t(data.accountPlans === 1 ? '{n} meal plan' : '{n} meal plans', { n: num(data.accountPlans) }),
              })
              : t('{plans} of {all} saved plans have feedback, from {accounts} accounts, without names.', {
                plans: num(data.plans ?? 0), all: num(data.accountPlans), accounts: num(data.accounts),
              })}
          </p>
          {data.accounts !== null && (
            <>
              <p className="muted small">
                {t('A count is of plans, but it is hidden when the plans come from fewer than {n} accounts. “Suited” and “did not suit” are hidden together, since the total would give one away.', { n: data.minGroup })}
              </p>
              <div className="card">
                <h2>{t('Did the plan suit them?')}</h2>
                <table className="table health-counts">
                  <thead><tr><th>{t('Answer')}</th><th>{t('Plans')}</th><th>{t('Share')}</th></tr></thead>
                  <tbody>
                    <tr><td>{t('Suited')}</td><td>{shown(data.satisfied)}</td><td>{share(data.satisfied, data.plans)}</td></tr>
                    <tr><td>{t('Did not suit')}</td><td>{shown(data.notSatisfied)}</td><td>{share(data.notSatisfied, data.plans)}</td></tr>
                  </tbody>
                </table>
              </div>
              <div className="card">
                <h2>{t('Reasons')}</h2>
                <p className="muted small">{t('Ticked when a plan did not suit; one plan can have several or none.')}</p>
                <table className="table health-counts">
                  <thead><tr><th>{t('Reason')}</th><th>{t('Plans')}</th><th>{t('Share of plans that did not suit')}</th></tr></thead>
                  <tbody>
                    {[...data.reasons].sort((a, b) => (b.count ?? -1) - (a.count ?? -1)).map((row) => (
                      <tr key={row.key} data-reason-row={row.key}>
                        <td>{reasonText(row.key)}</td><td>{shown(row.count)}</td><td>{share(row.count, data.notSatisfied)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
