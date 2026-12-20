import { useEffect, useRef, useState } from 'react';
import {
  ACTIVITY_LEVELS, CUISINES, DIETARY_FLAGS, GENDERS, GOALS, HealthDraft, Preferences,
} from './api/endpoints';
import { BloodTypeField } from './bloodType';
import { ConditionsField } from './conditions';
import { bmiGroup, bmiOf, isGoalAllowed } from './bmiGoals';
import { locale, num, t } from './i18n';
import { InfoToggle } from './info';
import { ChipSelect, Field, FieldGroup, label, splitList } from './ui';

export const EMPTY_PREFERENCES: Required<Preferences> = {
  dietaryFlags: [], cuisines: [], favoriteIngredients: [], excludedIngredients: [], maxCookMinutes: null,
  bloodType: null,
};

/** Ch.148: no example body; only activity and goal have a starting choice. */
export const DEFAULT_HEALTH: HealthDraft = {
  gender: '', age: null, heightCm: null, weightKg: null, activityLevel: 'moderate', goal: 'maintain',
  conditions: [],
};

const EXCLUDED_SHORT = 'Removes recipes whose ingredients contain these words. This is not an allergy-safety guarantee.';
const EXCLUDED_HINT = 'Removes every recipe with an ingredient containing this word, singular or plural ("peanuts" also removes peanut butter), except a few reviewed words that are not that ingredient, such as eggplant, nutmeg. Group words also remove common foods in the group: dairy, gluten, fish, shellfish, seafood, nuts, tree nuts, soy, meat, poultry. Other words do not: "milk" keeps cheese and "egg" keeps mayonnaise, so list those too. Recipes known to have missing ingredients are also removed, unless another dataset has their full list and it passed our checks. This is not an allergy-safety guarantee.';

export function PreferencesFields({
  value, onChange, forPlans = true,
}: {
  value: Required<Preferences>; onChange: (next: Required<Preferences>) => void;
  /** Ch.122: the blood type list is only used by meal plans, so it is left out of other forms. */
  forPlans?: boolean;
}) {
  // Keep the raw text so typing a comma is not immediately normalised away.
  const [favorite, setFavorite] = useState(value.favoriteIngredients.join(', '));
  const [excluded, setExcluded] = useState(value.excludedIngredients.join(', '));
  return (
    <>
    {/* Ch.127: a section of its own, before the long list; people did not find it as its last field. */}
    {forPlans && (
      <fieldset>
        <legend>{t('Blood type')}</legend>
        <BloodTypeField value={value.bloodType} onChange={(bloodType) => onChange({ ...value, bloodType })} />
      </fieldset>
    )}
    <fieldset>
      <legend>{t('Food preferences')}</legend>
      <FieldGroup label={t('Diet')}>
        <ChipSelect options={DIETARY_FLAGS} value={value.dietaryFlags}
          onChange={(dietaryFlags) => onChange({ ...value, dietaryFlags })} />
      </FieldGroup>
      <FieldGroup label={t('Favourite cuisines')}>
        <ChipSelect options={CUISINES} value={value.cuisines} onChange={(cuisines) => onChange({ ...value, cuisines })} />
        {value.cuisines.includes('mediterranean') && (
          <p className="muted small">
            {t('Mediterranean includes Greek, Italian, Spanish, Turkish, Lebanese, Moroccan, Egyptian and Palestinian dishes. It is not the Mediterranean diet.')}
          </p>
        )}
      </FieldGroup>
      <Field label={t('Favourite ingredients (comma-separated)')}>
        <input value={favorite} placeholder="chicken, broccoli" onChange={(e) => {
          setFavorite(e.target.value);
          onChange({ ...value, favoriteIngredients: splitList(e.target.value) });
        }} />
      </Field>
      <Field label={t('Ingredients to avoid (allergies/dislikes)')} hint={t(EXCLUDED_SHORT)}>
        <input value={excluded} placeholder="peanut, shrimp" onChange={(e) => {
          setExcluded(e.target.value);
          onChange({ ...value, excludedIngredients: splitList(e.target.value) });
        }} />
      </Field>
      {/* The full rule stays one click away (it matters for allergies), not a paragraph under the field. */}
      <details className="hint-details">
        <summary>{t('How ingredients are matched')}</summary>
        <p className="small">{t(EXCLUDED_HINT)}</p>
      </details>
      <Field label={t('Maximum cooking time (minutes)')}>
        <input type="number" min={5} max={1440} value={value.maxCookMinutes ?? ''}
          onChange={(e) => onChange({ ...value, maxCookMinutes: e.target.value === '' ? null : Number(e.target.value) })} />
      </Field>
    </fieldset>
    </>
  );
}

