import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PlansOverview, ServicePlan, subscriptionApi } from './api/endpoints';
import { useAuth } from './auth/AuthProvider';
import { num, t } from './i18n';
import { PLAN_NAME, premiumUntil, useSubscription, vnd } from './premium';
import { dayOfTime } from './ui';

/**
 * Ch.140 (user decision 2026-12-20): plans and prices shown the way other sites do, on /pricing, on the home page of
 * visitors and Guests, and as "Upgrade to Premium" in the account menu of Free accounts. Prices come from
 * GET /service-plans (public); nothing here is a number of its own. Premium only removes the monthly limit.
 */
export const PLANS_KEY = ['service-plans'] as const;

export function usePlans() {
  return useQuery({ queryKey: PLANS_KEY, queryFn: subscriptionApi.plans, staleTime: 5 * 60_000 });
}

/** Percent saved by the 12-month plan against 12 monthly payments; null when it is not cheaper. */
export function yearSaving(plans: ServicePlan[]): number | null {
  const month = plans.find((p) => p.code === 'premium_month');
  const year = plans.find((p) => p.code === 'premium_year');
  if (!month || !year || year.months <= 0) return null;
  const full = month.priceVnd * year.months;
  if (full <= 0 || year.priceVnd >= full) return null;
  return Math.floor(((full - year.priceVnd) / full) * 100);
}

/** Ch.164: whole monthly payments the 12-month plan saves (490,000 against 12 × 49,000: 2); 0 when less than one. */
export function yearFreeMonths(plans: ServicePlan[]): number {
  const month = plans.find((p) => p.code === 'premium_month');
  const year = plans.find((p) => p.code === 'premium_year');
  if (!month || !year || month.priceVnd <= 0) return 0;
  return Math.max(0, Math.floor((month.priceVnd * year.months - year.priceVnd) / month.priceVnd));
}

type Action = { to: string; text: string; primary?: boolean } | { note: string };

