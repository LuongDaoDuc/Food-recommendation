import { useState } from 'react';
import {
  ACTIVITY_LEVELS, CUISINES, DIETARY_FLAGS, GENDERS, GOALS, HealthInput, Preferences,
} from './api/endpoints';
import { ChipSelect, Field, FieldGroup, label, splitList } from './ui';

export const EMPTY_PREFERENCES: Required<Preferences> = {
  dietaryFlags: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], maxCookMinutes: null,
};

export const DEFAULT_HEALTH: HealthInput = {
  gender: 'female', age: 28, heightCm: 160, weightKg: 55, activityLevel: 'moderate', goal: 'maintain',
};

export function PreferencesFields({
  value, onChange,
}: { value: Required<Preferences>; onChange: (next: Required<Preferences>) => void }) {
  // Keep the raw text so typing a comma is not immediately normalised away.
  const [favorite, setFavorite] = useState(value.favoriteIngredients.join(', '));
  const [excluded, setExcluded] = useState(value.excludedIngredients.join(', '));
  return (
    <fieldset>
      <legend>Food preferences</legend>
      <FieldGroup label="Diet">
        <ChipSelect options={DIETARY_FLAGS} value={value.dietaryFlags}
          onChange={(dietaryFlags) => onChange({ ...value, dietaryFlags })} />
      </FieldGroup>
      <FieldGroup label="Favourite cuisines">
        <ChipSelect options={CUISINES} value={value.cuisines} onChange={(cuisines) => onChange({ ...value, cuisines })} />
        {value.cuisines.includes('mediterranean') && (
          <p className="muted small">
            Mediterranean includes Greek, Italian, Spanish, Turkish, Lebanese, Moroccan, Egyptian and Palestinian dishes.
            It is not the Mediterranean diet.
          </p>
        )}
      </FieldGroup>
      <Field label="Favourite ingredients (comma-separated)">
        <input value={favorite} placeholder="chicken, broccoli" onChange={(e) => {
          setFavorite(e.target.value);
          onChange({ ...value, favoriteIngredients: splitList(e.target.value) });
        }} />
      </Field>
      <Field label="Ingredients to avoid (allergies/dislikes)" hint="Removes every recipe with an ingredient containing this word, singular or plural (&quot;peanuts&quot; also removes peanut butter), except a few reviewed words that are not that ingredient, such as eggplant, nutmeg. Group words also remove common foods in the group: dairy, gluten, fish, shellfish, seafood, nuts, tree nuts, soy, meat, poultry. Other words do not: &quot;milk&quot; keeps cheese and &quot;egg&quot; keeps mayonnaise, so list those too. Recipes known to have missing ingredients are also removed, unless another dataset has their full list and it passed our checks. This is not an allergy-safety guarantee.">
        <input value={excluded} placeholder="peanut, shrimp" onChange={(e) => {
          setExcluded(e.target.value);
          onChange({ ...value, excludedIngredients: splitList(e.target.value) });
        }} />
      </Field>
      <Field label="Maximum cooking time (minutes)">
        <input type="number" min={5} max={1440} value={value.maxCookMinutes ?? ''}
          onChange={(e) => onChange({ ...value, maxCookMinutes: e.target.value === '' ? null : Number(e.target.value) })} />
      </Field>
    </fieldset>
  );
}

/**
 * A number the form cannot be sent without. Emptied, it stays empty (Number('')
 * would turn it into 0) and `required` stops the form; `value` keeps the last
 * number, so a button that is not type="submit" must call reportValidity()
 * before it uses `value`.
 */
export function RequiredNumberInput({ value, onChange, min, max, step }: {
  value: number; onChange: (next: number) => void; min: number; max: number; step?: number;
}) {
  const [empty, setEmpty] = useState(false);
  return (
    <input type="number" required min={min} max={max} step={step} value={empty ? '' : value}
      onChange={(e) => {
        setEmpty(e.target.value === '');
        if (e.target.value !== '') onChange(Number(e.target.value));
      }} />
  );
}

/** kcal/day added to TDEE for each goal; must match GOAL_ADJUSTMENTS in Backend nutrition.calculator.ts. */
export const GOAL_ADJUSTMENT_KCAL: Record<(typeof GOALS)[number], number> = {
  lose_weight: -500, lose_weight_mild: -250, maintain: 0, gain_weight_mild: 250, gain_weight: 500,
};

