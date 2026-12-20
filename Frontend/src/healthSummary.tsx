import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HealthDraft, HealthInput, HealthMetrics, isCompleteHealth, MicronutrientTargets, profileApi } from './api/endpoints';
import { CONDITIONS, namedConditions } from './conditions';
import { num, t } from './i18n';
import { InfoButton, InfoPanel } from './info';
import { SOURCES, TopicId, workedExamples } from './methods';
import { ErrorBox, kcal, label, rangeText } from './ui';

/**
 * Everything calculated from a person's body metrics, calories first. Each
 * number has an ⓘ button (ch.97) that opens how it is calculated below the
 * grid; with `input`, the panel also shows the formula with the person's numbers.
 */
export function MetricsView({ m, input }: { m: HealthMetrics; input?: HealthInput }) {
  const mt = m.macroTargets;
  const [open, setOpen] = useState<TopicId | null>(null);
  const panelId = useId();
  const worked = input ? workedExamples(input, m) : {};
  const info = (topic: TopicId) => (
    <InfoButton topic={topic} open={open === topic} controls={panelId}
      onToggle={() => setOpen(open === topic ? null : topic)} />
  );
  // Only the conditions that change a number here; the others are followed by the dishes or not at all.
  const adjusted = namedConditions(m.conditions ?? []).filter((condition) => CONDITIONS[condition]?.effect === 'targets');
  return (
    <>
      <div className="metrics">
        <div className="lead"><b>{t('Target')}{info('target')}</b> <span>{kcal(m.targetDailyCalories)}{t('/day')}</span>
          {m.calorieFloorApplied && <small>{t('Raised to the safe minimum')}</small>}</div>
        <div><b>{t('Protein')}{info('protein')}</b> <span>{rangeText(mt.proteinG.min, mt.proteinG.max, 'g')}</span></div>
        <div><b>{t('Fat')}{info('fat')}</b> <span>{rangeText(mt.fatG.min, mt.fatG.max, 'g')}</span></div>
        <div><b>{t('Carbohydrate')}{info('carbohydrate')}</b> <span>{rangeText(mt.carbohydrateG.min, mt.carbohydrateG.max, 'g')}</span></div>
        <div><b>{t('Saturated fat')}{info('saturated-fat')}</b> <span>≤ {num(mt.saturatedFatMaxG)} g</span></div>
        <div><b>{t('Sodium')}{info('sodium')}</b> <span>≤ {num(mt.sodiumMaxMg)} mg</span></div>
        {m.potassiumLimitMg != null && (
          <div data-potassium-limit><b>{t('Potassium')}</b> <span>≤ {num(m.potassiumLimitMg)} mg</span><small>{t('From your doctor')}</small></div>
        )}
        {/* Ch.98; fibre is a meal plan target since ch.99, sugar stays advice. Absent from an older Backend. */}
        {mt.fiberMinG !== undefined && (
          <div><b>{t('Fibre')}{info('fiber')}</b> <span>≥ {num(mt.fiberMinG)} g</span><small>{t('Meal plan target')}</small></div>
        )}
        {mt.sugarMaxG !== undefined && (
          <div><b>{t('Sugar')}{info('sugar')}</b> <span>&lt; {num(mt.sugarMaxG)} g</span><small>{t('Advice, not a plan target')}</small></div>
        )}
      </div>
      {/* How the target was worked out: smaller, so the plan targets above lead. */}
      <p className="metrics-caption">{t('Worked out from')}</p>
      <div className="metrics basis">
        <div><b>BMI{info('bmi')}</b> <span>{num(m.bmi)}</span><small>{t(m.bmiCategory)}</small></div>
        <div><b>{t('Body fat (estimated)')}{info('body-fat')}</b>{' '}
          <span>{m.bodyFatPercentage === null ? t('Not available') : `${num(m.bodyFatPercentage, 1)}%`}</span></div>
        <div><b>BMR{info('bmr')}</b> <span>{kcal(m.bmrKcal)}</span></div>
        <div><b>TDEE{info('tdee')}</b> <span>{kcal(m.tdeeKcal)}</span></div>
      </div>
      {open && <InfoPanel topic={open} id={panelId} worked={worked[open]} onClose={() => setOpen(null)} />}
      {/* Ch.122: the targets above already follow these. */}
      {adjusted.length > 0 && (
        <p className="small" data-metrics-conditions>
          {t('Adjusted for your health conditions where a guideline gives a number: {conditions}.', {
            conditions: adjusted.map((condition) => label(condition)).join(', '),
          })}
        </p>
      )}
      {m.weightProjection.warning && <p className="warn">{t(m.weightProjection.warning)}</p>}
      {/* Ch.100; absent from an older Backend. */}
      {m.micronutrientTargets && <MicronutrientView mt={m.micronutrientTargets} />}
    </>
  );
}

