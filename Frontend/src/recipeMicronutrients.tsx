import { useId, useState } from 'react';
import { ESTIMATED_MICRONUTRIENTS, MicronutrientNeed, PlanDayMicronutrients, RecipeDetail } from './api/endpoints';
import { DeficiencyNote, NUTRIENT_NAMES, PotassiumNote } from './healthSummary';
import { num, t } from './i18n';
import { InfoButton, InfoPanel } from './info';

/** Units of the API (same as micronutrients.ts in the Backend). */
const UNITS: Record<(typeof ESTIMATED_MICRONUTRIENTS)[number], 'mg' | 'µg'> = {
  vitaminA: 'µg', vitaminC: 'mg', vitaminD: 'µg', vitaminE: 'mg', vitaminB6: 'mg', folate: 'µg',
  vitaminB12: 'µg', calcium: 'mg', iron: 'mg', magnesium: 'mg', zinc: 'mg', potassium: 'mg',
};

/**
 * Ch.102: how many dishes of a meal plan day have estimated vitamins and
 * minerals, and the sum of their estimates.
 * Ch.112 (user request): with the needs the plan was made for, each nutrient
 * is shown like a macro (amount, bar, need and upper limit). The amount is the
 * known part only (dishes without an estimate count as 0), so "below the need"
 * is never shown as a fault; only an amount over the upper limit is marked.
 */
