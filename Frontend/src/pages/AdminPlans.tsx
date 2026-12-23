import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  adminApi, AdminPayment, AdminServicePlan, DiscountCode, RefundQuote, MAX_DISCOUNT_DAYS, MAX_DISCOUNT_PERCENT, MAX_PRICE_VND,
  MIN_PRICE_VND,
} from '../api/endpoints';
import { num, t } from '../i18n';
import { Link } from 'react-router';
import { PageTitle } from '../pageTitle';
import { AdminBack, AdminMoneyNav } from './AdminMoneyNav';
import { Pager, usePage } from '../paging';
import { PAYMENT_STATUS_TEXT, PaymentSummary, PLAN_NAME, RefundedNote, vnd } from '../premium';
import { useStepUp } from '../stepUp';
import { dateTime, ErrorBox } from '../ui';

const CODE_STATE_TEXT = { active: 'Active', expired: 'Expired', used_up: 'Used up', disabled: 'Stopped' } as const;

/** Ch.136 (A8 part 1): Premium plans, prices and discount codes. Ch.137 (A8 part 2): revenue, payments, refunds. */
export function AdminPlansPage() {
  const plans = useQuery({ queryKey: ['admin', 'service-plans'], queryFn: adminApi.servicePlans });
  return (
    <section>
      <AdminBack />
      <PageTitle>{t('Plans and prices')}</PageTitle>
      <AdminMoneyNav />
      <p className="muted">
        {t('Free accounts make {n} meal plans a month; Premium has no monthly limit. Filters, safe limits and targets are the same on both. Prices are examples; payment goes through the VNPay test environment, so no real money is taken.', {
          n: num(plans.data?.freeMonthlyPlans ?? 4),
        })}
      </p>
      <ErrorBox error={plans.error} />
      {plans.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {plans.data && (
        <ul className="report-list">
          {plans.data.items.map((plan) => <PlanRow key={plan.code} plan={plan} />)}
        </ul>
      )}
      <h2>{t('Discount codes')}</h2>
      <p className="muted small">{t('A code takes 1–{max} % off Premium; each account can use a code once.', { max: num(MAX_DISCOUNT_PERCENT) })}</p>
      <CodeForm />
      <CodeList />
      <RevenuePanel />
      <PaymentList />
    </section>
  );
}

const REVENUE_DAYS = [7, 30, 90, 365] as const;

function RevenuePanel() {
  const [days, setDays] = useState<number>(30);
  const revenue = useQuery({ queryKey: ['admin', 'revenue', days], queryFn: () => adminApi.revenue(days), placeholderData: keepPreviousData });
  const data = revenue.data;
  return (
    <>
      <h2>{t('Revenue')}</h2>
      <label className="inline">
        {t('Period')}{' '}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {REVENUE_DAYS.map((n) => <option key={n} value={n}>{t('Last {n} days', { n: num(n) })}</option>)}
        </select>
      </label>
      <ErrorBox error={revenue.error} />
      {data && (
        <div className="card" data-revenue>
          <p>
            {t('Paid {paid}, refunded {refunded}, net {net}.', { paid: vnd(data.paidVnd), refunded: vnd(data.refundedVnd), net: vnd(data.netVnd) })}
          </p>
          <p className="muted small">
            {t('{paid} payments paid, {refunded} refunded, {failed} not completed, {pending} waiting or expired; discounts {discount}. From {from} to {to}.', {
              paid: num(data.paidCount), refunded: num(data.refundedCount), failed: num(data.failedCount),
              pending: num(data.pendingCount), discount: vnd(data.discountVnd), from: data.from, to: data.to,
            })}
          </p>
          {data.sandbox && <p className="muted small">{t('VNPay test environment: these amounts are not real money.')}</p>}
          <table className="table small">
            <caption className="small">{t('By plan')}</caption>
            <thead><tr><th scope="col">{t('Service plan')}</th><th scope="col">{t('Payments')}</th><th scope="col">{t('Paid')}</th></tr></thead>
            <tbody>
              {data.byPlan.map((row) => (
                <tr key={row.planCode}><td>{t(PLAN_NAME[row.planCode])}</td><td>{num(row.payments)}</td><td>{vnd(row.paidVnd)}</td></tr>
              ))}
            </tbody>
          </table>
          {/* Ch.148 (round 3): the day by day figures and the chart are on Revenue, not repeated here. */}
          <p className="small"><Link to="/admin/revenue">{t('Day by day and as a chart: Revenue')}</Link></p>
        </div>
      )}
    </>
  );
}

const PAYMENT_FILTERS = ['', 'paid', 'pending', 'failed', 'refunding', 'refunded'] as const;
const FILTER_TEXT: Record<(typeof PAYMENT_FILTERS)[number], string> = {
  '': 'All', paid: PAYMENT_STATUS_TEXT.paid, pending: PAYMENT_STATUS_TEXT.pending, failed: PAYMENT_STATUS_TEXT.failed,
  refunding: PAYMENT_STATUS_TEXT.refunding, refunded: PAYMENT_STATUS_TEXT.refunded,
};

function PaymentList() {
  // Not in the address: the discount code list on the same page uses "?page=".
  const [page, setPage] = useState(1);
  const go = (next: number) => setPage(next);
  const [status, setStatus] = useState<(typeof PAYMENT_FILTERS)[number]>('');
  const list = useQuery({
    queryKey: ['admin', 'payments', page, status], queryFn: () => adminApi.payments(page, status || undefined),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <h2>{t('Payments')}</h2>
      <label className="inline">
        {t('Status')}{' '}
        <select value={status} onChange={(e) => { setStatus(e.target.value as typeof status); go(1); }}>
          {PAYMENT_FILTERS.map((s) => <option key={s} value={s}>{t(FILTER_TEXT[s])}</option>)}
        </select>
      </label>
      <ErrorBox error={list.error} />
      {list.data?.total === 0 && <p className="muted">{t('No payment yet.')}</p>}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((payment) => <PaymentRow key={payment.id} payment={payment} />)}
        </ul>
      )}
      <Pager name={t('Payment pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </>
  );
}

function PaymentRow({ payment }: { payment: AdminPayment }) {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  // Ch.170: the unused part of the period is suggested; the administrator may change it, up to what was paid.
  const quote = payment.refundQuote;
  const [amount, setAmount] = useState(quote && quote.suggestedVnd > 0 ? String(quote.suggestedVnd) : '');
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'payments'] });
    void queryClient.invalidateQueries({ queryKey: ['admin', 'revenue'] });
    void queryClient.invalidateQueries({ queryKey: ['admin', 'service-plans'] });
  };
  const refund = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.refundPayment(payment.id, reason.trim(), Number(amount))),
    onSuccess: () => setAsking(false),
    // Ch.159: also after an error: with no reliable VNPay answer the payment is now "refunding".
    onSettled: reload,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    refund.mutate();
  };
  return (
    <li className="card" data-admin-payment={payment.status}>
      <p><PaymentSummary payment={payment} /></p>
      <p className="muted small">
        {payment.email ?? t('Deleted account')}{'. '}
        {t('Started {date}, order {ref}.', { date: dateTime(payment.createdAt), ref: payment.txnRef })}
        {payment.gatewayTxnNo && <> {t('VNPay transaction {no}.', { no: payment.gatewayTxnNo })}</>}
        {payment.discountCode && <> {t('Code {code}.', { code: payment.discountCode })}</>}
        <RefundedNote payment={payment} />
      </p>
      {payment.status === 'paid' && !asking && (
        <div className="row"><button type="button" onClick={() => setAsking(true)}>{t('Refund')}</button></div>
      )}
      {payment.status === 'paid' && asking && quote && (
        <p className="small" data-refund-quote>{quoteText(quote, payment.amountVnd)}</p>
      )}
      {payment.status === 'paid' && asking && (
        <form className="row support-close" onSubmit={submit}>
          <input required type="number" min={1} max={payment.amountVnd} step={1} inputMode="numeric"
            aria-label={t('Amount to refund (VND)')} placeholder={t('Amount to refund (VND)')}
            value={amount} onChange={(e) => setAmount(e.target.value)} />
          <input required minLength={3} maxLength={200} aria-label={t('Reason for the audit log')}
            placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="submit" disabled={refund.isPending}>{t('Refund this amount')}</button>
          <button type="button" className="link" onClick={() => setAsking(false)}>{t('Cancel')}</button>
        </form>
      )}
      {payment.status === 'paid' && asking && (
        <p className="muted small">
          {t('The suggested amount is the unused part of the period; a day that has started counts as used. You may change it, up to what was paid. It goes back through VNPay, and the Premium period this payment bought ends now.')}
        </p>
      )}
      {payment.status === 'refunding' && <SettleRefund payment={payment} onDone={reload} />}
      {stepUp.prompt}
      <ErrorBox error={refund.error} />
    </li>
  );
}

