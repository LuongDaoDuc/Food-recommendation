import { ReactNode, useId } from 'react';
import { errorText } from './errors';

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
  // roles / status
  user: 'User', admin: 'Admin', active_status: 'Active', disabled: 'Disabled', locked: 'Locked', unverified: 'Unverified',
};

export const label = (key: string | null | undefined): string => (key ? LABELS[key] ?? key : '—');

/** "1.5 servings" */
export const servingsText = (servings: number): string => `${servings} serving${servings === 1 ? '' : 's'}`;

export { errorText } from './errors';

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="error" role="alert">{errorText(error)}</p>;
}

export function Field({ label: text, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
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

export const kcal = (value: number | null | undefined): string =>
  value === null || value === undefined ? '—' : `${Math.round(value)} kcal`;

export const dateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('en-GB') : '—';
