import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  MySubscription, Payment, PaymentQuote, PaymentStatus, paymentApi, ServicePlanCode, subscriptionApi,
} from './api/endpoints';
import { getLang, num, t } from './i18n';
import { dateText, dateTime, dayOfTime, ErrorBox } from './ui';

/**
 * Chapter 136 (U11): Free and Premium (user decisions 2026-12-20). Free makes 8 meal plans a month; Premium has no
 * monthly limit. Filters, upper limits, targets and Excel are the same on both.
 * Chapter 137: Premium is bought through VNPay (sandbox). Each payment buys one period; nothing renews by itself.
 */
export const PLAN_NAME: Record<ServicePlanCode, string> = {
  premium_month: 'Premium, 1 month',
  premium_year: 'Premium, 12 months',
};

export const vnd = (value: number): string => t('{amount} VND', { amount: num(value) });

export const SUBSCRIPTION_KEY = ['subscription'] as const;
export const PAYMENTS_KEY = ['payments'] as const;

export const PAYMENT_STATUS_TEXT: Record<PaymentStatus, string> = {
  pending: 'Waiting for payment',
  expired: 'Expired',
  paid: 'Paid',
  failed: 'Not completed',
  refunding: 'Refund in progress',
  refunded: 'Refunded',
};

/** End of the last Premium period not refunded (periods bought in advance follow each other). */
export function premiumUntil(data: MySubscription): string | null {
  const ends = data.history.filter((p) => !p.refundedAt && new Date(p.endsAt) > new Date()).map((p) => p.endsAt).sort();
  return ends.length ? ends[ends.length - 1] : null;
}

/** Ch.144: as PREMIUM_ENDING_NOTICE_DAYS of the Backend; the bell gets a notice from then on (a team choice, no source). */
export const PREMIUM_ENDING_DAYS = 7;
/** Ch.144: on Free, the line under "Create meal plan" warns from this many plans left (a team choice, no source). */
export const FEW_PLANS_LEFT = 2;

/** True when the last Premium period ends within PREMIUM_ENDING_DAYS of `now`. */
export function premiumEndsSoon(until: string | null, now = new Date()): boolean {
  if (!until) return false;
  const left = new Date(until).getTime() - now.getTime();
  return left > 0 && left <= PREMIUM_ENDING_DAYS * 86_400_000;
}

export function useSubscription(enabled = true) {
  return useQuery({ queryKey: SUBSCRIPTION_KEY, queryFn: subscriptionApi.mine, enabled });
}

/** One line under "Create meal plan" (accounts only): how many plans are left this month. */
export function PlanAllowance({ data }: { data: MySubscription | undefined }) {
  if (!data) return null;
  // Ch.145 (UI review): the variety perk is said where the plan is made, else it stays unseen.
  if (data.tier === 'premium') {
    return (
      <p className="muted small" data-plan-allowance="premium">
        {t('Premium: no monthly limit on meal plans.')}{' '}
        {t('New plans avoid the dishes of your {n} latest plans.', { n: num(data.premiumPlansAvoided) })}
      </p>
    );
  }
  const used = t('{used} of {limit} meal plans made this month.', { used: num(data.usedThisMonth), limit: num(data.freeMonthlyPlans) });
  if (data.remaining === 0) {
    return (
      <p className="warn small" data-plan-allowance="none">
        {used} {t('You can make more from {date}.', { date: dateText(data.resetsOn) })}{' '}
        <Link to="/pricing">{t('See Premium')}</Link>
      </p>
    );
  }
  if (data.remaining !== null && data.remaining <= FEW_PLANS_LEFT) {
    return (
      <p className="warn small" data-plan-allowance="few">
        {used} {t(data.remaining === 1 ? '{n} plan left until {date}.' : '{n} plans left until {date}.', {
          n: num(data.remaining), date: dateText(data.resetsOn),
        })}{' '}
        <Link to="/pricing">{t('See Premium')}</Link>
      </p>
    );
  }
  return <p className="muted small" data-plan-allowance="free">{used}</p>;
}