export function DayMicronutrients({ day, needs }: { day: PlanDayMicronutrients; needs?: MicronutrientNeed[] | null }) {
  if (day.dishes === 0) return null;
  const sides = day.sideFoods ?? 0;
  const amount = (nutrient: MicronutrientNeed['nutrient']) => day.estimatedFromDishesWithEstimate[nutrient] ?? 0;
  const known = day.dishesWithEstimate !== 0 || sides !== 0;
  if (needs && needs.length > 0 && known) {
    const reached = needs.filter((n) => amount(n.nutrient) >= n.need).length;
    // Ch.145 (UI review): closed by default, as vitamins and minerals are a preference of the plan; an amount above
    // its upper limit opens it and is named in the summary, so a limit is never hidden.
    const over = needs.filter((n) => n.upperLimit !== null && amount(n.nutrient) > n.upperLimit).length;
    return (
      <details className="day-micronutrients small" data-day-micronutrients open={over > 0}>
        <summary>
          {t('Vitamins and minerals: {reached} of {all} reach your need', { reached, all: needs.length })}
          {over > 0 && <> <span className="warn">{t('{n} above the upper limit', { n: over })}</span></>}
        </summary>
        {/* Ch.115: one idea per line instead of one long paragraph. */}
        <ul className="note-list muted">
          <li>
            {sides !== 0
              ? t('Dishes with an estimate: {known}/{dishes}; side foods: {sides}.', {
                known: day.dishesWithEstimate, dishes: day.dishes, sides,
              })
              : t('Dishes with an estimate: {known}/{dishes}.', { known: day.dishesWithEstimate, dishes: day.dishes })}
            {' '}
            {t('Dishes without an estimate count as 0, so the day has more than shown.')}
          </li>
          <li>{t('Needs are for your sex and age.')}</li>
          <li>{t('Some limits count only retinol, synthetic forms or supplements. The amounts here are totals from food, so they are not compared with those limits.')}</li>
          <li>{t('Vitamins and minerals are a preference of the plan, not a target it must meet.')}</li>
          {/* Ch.118: no UL for potassium in the DRI tables; MedlinePlus advice for kidney problems. */}
          <PotassiumNote />
          <DeficiencyNote />
        </ul>
        <dl className="macros micronutrient-needs">
          {needs.map((n) => (
            <MicronutrientBar key={n.nutrient} need={n} value={amount(n.nutrient)} />
          ))}
        </dl>
      </details>
    );
  }
  return (
    <details className="day-micronutrients small" data-day-micronutrients>
      <summary>
        {sides !== 0
          ? t('Vitamins and minerals (dishes with an estimate: {known}/{dishes}; side foods: {sides})', {
            known: day.dishesWithEstimate, dishes: day.dishes, sides,
          })
          : t('Vitamins and minerals (dishes with an estimate: {known}/{dishes})', {
            known: day.dishesWithEstimate, dishes: day.dishes,
          })}
      </summary>
      {day.dishesWithEstimate === 0 && sides === 0 ? (
        <p className="muted">{t('No dish of this day has estimated vitamins and minerals.')}</p>
      ) : (
        <>
          <p className="muted">
            {sides !== 0
              ? t('Sum of the estimates of these dishes and the side foods, for the servings shown. Dishes without an estimate are not counted, so the day has more than this. Side foods are chosen to add what the dishes lack, but the plan is not checked against your needs.')
              : t('Sum of the estimates of these dishes only, for the servings shown. Dishes without an estimate are not counted, so the day has more than this. The plan is not checked against your needs.')}
          </p>
          <dl className="micronutrient-sum">
            {ESTIMATED_MICRONUTRIENTS.map((nutrient) => (
              <div key={nutrient} data-nutrient={nutrient}>
                <dt>{t(NUTRIENT_NAMES[nutrient])}</dt>
                <dd>{amountText(day.estimatedFromDishesWithEstimate[nutrient] ?? 0)} {UNITS[nutrient]}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </details>
  );
}

/**
 * Ch.101: vitamins and minerals per serving ESTIMATED from the ingredient lines
 * with USDA FoodData Central. Only recipes whose estimate reproduced the
 * nutrients Food.com publishes have them; always labelled as an estimate.
 */
export function EstimatedMicronutrients({ recipe }: { recipe: RecipeDetail }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const estimate = recipe.estimatedMicronutrients;
  if (!estimate) return null;
  return (
    <div data-estimated-micronutrients>
      <h2>{t('Vitamins and minerals (estimated)')}</h2>
      <p className="muted small">
        {t('Estimated per serving from the ingredient lines with USDA food data. Food.com does not publish these values.')}
        <InfoButton topic="recipe-micronutrients" open={open} controls={panelId} onToggle={() => setOpen(!open)} />
      </p>
      {open && <InfoPanel topic="recipe-micronutrients" id={panelId} onClose={() => setOpen(false)} />}
      <table className="table small">
        <thead>
          <tr><th scope="col">{t('Nutrient')}</th><th scope="col">{t('Per serving, estimated')}</th></tr>
        </thead>
        <tbody>
          {ESTIMATED_MICRONUTRIENTS.map((nutrient) => {
            const amount = estimate.perServing[nutrient];
            return (
              <tr key={nutrient} data-nutrient={nutrient}>
                <th scope="row">{t(NUTRIENT_NAMES[nutrient])}</th>
                <td>{amount === null ? t('Not known') : `${num(amount)} ${UNITS[nutrient]}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Ch.115: what a limit that covers only part of the intake counts, in a few
 * words (the profile's table keeps its own wording, healthSummary.tsx).
 */
const LIMIT_SCOPES: Record<'preformed_only' | 'synthetic_only' | 'supplements_only', string> = {
  preformed_only: 'Limit {limit} {unit} for retinol only',
  synthetic_only: 'Limit {limit} {unit} for synthetic forms only',
  supplements_only: 'Limit {limit} {unit} for supplements only',
};

/**
 * Ch.115: amounts of a day with about three significant digits (4,035 µg,
 * 26.7 mg, 9.22 µg), so the column does not mix 0, 1 and 2 decimals.
 */
export function amountText(value: number): string {
  const abs = Math.abs(value);
  return num(value, abs >= 100 ? 0 : abs >= 10 ? 1 : 2);
}

/**
 * Ch.114 (user request): the whole range under each bar, so the DRI table need
 * not be looked up. Ch.115: one short line for the need (with the upper limit
 * when it covers all food) and, below it, a limit that covers only part of the
 * intake or the absence of one; a partial limit is never compared with the amount.
 */
export function rangeText(need: MicronutrientNeed, unit: string): { need: string; limit: string | null } {
  const scope = need.upperLimitScope;
  const limit = need.scopedUpperLimit;
  if (need.upperLimit !== null && (scope === undefined || scope === 'total')) {
    return { need: t('Need {need}–{limit} {unit}', { need: num(need.need), limit: num(need.upperLimit), unit }), limit: null };
  }
  const from = t('Need at least {need} {unit}', { need: num(need.need), unit });
  if (scope && scope !== 'total' && typeof limit === 'number') {
    return { need: from, limit: t(LIMIT_SCOPES[scope], { limit: num(limit), unit }) };
  }
  return { need: from, limit: scope === null ? t('No upper limit set by the source') : null };
}

/**
 * Ch.112: one nutrient of a day against its need, drawn like MacroBar (MealPlansPage).
 * Ch.115: the shaded band runs from the need to the upper limit only when that
 * limit covers all food; otherwise from the need to the end of the bar (there
 * is no source for an end; before ch.115 it was drawn at 1.3 × the need).
 */
function MicronutrientBar({ need, value }: { need: MicronutrientNeed; value: number }) {
  const unit = UNITS[need.nutrient];
  const over = need.upperLimit !== null && value > need.upperLimit;
  const scale = need.upperLimit !== null
    ? Math.max(need.upperLimit * 1.05, value * 1.05)
    : Math.max(need.need * 1.5, value * 1.05);
  const pct = (x: number) => Math.min(100, (x / scale) * 100);
  const bandEnd = need.upperLimit !== null ? pct(need.upperLimit) : 100;
  const share = Math.round((value / need.need) * 100);
  const range = rangeText(need, unit);
  return (
    <div className={over ? 'macro out' : 'macro'} data-nutrient={need.nutrient}>
      <dt>{t(NUTRIENT_NAMES[need.nutrient])} <b>{amountText(value)} {unit}</b></dt>
      <dd>
        <div className="bar" aria-hidden="true">
          <span className="band" style={{ left: `${pct(need.need)}%`, width: `${bandEnd - pct(need.need)}%` }} />
          <span className="mark" style={{ left: `${pct(value)}%` }} />
        </div>
        <span className="status">
          {over
            ? t('Above the upper limit')
            : value >= need.need ? t('Need reached') : t('{share}% of the need', { share })}
        </span>
        <span className="range">{range.need}</span>
        {range.limit && <span className="range">{range.limit}</span>}
      </dd>
    </div>
  );
}
