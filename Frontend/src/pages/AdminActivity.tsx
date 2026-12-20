import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { adminApi, type ActivityDay, type ActivityOverview } from '../api/endpoints';
import { locale, num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { download } from '../planExport';
import { ErrorBox } from '../ui';
import { AdminSubNav } from './AdminMoneyNav';

type Measure = Exclude<keyof ActivityDay, 'day'>;

export const RANGES = [7, 30, 90, 180] as const;

/** The five counts, in the order of the charts and of the table columns. */
export const MEASURES: Array<{ key: Measure; title: () => string; note: () => string }> = [
  { key: 'registrations', title: () => t('New accounts'), note: () => t('Accounts deleted since are not counted.') },
  { key: 'returningAccounts', title: () => t('Returning accounts'), note: () => t('Accounts from an earlier day that signed in with their password; staying signed in is not counted.') },
  { key: 'accountPlans', title: () => t('Account meal plans'), note: () => t('Plans deleted since are not counted.') },
  { key: 'guestSessions', title: () => t('New guest trials'), note: () => t('Counted per day only, never linked to a guest or an account.') },
  { key: 'guestPlans', title: () => t('Guest meal plans'), note: () => t('Counted per day only, never linked to a guest or an account.') },
];

/** "YYYY-MM-DD" as a short date in the page language; the day is already in the server's time zone. */
export function dayLabel(day: string, withYear = false): string {
  return new Intl.DateTimeFormat(locale('date'), {
    timeZone: 'UTC', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}),
  }).format(new Date(`${day}T00:00:00Z`));
}

/** The table as CSV: dates and whole numbers only, so no cell can be read as a formula. BOM for Excel. */
export function activityCsv(data: ActivityOverview): string {
  const head = [t('Day'), ...MEASURES.map((m) => m.title())].map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',');
  const rows = data.series.map((row) => [row.day, ...MEASURES.map((m) => String(row[m.key]))].join(','));
  return `\uFEFF${[head, ...rows].join('\r\n')}\r\n`;
}

const W = 320;
const H = 96;
const TOP = 6;

/** One count over the days: a bar per day on one shared baseline, hover synced across the charts. */
function DayBars({ series, measure, title, active, onActive }: {
  series: ActivityDay[]; measure: Measure; title: string; active: number | null; onActive: (index: number | null) => void;
}) {
  const values = series.map((row) => row[measure]);
  const max = Math.max(1, ...values);
  const step = W / series.length;
  // Bars keep a 2 px gap while there is room; with many days they touch.
  const gap = step >= 6 ? 2 : 0;
  const width = Math.max(1, step - gap);
  const round = width >= 8 ? 4 : 0;
  return (
    <svg
      className="activity-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
      aria-label={t('{title}: highest {max} in a day', { title, max: num(Math.max(...values)) })}
      onMouseLeave={() => onActive(null)}
    >
      <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="activity-base" />
      {values.map((value, index) => {
        const height = value === 0 ? 0 : Math.max(2, ((H - TOP) * value) / max);
        const x = index * step + gap / 2;
        return (
          <g key={series[index].day} onMouseEnter={() => onActive(index)}>
            <rect x={index * step} y={0} width={step} height={H} className="activity-hit" />
            {height > 0 && (
              <path
                className={active === index ? 'activity-bar is-active' : 'activity-bar'}
                d={barPath(x, H - height, width, height, Math.min(round, height))}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** A bar rounded only at its data end (the top); the baseline end stays square. */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  if (r <= 0) return `M${x},${y + h}V${y}H${x + w}V${y + h}Z`;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** Ch.135 (A6): what happened per day. The Backend counts guests without linking them to anyone. */
export function AdminActivityPage() {
  const [days, setDays] = useState<number>(30);
  const [active, setActive] = useState<number | null>(null);
  const activity = useQuery({
    queryKey: ['admin', 'activity', days],
    queryFn: () => adminApi.activity(days),
    placeholderData: keepPreviousData,
  });
  const data = activity.data;
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Activity over time')}</PageTitle>
      <AdminSubNav group="insights" />
      <ErrorBox error={activity.error} />
      <div className="activity-controls">
        <div className="segmented" role="group" aria-label={t('Days shown')}>
          {RANGES.map((range) => (
            <button
              key={range} type="button" aria-pressed={days === range}
              className={days === range ? 'is-on' : undefined}
              onClick={() => { setDays(range); setActive(null); }}
            >
              {t('{n} days', { n: range })}
            </button>
          ))}
        </div>
        <button
          type="button" disabled={!data}
          onClick={() => data && download(`activity_${data.from}_${data.to}.csv`, activityCsv(data), 'text/csv;charset=utf-8')}
        >
          {t('Download table (CSV)')}
        </button>
      </div>
      {activity.isLoading && <p className="muted">{t('Loading…')}</p>}
      {data && (
        <>
          <p className="muted small" data-activity-notes>
            {t('{from} to {to}, days in the {zone} time zone.', { from: dayLabel(data.from, true), to: dayLabel(data.to, true), zone: data.timeZone })}
            {' '}
            {data.guestCountsSince
              ? t('Guests are counted from {day}.', { day: dayLabel(data.guestCountsSince, true) })
              : t('No guest has been counted yet; guests are counted from the day this version went live.')}
            {' '}
            {t('Sign-ins are kept for {n} days.', { n: data.loginHistoryDays })}
          </p>
          <div className="activity-grid">
            {MEASURES.map((measure) => {
              const total = data.series.reduce((sum, row) => sum + row[measure.key], 0);
              const hovered = active === null ? null : data.series[active];
              const title = measure.title();
              return (
                <div className="card activity-card" key={measure.key} data-activity={measure.key}>
                  <h2>{title}</h2>
                  <p className="activity-total">
                    <strong>{num(total)}</strong>{' '}
                    <span className="muted small">{t('in {n} days', { n: data.series.length })}</span>
                  </p>
                  <p className="muted small activity-readout" aria-live="polite">
                    {hovered ? `${dayLabel(hovered.day)}: ${num(hovered[measure.key])}` : '\u00A0'}
                  </p>
                  <DayBars series={data.series} measure={measure.key} title={title} active={active} onActive={setActive} />
                  <p className="activity-axis muted small"><span>{dayLabel(data.from)}</span><span>{dayLabel(data.to)}</span></p>
                  <p className="muted small">{measure.note()}</p>
                </div>
              );
            })}
          </div>
          <details className="card">
            <summary>{t('Show as a table')}</summary>
            <div className="table-wrap">
              <table className="table small" data-activity-table>
                <thead><tr><th>{t('Day')}</th>{MEASURES.map((m) => <th key={m.key}>{m.title()}</th>)}</tr></thead>
                <tbody>
                  {[...data.series].reverse().map((row) => (
                    <tr key={row.day}><td>{dayLabel(row.day, true)}</td>{MEASURES.map((m) => <td key={m.key}>{num(row[m.key])}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