/** The "Service plan" card of the Account page. */
export function ServicePlanCard() {
  const mine = useSubscription();
  const data = mine.data;
  return (
    <div className="card" id="service-plan" data-service-plan={data?.tier}>
      <h2>{t('Service plan')}</h2>
      <ErrorBox error={mine.error} />
      {mine.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {data && (
        <>
          <p>
            <span className={data.tier === 'premium' ? 'pill ok' : 'pill closed'}>{data.tier === 'premium' ? t('Premium') : t('Free')}</span>{' '}
            {data.tier === 'premium'
              ? t('No monthly limit on meal plans.')
              : t('{used} of {limit} meal plans made this month; the count starts again on {date}.', {
                used: num(data.usedThisMonth), limit: num(data.freeMonthlyPlans), date: dateText(data.resetsOn),
              })}
          </p>
          {data.current && (
            <p className={premiumEndsSoon(premiumUntil(data)) ? 'warn small' : 'small'} data-premium-until
              data-ends-soon={premiumEndsSoon(premiumUntil(data)) ? 'true' : undefined}>
              {t('Premium until {date}. It does not renew by itself: pay again to add another period.', {
                date: dayOfTime(premiumUntil(data) ?? data.current.endsAt),
              })}
            </p>
          )}
          <p className="small" data-my-plan-days>
            {t('One meal plan can have up to {n} days.', { n: num(data.maxPlanDays) })}
            {data.tier === 'premium' && data.maxPlanDays < data.yearMaxPlanDays
              && ` ${t('With the 12-month plan: up to {n}.', { n: num(data.yearMaxPlanDays) })}`}
          </p>
          {/* Ch.164: the percentage of this account, from the campaigns running now. */}
          {data.myOfferPercent != null && (
            <p data-my-offers>
              <strong>{t('Your plan gives you up to {n}% off products from sponsors.', { n: num(data.myOfferPercent) })}</strong>{' '}
              <Link to="/offers">{t('Open offers from sponsors')}</Link>
            </p>
          )}
          <p className="small">
            {t('Allergy and health-condition filters, safe upper limits, nutrient targets and the Excel download are the same on Free and Premium.')}
          </p>
          {!data.paymentsOpen && data.plans.length > 0 && (
            <ul className="small" aria-label={t('Premium prices')}>
              {data.plans.map((plan) => (
                <li key={plan.code}>{t(PLAN_NAME[plan.code])}: <strong>{vnd(plan.priceVnd)}</strong></li>
              ))}
            </ul>
          )}
          {!data.paymentsOpen && (
            <p className="muted small">{t('Premium cannot be bought on this server: payment is not set up.')}</p>
          )}
          {data.paymentsOpen && data.plans.length > 0 && <BuyPremium data={data} />}
          <PaymentHistory />
        </>
      )}
    </div>
  );
}

/** Choose a plan, optionally a discount code, then pay on the VNPay page (sandbox: no real money). */
function BuyPremium({ data }: { data: MySubscription }) {
  const [planCode, setPlanCode] = useState<ServicePlanCode>(data.plans[0].code);
  const [code, setCode] = useState('');
  const [quote, setQuote] = useState<PaymentQuote | null>(null);
  const discountCode = code.trim().toUpperCase() || undefined;
  const check = useMutation({ mutationFn: () => paymentApi.quote({ planCode, discountCode }), onSuccess: setQuote });
  const pay = useMutation({
    mutationFn: () => paymentApi.create({ planCode, discountCode, language: getLang() }),
    onSuccess: (created) => window.location.assign(created.paymentUrl),
  });
  const shown = quote && quote.planCode === planCode && (quote.discountCode ?? undefined) === discountCode ? quote : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    pay.mutate();
  };
  return (
    <form className="report-form" onSubmit={submit} data-buy-premium>
      <fieldset>
        <legend>{data.tier === 'premium' ? t('Add a Premium period') : t('Buy Premium')}</legend>
        {data.plans.map((plan) => (
          <label key={plan.code} className="inline">
            <input type="radio" name="premium-plan" value={plan.code} checked={planCode === plan.code}
              onChange={() => { setPlanCode(plan.code); setQuote(null); }} />{' '}
            {t(PLAN_NAME[plan.code])}: <strong>{vnd(plan.priceVnd)}</strong>{' '}
            {/* Ch.166: the length of a plan is what a buyer compares the two by. */}
            <span className="muted small">
              {t('meal plans of up to {n} days', { n: num(plan.code === 'premium_year' ? data.yearMaxPlanDays : data.premiumMaxPlanDays) })}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="row">
        <label>
          {t('Discount code (optional)')}
          <input value={code} maxLength={32} pattern="[A-Za-z0-9]{4,32}" autoCapitalize="characters"
            onChange={(e) => { setCode(e.target.value); setQuote(null); }} />
        </label>
        <button type="button" disabled={!discountCode || check.isPending} onClick={() => check.mutate()}>{t('Apply code')}</button>
      </div>
      <ErrorBox error={check.error} />
      {shown && shown.discountPercent > 0 && (
        <p className="small" data-quote>
          {t('{n} % off: you pay {amount} instead of {price}.', {
            n: num(shown.discountPercent), amount: vnd(shown.amountVnd), price: vnd(shown.listPriceVnd),
          })}
        </p>
      )}
      <p className="muted small">
        {t('You will be sent to VNPay to pay. This is the VNPay test environment: use a VNPay test card, no real money is taken.')}
      </p>
      <ErrorBox error={pay.error} />
      <div className="row">
        <button type="submit" className="primary" disabled={pay.isPending}>{pay.isPending ? t('Opening VNPay…') : t('Pay with VNPay')}</button>
      </div>
    </form>
  );
}

/** The account's payments; a payment still waiting can be checked with VNPay again. */
function PaymentHistory() {
  const list = useQuery({ queryKey: PAYMENTS_KEY, queryFn: paymentApi.mine });
  if (!list.data?.items.length) return <ErrorBox error={list.error} />;
  return (
    // Ch.173: open from the start when a payment can be refunded or is being refunded, else that stays unseen.
    <details className="small" data-payment-history open={list.data.items.some((payment) => payment.status === 'refunding' || canAskRefund(payment))}>
      <summary>{t('Payments ({n})', { n: num(list.data.items.length) })}</summary>
      <ul className="report-list">
        {list.data.items.map((payment) => <PaymentRow key={payment.id} payment={payment} />)}
      </ul>
      {/* Ch.147 */}
      <p><Link to="/refunds">{t('Refund policy')}</Link></p>
    </details>
  );
}

/** Ch.170: a refund may be a part of the payment, so the amount is said with the date. */
export function RefundedNote({ payment }: { payment: Payment }) {
  if (!payment.refundedAt) return null;
  return payment.refundAmountVnd !== null && payment.refundAmountVnd < payment.amountVnd
    ? <> {t('Refunded {amount} on {date}.', { amount: vnd(payment.refundAmountVnd), date: dateTime(payment.refundedAt) })}</>
    : <> {t('Refunded {date}.', { date: dateTime(payment.refundedAt) })}</>;
}

export function PaymentSummary({ payment }: { payment: Payment }) {
  return (
    <>
      <span className={payment.status === 'paid' ? 'pill ok' : 'pill closed'}>{t(PAYMENT_STATUS_TEXT[payment.status])}</span>{' '}
      <strong>{t(PLAN_NAME[payment.planCode])}</strong>: {vnd(payment.amountVnd)}
      {payment.discountPercent > 0 && <> ({t('{n} % off', { n: num(payment.discountPercent) })})</>}
    </>
  );
}

/** Ch.173: the support form opened for a refund of this payment; SupportPage reads `refund`. */
export const refundRequestPath = (txnRef: string): string => `/support?refund=${encodeURIComponent(txnRef)}`;

/** Paid, and the period it bought is not over: afterwards no day is left to refund (/refunds). */
export function canAskRefund(payment: Payment, now = new Date()): boolean {
  return payment.status === 'paid' && payment.premiumUntil !== null && new Date(payment.premiumUntil) > now;
}

function PaymentRow({ payment }: { payment: Payment }) {
  const queryClient = useQueryClient();
  const check = useMutation({
    mutationFn: () => paymentApi.check(payment.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PAYMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
    },
  });
  const waiting = payment.status === 'pending' || payment.status === 'expired';
  return (
    <li data-payment={payment.status}>
      <PaymentSummary payment={payment} />
      <br />
      <span className="muted">
        {t('Started {date}, order {ref}.', { date: dateTime(payment.createdAt), ref: payment.txnRef })}
        {payment.premiumUntil && <> {t('Premium until {date}.', { date: dayOfTime(payment.premiumUntil) })}</>}
        <RefundedNote payment={payment} />
      </span>
      {canAskRefund(payment) && <> <Link to={refundRequestPath(payment.txnRef)}>{t('Ask for a refund')}</Link></>}
      {payment.status === 'refunding' && (
        <p>{t('A refund of {amount} is not settled yet. Your Premium stays as it is until an administrator records the result.', { amount: vnd(payment.refundAmountVnd ?? payment.amountVnd) })}</p>
      )}
      {waiting && (
        <div className="row">
          <button type="button" disabled={check.isPending} onClick={() => check.mutate()}>{t('Check with VNPay')}</button>
        </div>
      )}
      <ErrorBox error={check.error} />
    </li>
  );
}
