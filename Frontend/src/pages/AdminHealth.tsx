import { FormEvent, ReactNode, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { adminApi, AdminHealthView, GroupCount } from '../api/endpoints';
import { NUTRIENT_NAMES } from '../healthSummary';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { useStepUp } from '../stepUp';
import { dateText, dateTime, ErrorBox, kcal, label } from '../ui';
import { AdminSubNav } from './AdminMoneyNav';

const BMI_TEXT: Record<string, string> = {
  Underweight: 'Underweight (BMI below 18.5)',
  Normal: 'Normal (BMI 18.5–24.9)',
  Overweight: 'Overweight (BMI 25–29.9)',
  Obese: 'Obese (BMI 30 or more)',
};

function Counts({ caption, head, rows, total, name }: {
  caption: string; head: string; rows: GroupCount[]; total: number; name: (key: string) => string;
}) {
  return (
    <table className="table health-counts">
      <caption className="visually-hidden">{caption}</caption>
      <thead><tr><th>{head}</th><th>{t('Accounts')}</th><th>{t('Share')}</th></tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td>{name(row.key)}</td>
            <td>{row.count === null ? <span className="muted">{t('Hidden')}</span> : num(row.count)}</td>
            <td>{row.count === null ? '—' : `${num((row.count / total) * 100, 0)}%`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Ch.130 (A1): counts over all accounts. The Backend hides small groups, so this page never has their numbers. */
export function AdminHealthPage() {
  const overview = useQuery({ queryKey: ['admin', 'health-overview'], queryFn: adminApi.healthOverview });
  const data = overview.data;
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Health overview')}</PageTitle>
      <AdminSubNav group="insights" />
      <ErrorBox error={overview.error} />
      {overview.isLoading && <p className="muted">{t('Loading…')}</p>}
      {data && (
        <>
          <p>
            {data.profiles === null
              ? t('Fewer than {n} accounts have a health profile, so nothing is shown yet.', { n: data.minGroup })
              : t('From {n} accounts with a health profile, without names.', { n: num(data.profiles) })}
          </p>
          {data.profiles !== null && (
            <>
              <p className="muted small">
                {t('A count below {n} is hidden, so that it does not point at one person. A larger group can be hidden too, when the total would give the small one away.', { n: data.minGroup })}
              </p>
              <div className="card">
                <h2>{t('BMI')}</h2>
                <Counts caption={t('BMI')} head={t('Group')} rows={data.bmi} total={data.profiles}
                  name={(key) => t(BMI_TEXT[key] ?? key)} />
              </div>
              <div className="card">
                <h2>{t('Health conditions')}</h2>
                <p className="muted small">{t('People choose these themselves, and one person can have several.')}</p>
                <Counts caption={t('Health conditions')} head={t('Condition')} total={data.profiles}
                  name={(key) => (key === 'any' ? t('At least one condition') : key === 'none' ? t('No condition') : label(key))}
                  rows={[
                    { key: 'any', count: data.withCondition },
                    { key: 'none', count: data.withoutCondition },
                    ...[...data.conditions].sort((a, b) => (b.count ?? -1) - (a.count ?? -1)),
                  ]} />
              </div>
            </>
          )}
          <PlanNutrients />
        </>
      )}
    </section>
  );
}

/** Asked for separately: it needs the recommendation service. */
function PlanNutrients() {
  const query = useQuery({
    queryKey: ['admin', 'plan-nutrients'], queryFn: adminApi.planNutrients, retry: false, staleTime: 5 * 60_000,
  });
  const data = query.data;
  let body: ReactNode = null;
  if (query.isLoading) body = <p className="muted">{t('Loading…')}</p>;
  else if (data && (data.accounts === null || data.nutrients.length === 0)) {
    body = <p className="muted">{t('There are not enough meal plans with estimates yet.')}</p>;
  } else if (data) {
    body = (
      <table className="table health-counts">
        <caption className="visually-hidden">{t('Vitamins and minerals meal plans are often short of')}</caption>
        <thead><tr><th>{t('Nutrient')}</th><th>{t('Plans often short')}</th><th>{t('Share')}</th></tr></thead>
        <tbody>
          {data.nutrients.map((row) => (
            <tr key={row.nutrient}>
              <td>{t(NUTRIENT_NAMES[row.nutrient] ?? row.nutrient)}</td>
              <td>{t('{n} of {total}', { n: num(row.oftenShort), total: num(row.accounts) })}</td>
              <td>{`${num((row.oftenShort / row.accounts) * 100, 0)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <div className="card">
      <h2>{t('Vitamins and minerals meal plans are often short of')}</h2>
      <p className="muted small">
        {t('From the latest meal plan of each account. “Often” means at least half of the days that can be checked: those where every dish has an estimate. This describes the planned food. It does not mean that people have a deficiency.')}
      </p>
      <ErrorBox error={query.error} />
      {body}
    </div>
  );
}

/** Ch.130 (A2): one person, only with their consent; the Backend checks it again on every view. */
export function PersonHealth({ userId, shares }: { userId: string; shares: boolean }) {
  const queryClient = useQueryClient();
  const stepUp = useStepUp();
  const [reason, setReason] = useState('');
  // Kept in this component only: leaving the page drops the data.
  const view = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.viewHealth(userId, reason.trim())),
    gcTime: 0,
    onSuccess: () => setReason(''),
    // Also after a refusal: the person may have stopped sharing meanwhile.
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin'] }); },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    view.mutate();
  };
  return (
    <div className="card" data-testid="person-health">
      <h2>{t('Health data')}</h2>
      {!shares && <p className="muted">{t('This person does not share their health data with administrators.')}</p>}
      {shares && !view.data && (
        <form onSubmit={submit}>
          <p>{t('This person agreed to share their health data. They will see your email address, the time and the reason you enter.')}</p>
          <input disabled={view.isPending} required minLength={3} maxLength={200} aria-label={t('Reason for viewing')}
            placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="row">
            <button type="submit" disabled={view.isPending}>{t('View health data')}</button>
          </div>
        </form>
      )}
      {stepUp.prompt}
      <ErrorBox error={view.error} />
      {shares && view.data && (
        <>
          <HealthFacts data={view.data} />
          <button type="button" onClick={() => view.reset()}>{t('Hide')}</button>
        </>
      )}
    </div>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div><dt>{name}</dt><dd>{children}</dd></div>
);

function HealthFacts({ data }: { data: AdminHealthView }) {
  const h = data.health;
  const names = (list: string[]) => (list.length ? list.join(', ') : t('None'));
  return (
    <>
      <p className="muted small">{t('Viewed {time}. This view is in the audit log.', { time: dateTime(data.viewedAt) })}</p>
      {!h && <p>{t('This person has not saved a health profile.')}</p>}
      <dl className="facts">
        {h && (
          <>
            <Fact name={t('Sex and age')}>{t('{sex}, {age} years', { sex: label(h.gender), age: h.age })}</Fact>
            <Fact name={t('Height and weight')}>{`${num(h.heightCm)} cm, ${num(h.weightKg)} kg`}</Fact>
            <Fact name={t('BMI')}>{`${num(h.bmi, 1)}, ${t(BMI_TEXT[h.bmiCategory] ?? h.bmiCategory)}`}</Fact>
            <Fact name={t('Activity level')}>{label(h.activityLevel)}</Fact>
            <Fact name={t('Goal')}>{`${label(h.goal)}, ${t('{kcal} a day', { kcal: kcal(h.targetDailyCalories) })}`}</Fact>
            <Fact name={t('Health conditions')}>{names(h.conditions.map((condition) => label(condition)))}</Fact>
            {h.potassiumLimitMg !== null && (
              <Fact name={t('Potassium limit from a doctor')}>{`${num(h.potassiumLimitMg)} mg`}</Fact>
            )}
          </>
        )}
        <Fact name={t('Excluded ingredients')}>{names(data.excludedIngredients)}</Fact>
        <Fact name={t('Latest meal plans')}>
          {data.plans.length === 0 ? t('None') : (
            <ul>
              {data.plans.map((plan, i) => (
                <li key={i}>
                  {t('{date}: {ok} of {days} days meet all targets', {
                    date: dateText(plan.startDate), ok: plan.daysOnTarget, days: plan.days,
                  })}
                </li>
              ))}
            </ul>
          )}
        </Fact>
        {data.plans.length > 0 && (
          <Fact name={t('Short of, in days')}>
            {data.shortNutrients === null
              ? t('Not available: the recommendation service does not answer.')
              : names(data.shortNutrients.map((row) => t('{nutrient} ({n} of {days})', {
                nutrient: t(NUTRIENT_NAMES[row.nutrient] ?? row.nutrient), n: row.shortDays, days: row.days,
              })))}
          </Fact>
        )}
      </dl>
      <p className="muted small">
        {t('This describes the planned food, not what the person ate or whether they have a deficiency.')}
      </p>
    </>
  );
}