/** A day of a meal plan counts as on target within this share; must match DAILY_TOLERANCE in Backend meal-planner.ts. */
export const DAILY_CALORIE_TOLERANCE = 0.05;
const TOLERANCE_PCT = `±${Math.round(DAILY_CALORIE_TOLERANCE * 100)}%`;

/** "Lose weight (−500 kcal/day)", "Lose weight (mild, −250 kcal/day)", "Maintain weight (TDEE ±5%)". */
export function goalOptionText(goal: (typeof GOALS)[number]): string {
  const adj = GOAL_ADJUSTMENT_KCAL[goal];
  // No exact amount for maintain: plans can only come within the tolerance of TDEE.
  const amount = adj === 0 ? `TDEE ${TOLERANCE_PCT}` : `${adj > 0 ? '+' : '−'}${Math.abs(adj)} kcal/day`;
  const name = label(goal);
  const inner = name.match(/^(.*) \((.*)\)$/);
  return inner ? `${inner[1]} (${inner[2]}, ${amount})` : `${name} (${amount})`;
}

export interface DailyNeeds { tdeeKcal: number; targetDailyCalories: number; calorieFloorApplied: boolean }

export function HealthFields({ value, onChange, needs }: {
  value: HealthInput; onChange: (next: HealthInput) => void;
  /** Calculated by the API for the current values; shown under the goal for comparison. */
  needs?: DailyNeeds | null;
}) {
  const set = <K extends keyof HealthInput>(key: K, v: HealthInput[K]) => onChange({ ...value, [key]: v });
  return (
    <fieldset>
      <legend>Body metrics</legend>
      <div className="grid">
        <Field label="Gender">
          <select value={value.gender} onChange={(e) => set('gender', e.target.value)}>
            {GENDERS.map((g) => <option key={g} value={g}>{label(g)}</option>)}
          </select>
        </Field>
        <Field label="Age (18–45)">
          <RequiredNumberInput min={18} max={45} value={value.age} onChange={(v) => set('age', v)} />
        </Field>
        <Field label="Height (cm)">
          <RequiredNumberInput min={120} max={230} step={0.1} value={value.heightCm} onChange={(v) => set('heightCm', v)} />
        </Field>
        <Field label="Weight (kg)">
          <RequiredNumberInput min={30} max={300} step={0.1} value={value.weightKg} onChange={(v) => set('weightKg', v)} />
        </Field>
        <Field label="Activity level">
          <select value={value.activityLevel} onChange={(e) => set('activityLevel', e.target.value)}>
            {ACTIVITY_LEVELS.map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </select>
        </Field>
        <Field label="Goal" hint="Allowed goals depend on your BMI group (checked by the server).">
          <select value={value.goal} onChange={(e) => set('goal', e.target.value)}>
            {GOALS.map((g) => <option key={g} value={g}>{goalOptionText(g)}</option>)}
          </select>
        </Field>
      </div>
      {needs && (
        <p className="small" data-daily-needs>
          Calories you use per day (TDEE): <b>{needs.tdeeKcal} kcal</b>. Target with this goal:{' '}
          <b>{needs.targetDailyCalories} kcal/day</b>
          {needs.calorieFloorApplied ? ' (raised to the safe minimum)' : ''}. Meal plans aim for{' '}
          {Math.round(needs.targetDailyCalories * (1 - DAILY_CALORIE_TOLERANCE))}–
          {Math.round(needs.targetDailyCalories * (1 + DAILY_CALORIE_TOLERANCE))} kcal/day ({TOLERANCE_PCT}).
        </p>
      )}
    </fieldset>
  );
}

/** Drop empty preference fields so the request stays minimal. */
export function compactPreferences(p: Required<Preferences>): Preferences {
  const out: Preferences = {};
  if (p.dietaryFlags.length) out.dietaryFlags = p.dietaryFlags;
  if (p.cuisines.length) out.cuisines = p.cuisines;
  if (p.favoriteIngredients.length) out.favoriteIngredients = p.favoriteIngredients;
  if (p.excludedIngredients.length) out.excludedIngredients = p.excludedIngredients;
  if (p.maxCookMinutes !== null) out.maxCookMinutes = p.maxCookMinutes;
  return out;
}