export const NUTRIENT_NAMES: Record<string, string> = {
  vitaminA: 'Vitamin A', vitaminC: 'Vitamin C', vitaminD: 'Vitamin D', vitaminE: 'Vitamin E',
  vitaminB6: 'Vitamin B6', folate: 'Folate', vitaminB12: 'Vitamin B12', calcium: 'Calcium', iron: 'Iron',
  magnesium: 'Magnesium', zinc: 'Zinc', potassium: 'Potassium', sodium: 'Sodium',
};
const UPPER_LIMIT_SCOPES: Record<string, string> = {
  preformed_only: 'preformed vitamin A only',
  synthetic_only: 'synthetic forms only',
  supplements_only: 'supplements only',
  who_limit: 'WHO limit',
  condition_limit: 'for your health condition',
};
const MICRONUTRIENT_NOTES: Record<string, string> = {
  smokers_vitamin_c: 'If you smoke, add 35 mg of vitamin C a day.',
  vegetarian_iron_zinc: 'On a vegetarian diet, iron needs are 1.8 times higher and zinc needs up to 50% higher.',
  over_50_vitamin_b12: 'After 50, get vitamin B12 mainly from fortified foods or a supplement.',
  pregnancy_not_covered: 'During pregnancy or breastfeeding these needs are different. Ask a doctor or dietitian.',
  active_female_iron: 'With hard training, women may need up to 70% more iron than the average requirement.',
  energy_restriction: 'Eating less to lose weight makes these needs harder to meet: choose dishes rich in vitamins and minerals.',
  body_fat_vitamin_d: 'A high body fat content is a risk factor for low vitamin D status. The need itself does not change.',
  recipes_not_counted: 'Meal plans are not checked against these needs: most recipes have no vitamin and mineral data, and where a recipe shows them they are estimates. Plans only prefer dishes with estimates when a day stays as close to its other targets.',
};

/**
 * Ch.100: daily vitamin and mineral needs by sex and age (DRI), collapsed by
 * default. Information only: the numbers come from the API, nothing is compared here.
 */
