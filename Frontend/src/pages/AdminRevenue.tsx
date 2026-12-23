import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  adminApi, type PaymentStatus, type RevenueOverview, type RevenueOverviewDay,
} from '../api/endpoints';
import { locale, num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { AdminBack, AdminMoneyNav } from './AdminMoneyNav';
import { download, type Sheet, workbook } from '../planExport';
import { PAYMENT_STATUS_TEXT, PLAN_NAME, vnd } from '../premium';
import { ErrorBox } from '../ui';
import { dayLabel } from './AdminActivity';

export const REVENUE_RANGES = [7, 30, 90, 365] as const;

export type Grouping = 'day' | 'week' | 'month';
/** Up to a month: one bar a day; up to 4 months: a week; a year: a month. */
export const groupingFor = (days: number): Grouping => (days <= 31 ? 'day' : days <= 120 ? 'week' : 'month');

export interface Bucket {
  from: string; to: string; premiumPaidVnd: number; premiumRefundedVnd: number; premiumNetVnd: number; payments: number;
  sponsorClicks: number; commissionVnd: number; totalVnd: number;
}

function sum(days: RevenueOverviewDay[]): Bucket {
  const add = (key: keyof Omit<RevenueOverviewDay, 'day'>) => days.reduce((n, d) => n + d[key], 0);
  return {
    from: days[0].day, to: days[days.length - 1].day, premiumPaidVnd: add('premiumPaidVnd'), premiumRefundedVnd: add('premiumRefundedVnd'),
    premiumNetVnd: add('premiumNetVnd'), payments: add('payments'), sponsorClicks: add('sponsorClicks'),
    commissionVnd: add('commissionVnd'), totalVnd: add('totalVnd'),
  };
}

/** Weeks end on the last day shown (the first one may be shorter); months are calendar months. */
export function buckets(days: RevenueOverviewDay[], grouping: Grouping): Bucket[] {
  if (days.length === 0) return [];
  if (grouping === 'day') return days.map((d) => sum([d]));
  if (grouping === 'week') {
    const out: Bucket[] = [];
    for (let end = days.length; end > 0; end -= 7) out.unshift(sum(days.slice(Math.max(0, end - 7), end)));
    return out;
  }
  const months = new Map<string, RevenueOverviewDay[]>();
  for (const d of days) months.set(d.day.slice(0, 7), [...(months.get(d.day.slice(0, 7)) ?? []), d]);
  return [...months.values()].map(sum);
}

export function bucketLabel(bucket: Bucket, grouping: Grouping): string {
  if (grouping === 'day') return dayLabel(bucket.from, true);
  if (grouping === 'week') return `${dayLabel(bucket.from)} – ${dayLabel(bucket.to, true)}`;
  return new Intl.DateTimeFormat(locale('date'), { timeZone: 'UTC', month: 'long', year: 'numeric' })
    .format(new Date(`${bucket.from}T00:00:00Z`));
}

/** "2026-12-20 17:05" in the server's time zone (the days are counted there too). */
function localTime(iso: string | null, timeZone: string): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(iso));
}

