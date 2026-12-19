import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { recipeReportApi } from '../api/endpoints';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { dateText, ErrorBox } from '../ui';
import { localDay, REPORT_CATEGORY_TEXT, ReportOutcome } from './RecipeReport';

/** Ch.131 (U2, G2): the reports of this account or trial, with what an administrator did. */
export function MyReportsPage() {
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['my-recipe-reports', page], queryFn: () => recipeReportApi.mine(page), placeholderData: keepPreviousData,
  });
  return (
    <section>
      <PageTitle>{t('Your reports')}</PageTitle>
      <p className="muted">
        {t('Problems you reported with recipes. To report one, open the recipe and use “Report a problem” under the steps.')}
      </p>
      <ErrorBox error={list.error} />
      {list.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {list.data?.total === 0 && <p className="muted">{t('You have not reported any recipe.')}</p>}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((report) => (
            <li key={report.id} className="card" data-report={report.id}>
              <p>
                <Link to={`/recipes/${report.recipeId}`} lang="en">{report.recipeName}</Link>
                <span className="muted small"> {t('Reported {date}', { date: dateText(localDay(report.createdAt)) })}</span>
              </p>
              <p className="small">{t(REPORT_CATEGORY_TEXT[report.category])}{report.message && <>: <q>{report.message}</q></>}</p>
              <p className="small"><ReportOutcome report={report} /></p>
            </li>
          ))}
        </ul>
      )}
      <Pager name={t('Report pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </section>
  );
}