/** Free, then each Premium plan; the button depends on who is looking. */
/** Ch.147: card titles are h2 on /pricing (under its h1) and h3 on the home page (under "Plans and prices"). */
export function PriceCards({ data, compact = false, headingLevel = 2 }: { data: PlansOverview; compact?: boolean; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const { role } = useAuth();
  const mine = useSubscription(role === 'user');
  const tier = role === 'user' ? mine.data?.tier : undefined;
  const until = mine.data ? premiumUntil(mine.data) : null;
  const saving = yearSaving(data.plans);
  // Ch.164: a number only when a running campaign gives the 12-month plan more than the 1-month one.
  const yearPercent = data.yearOfferPercent ?? 0;
  const yearDeeper = yearPercent > (data.monthOfferPercent ?? 0) ? yearPercent : null;
  const freeMonths = yearFreeMonths(data.plans);
  const monthPrice = data.plans.find((p) => p.code === 'premium_month')?.priceVnd;
  const signedOut = role === 'anonymous' || role === 'guest';

  const freeAction: Action = signedOut
    ? { to: '/register', text: t('Create a free account') }
    : tier === 'free' ? { note: t('Your plan') } : { note: '' };
  const premiumAction: Action = signedOut
    ? { to: '/register?next=premium', text: t('Create account'), primary: true }
    : !data.paymentsOpen ? { note: t('Premium cannot be bought on this server: payment is not set up.') }
      : tier === 'premium' ? { to: '/account#service-plan', text: t('Add a Premium period') }
        : { to: '/account#service-plan', text: t('Upgrade to Premium'), primary: true };

  const action = (a: Action) => ('note' in a
    ? a.note && <p className="price-note">{a.note}</p>
    : <Link to={a.to} className={a.primary ? 'button primary' : 'button'}>{a.text}</Link>);

  return (
    <div className={compact ? 'price-cards compact' : 'price-cards'} data-price-cards>
      <article className="price-card" data-price-plan="free">
        <H>{t('Free')}</H>
        {/* Ch.142 (user request): "Free", not "0 VND". */}
        <p className="price">{t('Free')}</p>
        <ul>
          <li>{t('{n} meal plans a month, up to {days} days each', { n: num(data.freeMonthlyPlans), days: num(data.freeMaxPlanDays) })}</li>
          <li>{t('Recommendations that learn from the recipes you rate')}</li>
          <li>{t('Allergy and health-condition filters, safe upper limits, nutrient targets')}</li>
          {/* Ch.157: Free shows sponsored suggestions under plans by default; Premium never inside plans. */}
          <li>{t('Sponsored suggestions under plans')}</li>
        </ul>
        {action(freeAction)}
      </article>
      {data.plans.map((plan) => (
        <article key={plan.code} className={plan.code === 'premium_year' ? 'price-card featured' : 'price-card'} data-price-plan={plan.code}>
          <H>
            {t(PLAN_NAME[plan.code])}
            {plan.code === 'premium_year' && saving !== null && (
              <span className="pill ok">{freeMonths >= 2 ? t('{n} months free', { n: num(freeMonths) }) : t('Save {n}%', { n: saving })}</span>
            )}
          </H>
          <p className="price">{vnd(plan.priceVnd)}</p>
          {plan.months > 1 && (
            <p className="price-per-month">{t('About {amount} a month', { amount: vnd(Math.round(plan.priceVnd / plan.months)) })}</p>
          )}
          {plan.code === 'premium_year' && saving !== null && monthPrice !== undefined && (
            <p className="muted small">{t('{months} monthly payments cost {amount}', { months: num(plan.months), amount: vnd(monthPrice * plan.months) })}</p>
          )}
          <ul>
            {plan.code === 'premium_year' ? (
              // Ch.164: only what differs from the 1-month card.
              <>
                <li>{t('Everything in the 1-month plan')}</li>
                {/* Ch.166 (user request): long meal plans are the 12-month plan's own. */}
                <li data-long-plans>
                  <strong>
                    {t('Long meal plans: up to {n} days ({weeks} weeks) in one plan, not {m}', {
                      n: num(data.yearMaxPlanDays), weeks: num(Math.floor(data.yearMaxPlanDays / 7)), m: num(data.premiumMaxPlanDays),
                    })}
                  </strong>
                </li>
                <li>
                  <strong>
                    {yearDeeper !== null
                      ? t('Up to {n}% off products from sponsors, with codes only the 12-month plan gets', { n: num(yearDeeper) })
                      : t('Deeper coupons on the Offers page, when a sponsor has one; not in the 1-month plan')}
                  </strong>
                </li>
                <li>{t('One payment for 12 months through VNPay; it does not renew by itself')}</li>
              </>
            ) : (
              <>
                <li>{t('Meal plans with no sponsored products')}</li>
                <li>{t('Up to {days} days, no monthly limit', { days: num(data.premiumMaxPlanDays) })}</li>
                <li>{t('New plans avoid the dishes of your {n} latest plans', { n: num(data.premiumPlansAvoided) })}</li>
                <li>{t('Your questions to support are answered first')}</li>
                <li>
                  {data.monthOfferPercent != null
                    ? t('Up to {n}% off products from sponsors, on an Offers page shown only when you open it', { n: num(data.monthOfferPercent) })
                    : t('An Offers page with coupons from sponsors, shown only when you open it')}
                </li>
                <li>{t('Everything else in Free')}</li>
                <li>{t('Pay once through VNPay; it does not renew by itself')}</li>
              </>
            )}
          </ul>
          {tier === 'premium' && until && <p className="price-note">{t('You have Premium until {date}.', { date: dayOfTime(until) })}</p>}
          {action(premiumAction)}
        </article>
      ))}
    </div>
  );
}

/** The block on the home page of visitors and Guests. */
export function HomePrices() {
  const plans = usePlans();
  if (plans.error) return null; // The home page works without prices; /pricing shows the error.
  if (!plans.data) return null;
  return (
    <section className="home-prices" aria-labelledby="home-prices-title" data-home-prices>
      <h2 id="home-prices-title">{t('Plans and prices')}</h2>
      <p>{t('Start free. Premium adds longer and more varied meal plans with no monthly limit; safety and nutrition features are the same on both.')}</p>
      <PriceCards data={plans.data} compact headingLevel={3} />
      <p><Link to="/pricing">{t('Compare the plans')}</Link></p>
    </section>
  );
}