/** The workbook: summary, by day, by plan, by campaign, and the payments (no account, no email). */
export function revenueSheets(data: RevenueOverview): Sheet[] {
  const p = data.premium;
  const summary: Sheet = {
    name: t('Summary'), header: [t('Item'), t('Value')], widths: [44, 22],
    rows: [
      [t('From'), data.from], [t('To'), data.to], [t('Time zone'), data.timeZone],
      [t('Subscription fees paid (VND)'), p.paidVnd], [t('Subscription fees refunded (VND)'), p.refundedVnd], [t('Subscription revenue (VND)'), p.netVnd],
      [t('Discounts given (VND)'), p.discountVnd], [t('Payments paid'), p.paidCount], [t('Payments refunded'), p.refundedCount],
      [t('Sponsored product views'), data.sponsorViews], [t('Sponsored product clicks'), data.sponsorClicks],
      [t('Estimated sponsor commission (VND)'), data.commissionVnd],
      [t('Subscription revenue + estimated commission (VND)'), data.totalVnd],
      [t('Note'), p.sandbox ? t('VNPay test environment: these amounts are not real money.') : null],
      [t('Note'), t('The commission is an estimate: clicks times the rate each campaign has now; no money moves.')],
    ],
  };
  const byDay: Sheet = {
    name: t('By day'), widths: [12, 16, 16, 16, 10, 10, 18, 18],
    header: [t('Day'), t('Subscription fees paid (VND)'), t('Subscription fees refunded (VND)'), t('Subscription revenue (VND)'), t('Payments'),
      t('Clicks'), t('Estimated commission (VND)'), t('Total (VND)')],
    rows: data.days.map((d) => [d.day, d.premiumPaidVnd, d.premiumRefundedVnd, d.premiumNetVnd, d.payments, d.sponsorClicks, d.commissionVnd, d.totalVnd]),
  };
  const byPlan: Sheet = {
    name: t('By plan'), header: [t('Service plan'), t('Payments'), t('Paid (VND)')], widths: [24, 10, 16],
    rows: p.byPlan.map((row) => [t(PLAN_NAME[row.planCode]), row.payments, row.paidVnd]),
  };
  const campaigns: Sheet = {
    name: t('Campaigns'), widths: [30, 26, 16, 10, 10, 20],
    header: [t('Campaign'), t('Sponsor'), t('Rate per click (VND)'), t('Views'), t('Clicks'), t('Estimated commission (VND)')],
    rows: data.campaigns.map((c) => [c.campaignName, c.sponsorName, c.clickRateVnd, c.views, c.clicks, c.commissionVnd]),
  };
  const payments: Sheet = {
    name: t('Payments'), widths: [22, 22, 14, 16, 10, 14, 16, 18, 18, 16],
    header: [t('Transaction reference'), t('Service plan'), t('Status'), t('List price (VND)'), t('Discount (%)'), t('Discount code'),
      t('Amount (VND)'), t('Paid at'), t('Refunded at'), t('Refunded (VND)')],
    rows: data.transactions.map((x) => [
      x.txnRef, t(PLAN_NAME[x.planCode]), t(PAYMENT_STATUS_TEXT[x.status as PaymentStatus] ?? x.status), x.listPriceVnd,
      x.discountPercent, x.discountCode, x.amountVnd, localTime(x.paidAt, data.timeZone), localTime(x.refundedAt, data.timeZone),
      x.refundAmountVnd,
    ]),
  };
  return [summary, byDay, byPlan, campaigns, payments];
}

/** What the Excel file holds besides the tables on the page. */
function exportNote(data: RevenueOverview): string {
  if (data.transactionCount > data.transactions.length) {
    return t('The Excel file lists the first {n} of {total} payments of the period.', { n: num(data.transactions.length), total: num(data.transactionCount) });
  }
  return t('The Excel file also lists the {n} payments of the period, without the accounts.', { n: num(data.transactionCount) });
}

export const revenueFileName = (data: RevenueOverview) => `revenue_${data.from}_${data.to}.xlsx`;

const W = 640;
const H = 180;
const PAD = 6;

/**
 * One bar per period on its own zero line. Ch.148 (round 3): subscription revenue and the estimated commission are drawn
 * as two charts with their own scale (the commission was too small to see beside the fees), each with its top value.
 */
