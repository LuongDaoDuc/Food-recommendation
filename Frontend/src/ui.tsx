import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { errorText } from './errors';
import { locale, num, t } from './i18n';

export const LABELS: Record<string, string> = {
  // dietary flags
  vegetarian: 'Vegetarian', vegan: 'Vegan', gluten_free: 'Gluten-free', dairy_free: 'Dairy-free', nut_free: 'Nut-free',
  // meal slots
  breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack',
  // categories
  appetizer: 'Appetizer', main_dish: 'Main dish', side_dish: 'Side dish', dessert: 'Dessert', beverage: 'Beverage',
  salad: 'Salad', soup: 'Soup', bread: 'Bread', condiment: 'Condiment/sauce', other: 'Other',
  // health
  male: 'Male', female: 'Female',
  sedentary: 'Sedentary', light: 'Light (1–3 sessions/week)', moderate: 'Moderate (3–5 sessions/week)',
  active: 'Active (6–7 sessions/week)', very_active: 'Very active',
  lose_weight: 'Lose weight', lose_weight_mild: 'Lose weight (mild)', maintain: 'Maintain weight',
  gain_weight_mild: 'Gain weight (mild)', gain_weight: 'Gain weight',
  custom: 'Custom calories', // plans made before ch.84
  // health conditions (ch.122)
  hypertension: 'High blood pressure', high_blood_lipids: 'High blood lipids (cholesterol)',
  cardiovascular: 'Heart disease', type2_diabetes: 'Type 2 diabetes', iron_deficiency: 'Iron-deficiency anaemia',
  osteoporosis: 'Osteoporosis', lactose_intolerance: 'Lactose intolerance',
  chronic_kidney_disease: 'Chronic kidney disease', gout: 'Gout', fatty_liver: 'Fatty liver',
  reflux_gastritis: 'Acid reflux or gastritis', kidney_stones: 'Kidney stones',
  calcium_oxalate_stones: 'Calcium oxalate kidney stones', uric_acid_stones: 'Uric acid kidney stones',
  ckd_stage_1_2: 'Chronic kidney disease, stage 1–2',
  ckd_stage_3_5: 'Chronic kidney disease, stage 3–5',
  ckd_dialysis: 'Kidney disease on dialysis',
  ckd_limit_potassium: 'Kidney disease, less potassium', ckd_limit_phosphorus: 'Kidney disease, less phosphorus',
  // roles / status
  user: 'User', admin: 'Admin', active_status: 'Active', disabled: 'Disabled', locked: 'Locked', unverified: 'Unverified',
};

/**
 * English label of a code, in the current language (raw codes such as cuisines
 * are translated too). A code with no label and no translation is shown in
 * words: "middle_eastern" -> "Middle Eastern", never the raw code.
 */
export const label = (key: string | null | undefined): string => {
  if (!key) return '—';
  const text = LABELS[key] ?? key;
  const translated = t(text);
  return translated !== text || LABELS[key] || !/^[a-z]+(?:_[a-z]+)*$/.test(key)
    ? translated
    : key.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
};

/** "42–63 g"; a range whose ends are equal is one amount, "119 g". */
export const rangeText = (min: number, max: number, unit: string): string =>
  min === max ? `${num(min)} ${unit}` : `${num(min)}–${num(max)} ${unit}`;

/** "1.5 servings" */
export const servingsText = (servings: number): string =>
  t(servings === 1 ? '{n} serving' : '{n} servings', { n: servings.toLocaleString(locale()) });

export { errorText } from './errors';

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="error" role="alert">{errorText(error)}</p>;
}

export function Field({ label: text, children, hint, wide }: {
  label: string; children: ReactNode; hint?: string;
  /** Ch.115: two grid columns on wide screens, for a select with long options. */
  wide?: boolean;
}) {
  return (
    <label className={wide ? 'field wide' : 'field'}>
      <span>{text}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

/**
 * Like Field, for a group of controls (chips). A <label> would name and
 * activate only its first control, so the group is labelled with
 * role="group" + aria-labelledby instead.
 */
export function FieldGroup({ label: text, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  const id = useId();
  return (
    <div className="field" role="group" aria-labelledby={id}>
      <span id={id}>{text}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </div>
  );
}

/** Toggle buttons for a fixed vocabulary (dietary flags, cuisines). */
export function ChipSelect({
  options, value, onChange,
}: { options: readonly string[]; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="chips">
      {options.map((option) => {
        const on = value.includes(option);
        return (
          <button
            type="button"
            key={option}
            className={on ? 'chip on' : 'chip'}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== option) : [...value, option])}
          >
            {label(option)}
          </button>
        );
      })}
    </div>
  );
}

