import { Suspense, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { num, t } from '../i18n';
import { page } from '../lazy';
import { ErrorBox } from '../ui';
import { HomePrices, usePlans } from '../pricing';

// Ch.126: only accounts need it, so a first visit does not download it.
const HomeOverview = page(() => import('./HomeOverview'), 'HomeOverview');

/**
 * Ch.119 (D+): one day of a plan drawn as a Nutrition Facts panel: what a day
 * holds and what it is checked against. No sample numbers (they would not be
 * the reader's); the photos are category illustrations.
 */
const SPECIMEN_MEALS: Array<[slot: string, photo: string, source: string]> = [
  ['Breakfast', 'category-breakfast', 'A Food.com recipe'],
  ['Lunch', 'category-salad', 'A Food.com recipe'],
  ['Dinner', 'category-main-dish', 'A Food.com recipe'],
  ['Side food', 'category-side-dish', 'A USDA food with vitamins and minerals'],
];

function TargetsSpecimen() {
  return (
    <aside className="facts" aria-label={t('What each planned day is checked against')}>
      <p className="facts-title">{t('One day of your plan')}</p>
      <ul className="facts-meals">
        {SPECIMEN_MEALS.map(([slot, photo, source]) => (
          <li key={slot}>
            <img src={`/dish-photos/${photo}.jpg`} alt="" loading="lazy" decoding="async" />
            <span><b>{t(slot)}</b>{t(source)}</span>
          </li>
        ))}
      </ul>
      <p className="facts-checked">{t('Every day of your plan is checked against')}</p>
      <dl>
        <div><dt>{t('Calories')}</dt><dd>{t('your daily target ±5%')}</dd></div>
        <div><dt>{t('Protein')}</dt><dd>{t('your range')}</dd></div>
        <div><dt>{t('Fat')}</dt><dd>{t('your range')}</dd></div>
        <div><dt>{t('Carbohydrate')}</dt><dd>{t('your range')}</dd></div>
        <div><dt>{t('Fibre')}</dt><dd>{t('at least your minimum')}</dd></div>
        <div><dt>{t('Sodium')}</dt><dd>{t('below your limit')}</dd></div>
      </dl>
      <p className="foot">
        {t('Ranges are calculated from your height, weight, age, activity and goal. Swap a dish or change its servings and the day is checked again.')}
      </p>
      <p className="foot">{t('Photos are illustrations of each kind of dish.')}</p>
    </aside>
  );
}

export function HomePage() {
  const { user, role } = useAuth();
  if (!user) return <Landing />;
  // An Admin only administers: their start page is the Admin overview.
  if (role === 'admin') return <Navigate to="/admin" replace />;
  return <Suspense fallback={<p className="muted" role="status">{t('Loading page…')}</p>}><HomeOverview /></Suspense>;
}

/**
 * Ch.134 (G3): what a Guest trial has and what an account adds, from the
 * access rules of the Backend (GUEST_TRIAL_DAYS, GUEST_MAX_PLAN_DAYS, routes
 * open to guests). Ch.136: Premium column (FREE_MONTHLY_PLANS). Ch.145: Premium
 * also has longer plans, more variety, the Offers page and support answered
 * first; safety and nutrition rows stay the same on Free and Premium. Numbers in
 * braces come from GET /service-plans (PLAN_NUMBERS). A row changes when those rules change.
 */
export const COMPARISON: Array<[feature: string, guest: string | false, free: string | true, premium: string | true]> = [
  ['Search recipes, find dishes by the ingredients you have', 'Yes', true, true],
  ['Recommendations', 'From what you enter each time', 'Also learn from the recipes you rate', 'Also learn from the recipes you rate'],
  // Ch.144/145: numbers in braces come from GET /service-plans, not from the web.
  ['Meal plans from your body metrics', 'Up to 3 days', 'Up to {freeDays} days, {n} plans a month', 'Up to {premiumDays} days ({yearDays} on the 12-month plan), no monthly limit'],
  ['Allergy and health-condition filters, safe upper limits, nutrient targets', 'Yes', true, true],
  ['Your details and meal plans are kept', '3 days, in this browser; never moved into an account', 'Until you delete them', 'Until you delete them'],
  ['New plans avoid the dishes of your latest plans', false, 'Your {freeAvoided} latest plans', 'Your {premiumAvoided} latest plans'],
  ['Rate, save and block recipes, write notes on them', false, true, true],
  ['Name, rebuild and reuse plans, add a dish from its page, say whether a plan suited you', false, true, true],
  ['Home overview and notifications', false, true, true],
  ['Report a mistake in a recipe', 'Yes', true, true],
  ['Offers from sponsors', false, 'Under your plans', 'Only on an Offers page you open yourself; deeper coupons on the 12-month plan'],
  ['Ask for help', 'One answer by email', 'Conversation on the site', 'Conversation on the site, answered first'],
  ['Download your data, choose who may see your health data', false, true, true],
];

/** Ch.144: /pricing names the table after the plans; the home page keeps "Guest trial or account". */
export function Comparison({ title }: { title?: string }) {
  const plans = usePlans();
  const data = plans.data;
  const numbers = data && {
    n: num(data.freeMonthlyPlans),
    freeDays: num(data.freeMaxPlanDays),
    premiumDays: num(data.premiumMaxPlanDays),
    yearDays: num(data.yearMaxPlanDays),
    freeAvoided: num(data.freePlansAvoided),
    premiumAvoided: num(data.premiumPlansAvoided),
  };
  const cell = (value: string | boolean) => {
    if (value === true) return t('Yes');
    if (value === false) return <span className="muted">{t('No')}</span>;
    // Without the numbers (still loading, or the request failed) the cell says nothing wrong.
    if (value.includes('{')) return numbers ? t(value, numbers) : <span className="muted">…</span>;
    return t(value);
  };
  return (
    <section className="comparison" aria-labelledby="comparison-title" data-comparison>
      <h2 id="comparison-title">{title ?? t('Guest trial or account')}</h2>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>{t('Feature')}</th><th>{t('Guest')}</th><th>{t('Free account')}</th><th>{t('Premium')}</th></tr></thead>
          <tbody>
            {COMPARISON.map(([feature, guest, free, premium]) => (
              // Ch.147: data-label names the column when a phone shows each row as a short list.
              <tr key={feature}>
                <th scope="row">{t(feature)}</th>
                <td data-label={t('Guest')}>{cell(guest)}</td>
                <td data-label={t('Free account')}>{cell(free)}</td>
                <td data-label={t('Premium')}>{cell(premium)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">{t('Premium is bought from the Account page through VNPay; this version uses the VNPay test environment, so no real money is taken.')}</p>
    </section>
  );
}

/** What the app does, for visitors and Guests. */
function Landing() {
  // Ch.167: the longest plan is now the 12-month plan's (ch166), not Premium's 14 days.
  const plansData = usePlans().data;
  const longest = plansData && Math.max(plansData.premiumMaxPlanDays, plansData.yearMaxPlanDays ?? 0);
  const { role, trial, startGuest, continueGuest } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const tryAsGuest = async () => {
    setBusy(true);
    setError(null);
    try {
      await startGuest();
      navigate('/meal-plans');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const backToTrial = () => {
    continueGuest();
    navigate('/meal-plans');
  };

  return (
    <section className="hero">
      <div className="hero-panel">
        <div className="hero-copy">
          <h1>{t('Meal plans that hit your calorie and macro targets')}</h1>
          <p>
            {t('Enter your body metrics once. Food Recommender works out how much energy, protein, fat and carbohydrate you need, then fills a plan of several days with Food.com recipes that fit.')}
          </p>
          {role === 'anonymous' && (
            <div className="actions">
              {trial === 'paused' ? (
                <button type="button" className="primary" onClick={backToTrial}>{t('Continue your trial')}</button>
              ) : (
                <button type="button" className="primary" disabled={busy} onClick={() => void tryAsGuest()}>
                  {t('Try without an account (3 days)')}
                </button>
              )}
              <Link to="/register" className="button">{t('Create account')}</Link>
              <Link to="/login" className="button">{t('Sign in')}</Link>
            </div>
          )}
          {role === 'guest' && (
            <div className="actions">
              <Link to="/meal-plans" className="button primary">{t('Create a meal plan')}</Link>
              <Link to="/recommendations" className="button">{t('Recommendations')}</Link>
            </div>
          )}
          <ErrorBox error={error} />
        </div>
        <TargetsSpecimen />
      </div>
      <ul className="features">
        <li>
          <b>{t('Recommendations that learn from you')}</b>
          <p>{t('Rate the recipes you cook. Suggestions combine your ratings with recipe content and popularity, and skip diets and ingredients you rule out.')}</p>
        </li>
        <li>
          <b>{t('Swap one dish, keep the rest')}</b>
          <p>{t("Don't like something in your plan? Replace that dish or set it to 0.25–2 servings without rebuilding the whole plan.")}</p>
        </li>
        <li>
          <b>{t('Over 500,000 recipes')}</b>
          <p>{t('Search Food.com recipes by name or ingredient, with steps, photos where available and nutrition per serving.')}</p>
        </li>
      </ul>
      <section className="home-numbers" aria-labelledby="home-numbers-title">
        <div>
          <h2 id="home-numbers-title">{t('Numbers you can check')}</h2>
          <p>{t('Every formula, limit and source is on one page. Estimated values, such as vitamins and minerals, are always marked as estimates.')}</p>
          <Link to="/methods">{t('How the numbers are calculated')}</Link>
        </div>
        <dl>
          <div><dt>{t('Food.com recipes')}</dt><dd>{num(500000)}+</dd></div>
          <div><dt>{t('Calories each day')}</dt><dd>±5%</dd></div>
          {/* Ch.145/167: the longest plan (12-month plan) comes from GET /service-plans. */}
          <div><dt>{t('Days in a plan')}</dt><dd>{longest ? `1–${num(longest)}` : '…'}</dd></div>
        </dl>
      </section>
      <HomePrices />
      <Comparison />
      <p className="muted small">
        {t('Nutrition comes from Food.com: grams per serving where published, otherwise converted from % Daily Value. It is not medical advice. Food Recommender is designed for adults aged 18–45.')}
      </p>
    </section>
  );
}