function RevenueBars({ rows, series, active, onActive, label }: {
  rows: Bucket[]; series: 'premium' | 'commission'; active: number | null; onActive: (index: number | null) => void; label: string;
}) {
  const value = (r: Bucket) => (series === 'premium' ? r.premiumNetVnd : r.commissionVnd);
  const values = rows.map(value);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = Math.max(1, max - min);
  const y = (v: number) => PAD + ((max - v) * (H - 2 * PAD)) / span;
  const zero = y(0);
  const step = W / Math.max(1, rows.length);
  const gap = step >= 8 ? Math.min(6, step * 0.25) : 0;
  const bar = Math.max(1, step - gap);
  return (
    <figure className="revenue-figure" data-series={series}>
      <figcaption className="revenue-scale small">
        <span><i className={`revenue-key-${series}`} aria-hidden="true" />{series === 'premium' ? t('Subscription revenue') : t('Estimated sponsor commission')}</span>
        <span className="muted">{t('Top of scale {amount}', { amount: vnd(max) })}{min < 0 ? `, ${t('lowest {amount}', { amount: vnd(min) })}` : ''}</span>
      </figcaption>
      <svg className="revenue-chart" data-series={series} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}
        onMouseLeave={() => onActive(null)}>
        <line className="revenue-top" x1={0} x2={W} y1={y(max)} y2={y(max)} />
        {rows.map((r, i) => {
          const x = i * step + gap / 2;
          const v = value(r);
          const on = active === i ? ' is-active' : '';
          return (
            <g key={r.from} onMouseEnter={() => onActive(i)}>
              <rect className="activity-hit" x={i * step} y={0} width={step} height={H} />
              {v !== 0 && <rect className={`revenue-bar-${series}${on}`} x={x} y={Math.min(y(v), zero)} width={bar}
                height={Math.max(1.5, Math.abs(y(v) - zero))} />}
            </g>
          );
        })}
        <line className="activity-base" x1={0} x2={W} y1={zero} y2={zero} />
      </svg>
    </figure>
  );
}