export function MicronutrientView({ mt }: { mt: MicronutrientTargets }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <details className="micronutrients" data-micronutrients>
      <summary>{t('Vitamins and minerals per day')}</summary>
      <p className="muted small">
        {t('Dietary Reference Intakes for your sex and age group ({group} years).', { group: mt.ageGroup })}
        <InfoButton topic="micronutrients" open={open} controls={panelId} onToggle={() => setOpen(!open)} />
      </p>
      {open && <InfoPanel topic="micronutrients" id={panelId} onClose={() => setOpen(false)} />}
      <table className="table small">
        <thead>
          <tr><th scope="col">{t('Nutrient')}</th><th scope="col">{t('Daily need')}</th><th scope="col">{t('Upper limit')}</th></tr>
        </thead>
        <tbody>
          {mt.targets.map((target) => (
            <tr key={target.nutrient} data-nutrient={target.nutrient}>
              <th scope="row">{t(NUTRIENT_NAMES[target.nutrient] ?? target.nutrient)}</th>
              <td>{num(target.amount, 1)} {target.unit}{target.basis === 'AI' && <small> ({t('adequate intake')})</small>}</td>
              <td>
                {target.upperLimit === null ? t('Not set') : `${num(target.upperLimit)} ${target.unit}`}
                {target.upperLimitScope && UPPER_LIMIT_SCOPES[target.upperLimitScope] && (
                  <small> ({t(UPPER_LIMIT_SCOPES[target.upperLimitScope])})</small>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="small">
        {mt.notes.filter((note) => MICRONUTRIENT_NOTES[note]).map((note) => (
          <li key={note} data-note={note}>{t(MICRONUTRIENT_NOTES[note])}</li>
        ))}
        {/* Ch.118: shown to everyone (MedlinePlus); the API notes depend on the profile. */}
        <PotassiumNote />
        <DeficiencyNote />
      </ul>
    </details>
  );
}

/**
 * Ch.120: the needs are for healthy people (MedlinePlus); someone told they lack a
 * vitamin or mineral, or who thinks so, is sent to a doctor, not to the plan.
 */
export function DeficiencyNote() {
  return (
    <li data-deficiency-note>
      {t('These needs are for healthy people. If you have been told you lack a vitamin or mineral, or think you might, ask your doctor. A deficiency is found with blood tests and may need supplements, which a meal plan does not replace.')}
      {' '}
      <a href={SOURCES.medlineplus_vitamins.url} target="_blank" rel="noreferrer">{t('Read more on MedlinePlus')}</a>
    </li>
  );
}

/**
 * Ch.118: potassium advice for people with kidney problems or on some medicines,
 * with one link to the MedlinePlus page it comes from. That there is no upper
 * limit is already shown next to the number (table and bars), so not repeated here.
 */
export function PotassiumNote() {
  return (
    <li data-potassium-note>
      {t('If you have kidney problems or take ACE inhibitors, ARBs or potassium-sparing diuretics, ask your doctor how much potassium to eat.')}
      {' '}
      <a href={SOURCES.medlineplus_high_potassium.url} target="_blank" rel="noreferrer">{t('Read more on MedlinePlus')}</a>
    </li>
  );
}

/** What a meal plan is based on (ch.84): the person's details and what was calculated from them. */
export function PlanBasis({ input, metrics }: { input: HealthInput; metrics: HealthMetrics }) {
  return (
    <div data-plan-basis>
      <h3>{t('Your details and daily needs')}</h3>
      <p className="muted small">
        {t('{gender}, {age} years, {height} cm, {weight} kg. Activity: {activity}. Goal: {goal}.', {
          gender: label(input.gender), age: input.age, height: input.heightCm, weight: input.weightKg,
          activity: label(input.activityLevel), goal: label(input.goal),
        })}
      </p>
      <MetricsView m={metrics} input={input} />
    </div>
  );
}

/** Same limits as HealthFields and the API; outside them nothing is calculated yet. */
const inRange = (h: HealthDraft): h is HealthInput => isCompleteHealth(h)
  && Number.isInteger(h.age) && h.age >= 18 && h.age <= 45
  && h.heightCm >= 120 && h.heightCm <= 230 && h.weightKg >= 30 && h.weightKg <= 300;

const TYPING_PAUSE_MS = 500;

export type LiveMetrics =
  | { state: 'invalid'; error: null }
  | { state: 'waiting'; error: null }
  | { state: 'error'; error: unknown }
  | { state: 'ready'; error: null; input: HealthInput; metrics: HealthMetrics };

/** Metrics of details that are being typed; calculated by the API, nothing is saved. */
export function useLiveMetrics(input: HealthDraft, enabled: boolean): LiveMetrics {
  const [settled, setSettled] = useState(input);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(input), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [input]);
  const ok = inRange(input);
  const result = useQuery({
    queryKey: ['health-preview', settled],
    queryFn: () => profileApi.calculate(settled as HealthInput),
    enabled: enabled && ok && inRange(settled),
    staleTime: Infinity,
    retry: false,
  });
  if (!ok) return { state: 'invalid', error: null };
  // Never show results that belong to earlier values.
  if (settled !== input || result.isPending) return { state: 'waiting', error: null };
  if (result.error) return { state: 'error', error: result.error };
  return { state: 'ready', error: null, input: settled as HealthInput, metrics: result.data };
}

export function LivePlanBasis({ live }: { live: LiveMetrics }) {
  if (live.state === 'invalid') return <p className="muted small">{t('Enter valid body metrics to see your daily needs.')}</p>;
  if (live.state === 'waiting') return <p className="muted small">{t('Calculating your daily needs…')}</p>;
  if (live.state === 'error') return <ErrorBox error={live.error} />;
  return <PlanBasis input={live.input} metrics={live.metrics} />;
}