/** Ch.170: how the suggested refund was counted. */
function quoteText(quote: RefundQuote, paidVnd: number): string {
  if (quote.suggestedVnd === 0) {
    return t('The period this payment bought is over, so no day is unused. Type an amount only if you decide to refund anyway.');
  }
  return t('Used {used} of {days} days, so {unused} days are unused: {amount} of {paid}.', {
    used: num(quote.usedDays), days: num(quote.periodDays), unused: num(quote.periodDays - quote.usedDays),
    amount: vnd(quote.suggestedVnd), paid: vnd(paidVnd),
  });
}

/**
 * Ch.159: VNPay gave no reliable answer to a refund (or recording it failed), so the payment stays "refunding". The
 * administrator checks it in the VNPay merchant portal and records what happened.
 */
function SettleRefund({ payment, onDone }: { payment: AdminPayment; onDone: () => void }) {
  const stepUp = useStepUp();
  const [outcome, setOutcome] = useState<'refunded' | 'not_refunded' | null>(null);
  const [reason, setReason] = useState('');
  const [refundNo, setRefundNo] = useState('');
  const settle = useMutation({
    mutationFn: (chosen: 'refunded' | 'not_refunded') => stepUp.run(
      () => adminApi.settleRefund(payment.id, chosen, reason.trim(), chosen === 'refunded' ? refundNo.trim() || undefined : undefined),
    ),
    onSuccess: () => setOutcome(null),
    onSettled: onDone,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (outcome) settle.mutate(outcome);
  };
  return (
    <div data-settle-refund>
      <p className="small warn">
        {t('VNPay gave no reliable answer to this refund. Check order {ref} in the VNPay merchant portal, then record what happened.', { ref: payment.txnRef })}
      </p>
      {outcome === null ? (
        <div className="row">
          <button type="button" onClick={() => setOutcome('refunded')}>{t('VNPay refunded it')}</button>
          <button type="button" onClick={() => setOutcome('not_refunded')}>{t('VNPay did not refund it')}</button>
        </div>
      ) : (
        <form className="row support-close" onSubmit={submit}>
          <input required minLength={3} maxLength={200} aria-label={t('Reason for the audit log')}
            placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          {outcome === 'refunded' && (
            <input maxLength={32} pattern="[A-Za-z0-9_\-]{1,32}" aria-label={t('VNPay refund number (optional)')}
              placeholder={t('VNPay refund number (optional)')} value={refundNo} onChange={(e) => setRefundNo(e.target.value)} />
          )}
          <button type="submit" disabled={settle.isPending}>
            {outcome === 'refunded' ? t('Record as refunded') : t('Record as not refunded')}
          </button>
          <button type="button" className="link" onClick={() => setOutcome(null)}>{t('Cancel')}</button>
        </form>
      )}
      {outcome !== null && (
        <p className="muted small">
          {outcome === 'refunded'
            ? t('The Premium period this payment bought ends now, as with a refund through VNPay.')
            : t('The payment counts as paid again and can be refunded once more.')}
        </p>
      )}
      {stepUp.prompt}
      <ErrorBox error={settle.error} />
    </div>
  );
}

function PlanRow({ plan }: { plan: AdminServicePlan }) {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(String(plan.priceVnd));
  const [active, setActive] = useState(plan.active);
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.updateServicePlan(plan.code, {
      ...(Number(price) !== plan.priceVnd ? { priceVnd: Number(price) } : {}),
      ...(active !== plan.active ? { active } : {}),
      reason: reason.trim(),
    })),
    onSuccess: (data) => {
      queryClient.setQueryData(['admin', 'service-plans'], data);
      setEditing(false);
      setReason('');
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  const unchanged = Number(price) === plan.priceVnd && active === plan.active;
  return (
    <li className="card" data-service-plan-row={plan.code}>
      <p>
        <span className={plan.active ? 'pill ok' : 'pill closed'}>{plan.active ? t('On sale') : t('Off sale')}</span>{' '}
        <strong>{t(PLAN_NAME[plan.code])}</strong>: {vnd(plan.priceVnd)}
      </p>
      <p className="muted small">
        {t('{n} accounts with Premium on this plan now. Changed {date}.', { n: num(plan.activeSubscribers), date: dateTime(plan.updatedAt) })}
      </p>
      {!editing && <div className="row"><button type="button" onClick={() => setEditing(true)}>{t('Change')}</button></div>}
      {editing && (
        <form className="report-form" onSubmit={submit}>
          <div className="row">
            <label className="field">
              {t('Price (VND, {min}–{max})', { min: num(MIN_PRICE_VND), max: num(MAX_PRICE_VND) })}
              <input type="number" required min={MIN_PRICE_VND} max={MAX_PRICE_VND} step={1000} value={price}
                onChange={(e) => setPrice(e.target.value)} />
            </label>
            <label className="inline">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> {t('On sale')}
            </label>
          </div>
          <label className="field">
            {t('Reason for the audit log')}
            <input required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <p className="muted small">{t('A new price applies to later purchases; Premium already bought keeps its price.')}</p>
          <ErrorBox error={save.error} />
          <div className="row">
            <button type="submit" className="primary" disabled={save.isPending || unchanged}>{t('Save')}</button>
            <button type="button" className="link" onClick={() => setEditing(false)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
      {stepUp.prompt}
    </li>
  );
}

function CodeForm() {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const empty = { code: '', percent: '10', maxUses: '', days: '', reason: '' };
  const [form, setForm] = useState(empty);
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const create = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.createDiscountCode({
      code: form.code.trim().toUpperCase(), percent: Number(form.percent), reason: form.reason.trim(),
      ...(form.maxUses ? { maxUses: Number(form.maxUses) } : {}),
      ...(form.days ? { days: Number(form.days) } : {}),
    })),
    onSuccess: () => {
      setForm(empty);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'discount-codes'] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  return (
    <>
      <form className="card report-form" onSubmit={submit} data-discount-form>
        <h3>{t('New discount code')}</h3>
        <div className="row">
          <label className="field">
            {t('Code (4–32 letters or digits)')}
            <input required pattern="[A-Za-z0-9]{4,32}" maxLength={32} value={form.code} onChange={set('code')} autoCapitalize="characters" />
          </label>
          <label className="field">
            {t('Discount (%)')}
            <input type="number" required min={1} max={MAX_DISCOUNT_PERCENT} step={1} value={form.percent} onChange={set('percent')} />
          </label>
          <label className="field">
            {t('Uses (empty: no limit)')}
            <input type="number" min={1} max={100000} step={1} value={form.maxUses} onChange={set('maxUses')} />
          </label>
          <label className="field">
            {t('Valid for days (empty: no end, at most {max})', { max: num(MAX_DISCOUNT_DAYS) })}
            <input type="number" min={1} max={MAX_DISCOUNT_DAYS} step={1} value={form.days} onChange={set('days')} />
          </label>
        </div>
        <label className="field">
          {t('Reason for the audit log')}
          <input required minLength={3} maxLength={200} value={form.reason} onChange={set('reason')} />
        </label>
        <ErrorBox error={create.error} />
        <div className="row"><button type="submit" className="primary" disabled={create.isPending}>{t('Add code')}</button></div>
      </form>
      {/* Outside the form: the password form inside it would submit this one too (ch.131). */}
      {stepUp.prompt}
    </>
  );
}

function CodeList() {
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['admin', 'discount-codes', page], queryFn: () => adminApi.discountCodes(page), placeholderData: keepPreviousData,
  });
  return (
    <>
      <ErrorBox error={list.error} />
      {list.data?.total === 0 && <p className="muted">{t('No discount code yet.')}</p>}
      {list.data && list.data.items.length > 0 && (
        <ul className="report-list">
          {list.data.items.map((code) => <CodeRow key={code.id} code={code} />)}
        </ul>
      )}
      <Pager name={t('Discount code pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </>
  );
}

function CodeRow({ code }: { code: DiscountCode }) {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const disable = useMutation({
    mutationFn: () => stepUp.run(() => adminApi.disableDiscountCode(code.id, reason.trim())),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'discount-codes'] }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    disable.mutate();
  };
  const uses = code.maxUses === null
    ? t('Used {n} times, no limit.', { n: num(code.usedCount) })
    : t('Used {n} of {max} times.', { n: num(code.usedCount), max: num(code.maxUses) });
  return (
    <li className="card" data-discount-code={code.code}>
      <p>
        <span className={code.state === 'active' ? 'pill ok' : 'pill closed'}>{t(CODE_STATE_TEXT[code.state])}</span>{' '}
        <strong>{code.code}</strong>: {t('{n} % off', { n: num(code.percent) })}
      </p>
      <p className="muted small">
        {uses}{' '}
        {code.expiresAt
          ? t('Added {from}, valid until {to}.', { from: dateTime(code.createdAt), to: dateTime(code.expiresAt) })
          : t('Added {from}, no end date.', { from: dateTime(code.createdAt) })}
      </p>
      {code.state === 'active' && !asking && (
        <div className="row"><button type="button" onClick={() => setAsking(true)}>{t('Stop')}</button></div>
      )}
      {code.state === 'active' && asking && (
        <form className="row support-close" onSubmit={submit}>
          <input required minLength={3} maxLength={200} aria-label={t('Reason for the audit log')}
            placeholder={t('Reason (3–200 characters)')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="submit" disabled={disable.isPending}>{t('Stop code')}</button>
          <button type="button" className="link" onClick={() => setAsking(false)}>{t('Cancel')}</button>
        </form>
      )}
      {stepUp.prompt}
      <ErrorBox error={disable.error} />
    </li>
  );
}