/** Ch.143: Premium (VNPay sandbox) and the estimated sponsor commission together, as a chart, tables and an Excel file. */
export function AdminRevenuePage() {
  const [days, setDays] = useState<number>(30);
  const [active, setActive] = useState<number | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'revenue-overview', days], queryFn: () => adminApi.revenueOverview(days), placeholderData: keepPreviousData,
  });
  const data = query.data;
  const grouping = groupingFor(days);
  const rows = data ? buckets(data.days, grouping) : [];
  const hovered = active === null ? null : rows[active];
  const groupText = { day: t('One pair of bars per day.'), week: t('One pair of bars per week.'), month: t('One pair of bars per month.') }[grouping];
  return (
    <section>
      <AdminBack />
      <PageTitle>{t('Revenue')}</PageTitle>
      <AdminMoneyNav />
      <p className="muted">{t('Revenue from subscription fees and the estimated commission from sponsored products, together.')}</p>
      <ErrorBox error={query.error} />
      <div className="activity-controls">
        <div className="segmented" role="group" aria-label={t('Days shown')}>
          {REVENUE_RANGES.map((range) => (
            <button key={range} type="button" aria-pressed={days === range} className={days === range ? 'is-on' : undefined}
              onClick={() => { setDays(range); setActive(null); }}>
              {t('{n} days', { n: range })}
            </button>
          ))}
        </div>
        <button type="button" disabled={!data} data-revenue-export
          onClick={() => data && download(revenueFileName(data), workbook(revenueSheets(data)),
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}>
          {t('Download Excel')}
        </button>
      </div>
      {query.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {data && (
        <>
          <div className="revenue-totals" data-revenue-totals>
            <div className="card">
              <h2>{t('Subscription revenue')}</h2>
              <p className="activity-total"><strong>{vnd(data.premium.netVnd)}</strong></p>
              <p className="muted small">
                {t('Paid {paid}, refunded {refunded}.', { paid: vnd(data.premium.paidVnd), refunded: vnd(data.premium.refundedVnd) })}
              </p>
            </div>
            <div className="card">
              <h2>{t('Estimated sponsor commission')}</h2>
              <p className="activity-total"><strong>{vnd(data.commissionVnd)}</strong></p>
              <p className="muted small">{t('{clicks} clicks, {views} views.', { clicks: num(data.sponsorClicks), views: num(data.sponsorViews) })}</p>
            </div>
            <div className="card">
              <h2>{t('Together')}</h2>
              <p className="activity-total"><strong>{vnd(data.totalVnd)}</strong></p>
              <p className="muted small">{t('{n} payments paid in the period.', { n: num(data.premium.paidCount) })}</p>
            </div>
          </div>
          <div className="card activity-card">
            <h2>{t('Over time')}</h2>
            <p className="muted small activity-readout" aria-live="polite" data-revenue-readout>
              {hovered
                ? t('{period}: subscription revenue {premium}, commission {commission}, together {total}.', {
                  period: bucketLabel(hovered, grouping), premium: vnd(hovered.premiumNetVnd),
                  commission: vnd(hovered.commissionVnd), total: vnd(hovered.totalVnd),
                })
                : '\u00A0'}
            </p>
            <RevenueBars rows={rows} series="premium" active={active} onActive={setActive}
              label={t('Subscription revenue from {from} to {to}', { from: dayLabel(data.from, true), to: dayLabel(data.to, true) })} />
            <RevenueBars rows={rows} series="commission" active={active} onActive={setActive}
              label={t('Estimated sponsor commission from {from} to {to}', { from: dayLabel(data.from, true), to: dayLabel(data.to, true) })} />
            <p className="activity-axis muted small"><span>{dayLabel(data.from)}</span><span>{dayLabel(data.to)}</span></p>
            <p className="muted small">
              {groupText}{' '}
              {t('{from} to {to}, days in the {zone} time zone.', { from: dayLabel(data.from, true), to: dayLabel(data.to, true), zone: data.timeZone })}
            </p>
          </div>
          {data.premium.sandbox && <p className="muted small">{t('VNPay test environment: these amounts are not real money.')}</p>}
          <p className="muted small">{t('The commission is an estimate: clicks times the rate each campaign has now; no money moves.')}</p>
          <details className="card">
            <summary>{t('Show as a table')}</summary>
            <div className="table-wrap">
              <table className="table small" data-revenue-table>
                <thead>
                  <tr>
                    <th scope="col">{t('Period')}</th><th scope="col">{t('Subscription revenue')}</th><th scope="col">{t('Payments')}</th>
                    <th scope="col">{t('Clicks')}</th><th scope="col">{t('Commission')}</th><th scope="col">{t('Together')}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...rows].reverse().map((r) => (
                    <tr key={r.from}>
                      <td>{bucketLabel(r, grouping)}</td><td>{vnd(r.premiumNetVnd)}</td><td>{num(r.payments)}</td>
                      <td>{num(r.sponsorClicks)}</td><td>{vnd(r.commissionVnd)}</td><td>{vnd(r.totalVnd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <h2>{t('Sponsor campaigns')}</h2>
          {data.campaigns.length === 0
            ? <p className="muted">{t('No views or clicks on sponsored products in this period.')}</p>
            : (
              <div className="table-wrap">
                <table className="table small" data-revenue-campaigns>
                  <thead>
                    <tr>
                      <th scope="col">{t('Campaign')}</th><th scope="col">{t('Sponsor')}</th><th scope="col">{t('Rate per click')}</th>
                      <th scope="col">{t('Views')}</th><th scope="col">{t('Clicks')}</th><th scope="col">{t('Commission')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.campaigns.map((c) => (
                      <tr key={c.campaignId}>
                        <td>{c.campaignName}</td><td>{c.sponsorName}</td><td>{vnd(c.clickRateVnd)}</td>
                        <td>{num(c.views)}</td><td>{num(c.clicks)}</td><td>{vnd(c.commissionVnd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          <p className="muted small">
            {exportNote(data)}{' '}<Link to="/admin/plans">{t('Payments and refunds are on Plans and prices.')}</Link>
          </p>
        </>
      )}
    </section>
  );
}