/**
 * A number the form cannot be sent without. Emptied, it stays empty (Number('')
 * would turn it into 0) and `required` stops the form; `value` keeps the last
 * number, so a button that is not type="submit" must call reportValidity()
 * before it uses `value`.
 */
export function RequiredNumberInput({ value, onChange, min, max, step, placeholder }: {
  /** null: nothing typed yet (ch.148). */
  value: number | null; onChange: (next: number) => void; min: number; max: number; step?: number;
  placeholder?: string;
}) {
  const [empty, setEmpty] = useState(false);
  return (
    <input type="number" required min={min} max={max} step={step} value={empty || value === null ? '' : value}
      placeholder={placeholder} inputMode="decimal"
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

/** "Lose weight (−500 kcal/day)", "Lose weight (mild, −250 kcal/day)", "Maintain weight (what you use ±5%)" (ch.148: no "TDEE" in the list). */
export function goalOptionText(goal: (typeof GOALS)[number]): string {
  const adj = GOAL_ADJUSTMENT_KCAL[goal];
  // No exact amount for maintain: plans can only come within the tolerance of TDEE.
  const amount = adj === 0 ? t('what you use {pct}', { pct: TOLERANCE_PCT }) : `${adj > 0 ? '+' : '−'}${Math.abs(adj)} ${t('kcal/day')}`;
  const name = label(goal);
  const inner = name.match(/^(.*) \((.*)\)$/);
  return inner ? `${inner[1]} (${inner[2]}, ${amount})` : `${name} (${amount})`;
}

export interface DailyNeeds { tdeeKcal: number; targetDailyCalories: number; calorieFloorApplied: boolean }

export function HealthFields({ value, onChange, needs }: {
  value: HealthDraft; onChange: (next: HealthDraft) => void;
  /** Calculated by the API for the current values; shown under the goal for comparison. */
  needs?: DailyNeeds | null;
}) {
  const set = <K extends keyof HealthDraft>(key: K, v: HealthDraft[K]) => onChange({ ...value, [key]: v });
  const bmi = value.heightCm === null || value.weightKg === null ? null : bmiOf(value.heightCm, value.weightKg);
  const group = bmi === null ? null : bmiGroup(bmi);
  const allowed = (goal: string) => group === null || isGoalAllowed(goal, group);
  const goalBlocked = !allowed(value.goal);
  const goalRef = useRef<HTMLSelectElement>(null);
  // A goal that no longer fits (height or weight changed after it was chosen) stops the form.
  useEffect(() => {
    goalRef.current?.setCustomValidity(goalBlocked ? t('This goal is not available for your BMI. Choose another goal.') : '');
  }, [goalBlocked]);
  return (
    <fieldset>
      <legend>{t('Body metrics')}</legend>
      <div className="grid">
        <Field label={t('Gender')}>
          <select required value={value.gender} onChange={(e) => set('gender', e.target.value)}>
            {value.gender === '' && <option value="" disabled>{t('Choose…')}</option>}
            {GENDERS.map((g) => <option key={g} value={g}>{label(g)}</option>)}
          </select>
        </Field>
        <Field label={t('Age (18–45)')}>
          <RequiredNumberInput min={18} max={45} value={value.age} placeholder={t('e.g. {n}', { n: 30 })} onChange={(v) => set('age', v)} />
        </Field>
        {/* ch.114 (user request): the allowed range is in the label, as for the age; the API refuses others. */}
        <Field label={t('Height (cm, 120–230)')}>
          <RequiredNumberInput min={120} max={230} step={0.1} value={value.heightCm} placeholder={t('e.g. {n}', { n: 165 })} onChange={(v) => set('heightCm', v)} />
        </Field>
        <Field label={t('Weight (kg, 30–300)')}>
          <RequiredNumberInput min={30} max={300} step={0.1} value={value.weightKg} placeholder={t('e.g. {n}', { n: 60 })} onChange={(v) => set('weightKg', v)} />
        </Field>
        <Field label={t('Activity level')} wide>
          <select value={value.activityLevel} onChange={(e) => set('activityLevel', e.target.value)}>
            {ACTIVITY_LEVELS.map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </select>
        </Field>
        <Field label={t('Goal')} wide hint={t('Goals that do not suit your BMI are greyed out.')}>
          <select ref={goalRef} value={value.goal} aria-invalid={goalBlocked || undefined}
            onChange={(e) => set('goal', e.target.value)}>
            {GOALS.map((g) => (
              <option key={g} value={g} disabled={!allowed(g)}>
                {allowed(g) ? goalOptionText(g) : t('{goal} (not available for your BMI)', { goal: goalOptionText(g) })}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {bmi !== null && group === 'Underweight' && <UnderweightWarning bmi={bmi} />}
      {goalBlocked && (
        <p className="error small" role="alert" data-goal-blocked>
          {t('“{goal}” is not available for your BMI. Choose another goal to continue.', { goal: label(value.goal) })}
        </p>
      )}
      {needs && (
        <p className="small" data-daily-needs>
          {t('Calories you use per day (TDEE):')} <b>{num(needs.tdeeKcal)} kcal</b>. {t('Target with this goal:')}{' '}
          <b>{num(needs.targetDailyCalories)} {t('kcal/day')}</b>
          {needs.calorieFloorApplied ? ` ${t('(raised to the safe minimum)')}` : ''}. {t('Meal plans aim for')}{' '}
          {num(Math.round(needs.targetDailyCalories * (1 - DAILY_CALORIE_TOLERANCE)))}–
          {num(Math.round(needs.targetDailyCalories * (1 + DAILY_CALORIE_TOLERANCE)))} {t('kcal/day')} ({TOLERANCE_PCT}).
        </p>
      )}
      {/* Ch.122. */}
      <ConditionsField value={value.conditions ?? []} potassiumLimitMg={value.potassiumLimitMg}
        onPotassiumLimit={(potassiumLimitMg) => set('potassiumLimitMg', potassiumLimitMg)}
        onChange={(conditions) => onChange({
          ...value, conditions,
          // The amount goes away with its tick.
          potassiumLimitMg: conditions.includes('ckd_limit_potassium') ? value.potassiumLimitMg ?? null : null,
        })} />
      {/* Outside the <label>s: a button inside one would take its clicks. */}
      <div className="info-row">
        <InfoToggle topic="tdee" label={t('Activity levels')} />
        <InfoToggle topic="target" label={t('Goals and calorie target')} />
      </div>
    </fieldset>
  );
}

/** WHO: BMI < 16 is severe thinness. */
const SEVERE_THINNESS_BMI = 16;

/** Shown while the typed height and weight give BMI < 18.5 (WHO underweight). */
function UnderweightWarning({ bmi }: { bmi: number }) {
  const shown = bmi.toLocaleString(locale(), { maximumFractionDigits: 1 });
  return (
    <div className="callout warn" role="alert" data-underweight-warning>
      <p>
        <b>{t('Your BMI is {bmi}, below 18.5 (underweight).', { bmi: shown })}</b>{' '}
        {t('Weight-loss goals are turned off: losing more weight could harm your health.')}
      </p>
      <p>
        {bmi < SEVERE_THINNESS_BMI
          ? t('A BMI below 16 is severe thinness. Please see a doctor soon, before you change how you eat.')
          : t('Please see a doctor or a registered dietitian for advice before you change how you eat.')}
      </p>
      <p className="small">{t('This app gives general guidance only and does not replace medical advice.')}</p>
    </div>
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
  if (p.bloodType !== null) out.bloodType = p.bloodType;
  return out;
}
