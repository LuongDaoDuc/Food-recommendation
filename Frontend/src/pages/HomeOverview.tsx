/**
 * Ch.126 (U6, U19): the home page of an account. What is eaten today, the
 * targets it is checked against, what is still to set up, and which vitamins
 * and minerals recent plans often fall short of (the plans, not the person).
 */
import { ReactNode, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { DishPhoto, mealPlanApi, Overview, overviewApi, profileApi } from '../api/endpoints';
import { DishThumb } from '../dishThumb';
import { NUTRIENT_NAMES } from '../healthSummary';
import { locale, num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { useRecipeNames } from '../recipeText';
import { sideText } from '../sideFoodText';
import { missedTargets } from '../targetText';
import { dateText, ErrorBox, kcal, label, rangeText, servingsText } from '../ui';

/** "Saturday 19 December" in the language of the page. */
const longDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(locale('date'), {
  weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
});

const HIDDEN_KEY = 'frs_start_hidden';
const readHidden = () => { try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; } };

/** Every step can be skipped: the list is a help, and it goes away once all is done. */
function GettingStarted({ done }: { done: Overview['checklist'] }) {
  const [hidden, setHidden] = useState(readHidden);
  const steps: Array<[ok: boolean, to: string, title: string, text: string]> = [
    [done.healthProfile, '/profile', 'Enter your body metrics', 'Your calorie and nutrient targets are calculated from them.'],
    [done.mealPlan, '/meal-plans', 'Create a meal plan', 'For one day or more, checked against your targets.'],
    [done.preferences, '/profile', 'Set your food preferences', 'Diet, ingredients to avoid, cuisines and cooking time.'],
    [done.taste, '/recipes', 'Rate or save a recipe you like', 'Ratings make suggestions fit your taste.'],
  ];
  if (hidden || steps.every(([ok]) => ok)) return null;
  const hide = () => {
    setHidden(true);
    try { localStorage.setItem(HIDDEN_KEY, '1'); } catch { /* shown again next time */ }
  };
  return (
    <section className="getting-started" aria-labelledby="getting-started-title" data-getting-started>
      <div className="panel-head">
        <h2 id="getting-started-title">{t('Getting started')}</h2>
        <button type="button" className="link small" onClick={hide}>{t('Hide this list')}</button>
      </div>
      <ul>
        {steps.map(([ok, to, title, text]) => (
          <li key={title} className={ok ? 'done' : undefined}>
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
              <circle cx="10" cy="10" r="8.75" fill={ok ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.5" />
              {ok && <path d="M6 10.3l2.7 2.7L14 7.5" fill="none" stroke="#fff" strokeWidth="2" />}
            </svg>
            <div>
              {ok ? <span>{t(title)} <span className="visually-hidden">({t('Done')})</span></span> : <Link to={to}>{t(title)}</Link>}
              {!ok && <p className="muted small">{t(text)}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The dishes and side foods of today, in the order they are eaten. */
function TodayMeals({ today }: { today: NonNullable<Overview['today']> }) {
  const { day, planId } = today;
  const photos = useQuery({
    queryKey: ['meal-plan-photos', planId, 'home', day.items.map((item) => item.recipeId).join(',')],
    queryFn: () => mealPlanApi.photos(planId),
    retry: false,
  });
  const byId = new Map<number, DishPhoto>(photos.data?.items.map((photo) => [photo.recipeId, photo]));
  const nameVi = useRecipeNames(day.items.map((item) => item.recipeId));
  return (
    <>
      <ul className="today-meals">
        {day.items.map((item) => {
          const vi = nameVi(item.recipeId, item.recipeName);
          return (
            <li key={item.id}>
              {/* Without the recommendation service there are no photos, and no empty frames either. */}
              {!photos.isError && <DishThumb key={item.recipeId} photo={byId.get(item.recipeId)} />}
              <div>
                <span className="slot">{label(item.slot)}</span>
                <Link to={`/recipes/${item.recipeId}`} lang={vi === null ? 'en' : 'vi'} title={vi === null ? undefined : item.recipeName}
                  state={{ fromPlan: planId, planDay: day.dayIndex + 1, planSlot: item.slot, planServings: item.servings }}>
                  {vi ?? item.recipeName}
                </Link>
                <span className="muted small">{servingsText(item.servings)}</span>
              </div>
              <span className="today-kcal">{kcal(item.calories)}</span>
            </li>
          );
        })}
      </ul>
      {day.sideFoods && day.sideFoods.length > 0 && (
        <p className="small today-sides">
          <b>{t('Side foods:')}</b>{' '}
          {day.sideFoods.map((food) => `${sideText(food.name).text} (${num(food.portions)} × ${sideText(food.portion).text})`).join(', ')}.
        </p>
      )}
    </>
  );
}

const LabelRow = ({ name, value, target, off }: { name: string; value?: string; target: string; off?: boolean }) => (
  <div className={off ? 'off' : undefined}>
    <dt>{name}{value !== undefined && <b>{value}</b>}</dt>
    <dd>{target}</dd>
  </div>
);

/** The day as a nutrition label: planned amounts against the targets; without a plan today, the targets alone. */
function TargetsLabel({ today }: { today: Overview['today'] }) {
  const profile = useQuery({ queryKey: ['health-profile'], queryFn: profileApi.getHealth, retry: false, enabled: today === null });
  const targets = today ? today.nutritionTargets : profile.data?.macroTargets ?? null;
  const calories = today ? today.day.targetCalories : profile.data?.targetDailyCalories;
  if (calories === undefined) {
    const missing = profile.error instanceof ApiError && profile.error.status === 404;
    return profile.error && !missing ? <ErrorBox error={profile.error} /> : null;
  }
  const n = today?.day.nutrition ?? null;
  const missed = today ? missedTargets(today.day) : [];
  const off = (nutrient: string) => n?.offTargets?.some((o) => o.nutrient === nutrient) ?? false;
  const amount = (value: number | undefined, unit: string) => (value === undefined ? undefined : `${num(value)} ${unit}`);
  return (
    <aside className="day-label home-label" aria-labelledby="home-label-title">
      <h2 id="home-label-title">{today ? t('Today against your targets') : t('Your daily targets')}</h2>
      <p className="day-label-kcal">
        <span>{t('Calories')}</span>
        <b>{num(Math.round(today ? today.day.totalCalories : calories))}</b>
      </p>
      <p className="day-label-target">{t('Target {kcal}, within ±5%', { kcal: kcal(calories) })}</p>
      {targets && (
        <dl>
          <LabelRow name={t('Protein')} value={amount(n?.proteinG, 'g')} off={off('protein')}
            target={rangeText(targets.proteinG.min, targets.proteinG.max, 'g')} />
          <LabelRow name={t('Fat')} value={amount(n?.fatG, 'g')} off={off('fat')}
            target={rangeText(targets.fatG.min, targets.fatG.max, 'g')} />
          <LabelRow name={t('Carbohydrate')} value={amount(n?.carbohydrateG, 'g')} off={off('carbohydrate')}
            target={rangeText(targets.carbohydrateG.min, targets.carbohydrateG.max, 'g')} />
          {targets.fiberMinG !== undefined && (
            <LabelRow name={t('Fibre')} off={off('fiber')} target={t('at least {min} g', { min: num(targets.fiberMinG) })}
              value={today?.day.fiberSugar?.fiberG == null ? undefined : amount(today.day.fiberSugar.fiberG, 'g')} />
          )}
          <LabelRow name={t('Saturated fat')} value={amount(n?.saturatedFatG, 'g')} off={off('saturatedFat')}
            target={t('at most {max} g', { max: num(targets.saturatedFatMaxG) })} />
          <LabelRow name={t('Sodium')} value={amount(n?.sodiumMg, 'mg')} off={off('sodium')}
            target={t('at most {max} mg', { max: num(targets.sodiumMaxMg) })} />
        </dl>
      )}
      {today && (n === null
        ? <p className="small">{t('At least one dish has incomplete nutrition data, so the nutrients of this day are not shown.')}</p>
        : missed.length === 0
          ? <p className="small home-verdict ok">{t('All targets met')}</p>
          : <p className="small home-verdict warn">{t('Not all targets met: {targets}.', { targets: missed.join(', ') })}</p>)}
      {!today && <p className="small"><Link to="/profile">{t('Change your body metrics')}</Link></p>}
    </aside>
  );
}

/** Shown at most; a longer list would not help to choose. */
const SHORT_NUTRIENTS_SHOWN = 5;

function ShortNutrients() {
  const query = useQuery({ queryKey: ['overview', 'nutrients'], queryFn: overviewApi.nutrients, retry: false });
  // An extra: while the recommendation service is not there, the rest of the page is complete without it.
  if (!query.data || query.data.plans === 0) return null;
  const { days, plans, nutrients } = query.data;
  // "Often" = at least half of the days that could be checked.
  const often = nutrients.filter((row) => row.shortDays * 2 >= row.days).slice(0, SHORT_NUTRIENTS_SHOWN);
  let body: ReactNode;
  if (days === 0) {
    body = <p className="muted">{t('This cannot be checked yet: no day of your recent plans has an estimate for every dish.')}</p>;
  } else if (often.length === 0) {
    body = <p>{t('None. On most days that could be checked, your plans reach every estimated daily need.')}</p>;
  } else {
    body = (
      <ul className="short-nutrients">
        {often.map((row) => (
          <li key={row.nutrient}>
            <b>{t(NUTRIENT_NAMES[row.nutrient] ?? row.nutrient)}</b>
            <span>{t('below the daily need on {n} of {days} days', { n: row.shortDays, days: row.days })}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section className="home-nutrients" data-short-nutrients>
      <h2>{t('Vitamins and minerals your plans are often short of')}</h2>
      {body}
      <p className="muted small">
        {t(plans === 1
          ? 'From your latest plan, counting only days where every dish has an estimate.'
          : 'From your {n} latest plans, counting only days where every dish has an estimate.', { n: plans })}{' '}
        {t('It describes the planned food, not your body: it does not mean that you have a deficiency.')}{' '}
        <Link to="/methods#micronutrients">{t('How daily needs are set')}</Link>
      </p>
    </section>
  );
}

export function HomeOverview() {
  const overview = useQuery({ queryKey: ['overview'], queryFn: overviewApi.get });
  if (overview.isLoading) return <p className="muted" role="status">{t('Loading…')}</p>;
  if (overview.error || !overview.data) {
    return (
      <section>
        <PageTitle>{t('Today')}</PageTitle>
        <ErrorBox error={overview.error ?? new Error('No data.')} />
        <button type="button" onClick={() => void overview.refetch()}>{t('Try again')}</button>
      </section>
    );
  }
  const { date, today, latestPlan, checklist } = overview.data;
  return (
    <section className="home-overview">
      <div className="home-head">
        <PageTitle>{t('Today')}</PageTitle>
        <p className="home-date">{longDate(date)}</p>
      </div>
      <GettingStarted done={checklist} />
      <div className="day-layout">
        <div className="day-main">
          {today ? (
            <>
              <div className="panel-head">
                <h2>
                  {today.planName
                    ? t('{plan}, day {n} of {days}', { plan: today.planName, n: today.day.dayIndex + 1, days: today.days })
                    : t('Your meal plan, day {n} of {days}', { n: today.day.dayIndex + 1, days: today.days })}
                </h2>
                <Link to={`/meal-plans/${today.planId}`}>{t('Open the meal plan')}</Link>
              </div>
              <TodayMeals today={today} />
            </>
          ) : (
            <>
              <h2>{t('No meal plan for today')}</h2>
              {latestPlan ? (
                <p>
                  {t('Your latest plan starts on {date} and covers {days} days. You can make a new plan, or open the old one and use it again with a new date.', {
                    date: dateText(latestPlan.startDate), days: latestPlan.days,
                  })}
                </p>
              ) : (
                <p>{t('A meal plan shows what to eat each day, with every day checked against your targets.')}</p>
              )}
              <div className="home-actions">
                <Link to={checklist.healthProfile ? '/meal-plans' : '/profile'} className="button primary">
                  {checklist.healthProfile ? t('Create a meal plan') : t('Enter your body metrics')}
                </Link>
                {latestPlan && <Link to={`/meal-plans/${latestPlan.id}`} className="button">{t('Open the latest plan')}</Link>}
              </div>
            </>
          )}
        </div>
        <TargetsLabel today={today} />
      </div>
      <ShortNutrients />
    </section>
  );
}