/** "chicken, broccoli" <-> ['chicken', 'broccoli'] */
export const splitList = (text: string): string[] =>
  [...new Set(text.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];

/** Ch.115: with the language's thousands separator (1,936 kcal / 1.936 kcal). */
export const kcal = (value: number | null | undefined): string =>
  value === null || value === undefined ? '—' : `${num(Math.round(value))} kcal`;

/**
 * Ch.115: a calendar date (YYYY-MM-DD from the API) in the current language,
 * "16 Dec 2026" or "16 thg 12, 2026"; read as UTC so it never shifts a day.
 * Anything else is shown as it is.
 */
export const dateText = (date: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(locale('date'), {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
};

/** Ch.148: a calendar date without the year ("20 Dec"), for rows of one plan. */
export const dayMonthText = (date: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(locale('date'), { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

/** Ch.124: the name of a meal plan, or its first day; `full` keeps the date next to a name. */
export const planTitle = (plan: { name?: string | null; startDate: string }, full = false): string => {
  const from = t('From {date}', { date: dateText(plan.startDate) });
  if (!plan.name) return from;
  return full ? `${plan.name} (${dateText(plan.startDate)})` : plan.name;
};

/** Today in the browser's time zone, as the API writes dates (YYYY-MM-DD). */
export const todayIso = (): string => {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

/** Ch.115: a signed percentage with a real minus sign: +1.2%, −0.1%, 0%. */
export const signedPct = (value: number): string =>
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${num(Math.abs(value), 1)}%`;

/** Ch.148: one style for every moment shown: "20 Dec 2026, 23:57" (no seconds). */
export const dateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString(locale('date'), {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }) : '—';

/** Ch.148: cooking time as people say it: "45 min", "1 h 30 min", "23 h". */
export const durationText = (minutes: number | null | undefined): string => {
  if (minutes === null || minutes === undefined) return '—';
  if (minutes < 60) return `${num(minutes)} ${t('min')}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 || h >= 10 ? `${num(Math.round(minutes / 60))} h` : `${num(h)} h ${num(m)} ${t('min')}`;
};

/** Ch.147: the day of a moment, without the time ("19 Jan 2027"), for the end of a Premium period. */
export const dayOfTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleDateString(locale('date'), { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

/**
 * Ch.148: a destructive button that asks in place ("Delete this meal plan?
 * Delete / Cancel") instead of the browser's confirm(). Focus moves to the
 * confirming button; Escape or Cancel goes back.
 */
export function ConfirmButton({ children, question, confirmLabel, onConfirm, disabled = false }: {
  children: ReactNode; question: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const yes = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (asking) yes.current?.focus();
    else if (back.current) { back.current = false; opener.current?.focus(); }
  }, [asking]);
  const cancel = () => { back.current = true; setAsking(false); };
  if (!asking) {
    return (
      <button ref={opener} type="button" className="link danger" disabled={disabled} onClick={() => setAsking(true)}>
        {children}
      </button>
    );
  }
  return (
    <span className="confirm-inline" role="group" aria-label={question}
      onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}>
      <span>{question}</span>
      <button ref={yes} type="button" className="link danger" onClick={() => { setAsking(false); onConfirm(); }}>
        {confirmLabel}
      </button>
      <button type="button" className="link" onClick={cancel}>{t('Cancel')}</button>
    </span>
  );
}

/**
 * Ch.148: on a long page (/methods, /conditions), a link back to its contents
 * once the contents are out of sight. `target` is the id of the contents nav.
 */
export function BackToContents({ target }: { target: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const nav = document.getElementById(target);
    if (!nav || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([entry]) => setShown(!entry.isIntersecting && entry.boundingClientRect.top < 0));
    watch.observe(nav);
    return () => watch.disconnect();
  }, [target]);
  if (!shown) return null;
  return (
    <a className="back-to-contents" href={`#${target}`} onClick={(e) => {
      e.preventDefault();
      const nav = document.getElementById(target);
      nav?.scrollIntoView();
      nav?.querySelector('a')?.focus();
    }}>{t('Back to contents')}</a>
  );
}
