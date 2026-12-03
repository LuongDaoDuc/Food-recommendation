import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HealthInput, HealthMetrics, profileApi } from './api/endpoints';
import { ErrorBox, kcal, label } from './ui';

/** Everything calculated from a person's body metrics, calories first. */
export function MetricsView({ m }: { m: HealthMetrics }) {
  const t = m.macroTargets;
  return (
    <>
      <div className="metrics">
        <div className="lead"><b>Target</b> <span>{kcal(m.targetDailyCalories)}/day</span>
          {m.calorieFloorApplied && <small>Raised to the safe minimum</small>}</div>
        <div><b>Protein</b> <span>{t.proteinG.min}–{t.proteinG.max} g</span></div>
        <div><b>Fat</b> <span>{t.fatG.min}–{t.fatG.max} g</span></div>
        <div><b>Carbohydrate</b> <span>{t.carbohydrateG.min}–{t.carbohydrateG.max} g</span></div>
        <div><b>Saturated fat</b> <span>≤ {t.saturatedFatMaxG} g</span></div>
        <div><b>Sodium</b> <span>≤ {t.sodiumMaxMg} mg</span></div>
        <div><b>BMI</b> <span>{m.bmi}</span><small>{m.bmiCategory}</small></div>
        <div><b>Body fat (estimated)</b>{' '}
          <span>{m.bodyFatPercentage === null ? 'Not available' : `${m.bodyFatPercentage}%`}</span></div>
        <div><b>BMR</b> <span>{kcal(m.bmrKcal)}</span></div>
        <div><b>TDEE</b> <span>{kcal(m.tdeeKcal)}</span></div>
      </div>
      {m.weightProjection.warning && <p className="warn">{m.weightProjection.warning}</p>}
    </>
  );
}

/** What a meal plan is based on (ch.84): the person's details and what was calculated from them. */
export function PlanBasis({ input, metrics }: { input: HealthInput; metrics: HealthMetrics }) {
  return (
    <div data-plan-basis>
      <h4>Your details and daily needs</h4>
      <p className="muted small">
        {label(input.gender)}, {input.age} years, {input.heightCm} cm, {input.weightKg} kg.
        {' '}Activity: {label(input.activityLevel)}. Goal: {label(input.goal)}.
      </p>
      <MetricsView m={metrics} />
    </div>
  );
}

/** Same limits as HealthFields and the API; outside them nothing is calculated yet. */
const inRange = (h: HealthInput) =>
  Number.isInteger(h.age) && h.age >= 18 && h.age <= 45
  && h.heightCm >= 120 && h.heightCm <= 230 && h.weightKg >= 30 && h.weightKg <= 300;

const TYPING_PAUSE_MS = 500;

export type LiveMetrics =
  | { state: 'invalid'; error: null }
  | { state: 'waiting'; error: null }
  | { state: 'error'; error: unknown }
  | { state: 'ready'; error: null; input: HealthInput; metrics: HealthMetrics };

/** Metrics of details that are being typed; calculated by the API, nothing is saved. */
export function useLiveMetrics(input: HealthInput, enabled: boolean): LiveMetrics {
  const [settled, setSettled] = useState(input);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(input), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [input]);
  const ok = inRange(input);
  const result = useQuery({
    queryKey: ['health-preview', settled],
    queryFn: () => profileApi.calculate(settled),
    enabled: enabled && ok && inRange(settled),
    staleTime: Infinity,
    retry: false,
  });
  if (!ok) return { state: 'invalid', error: null };
  // Never show results that belong to earlier values.
  if (settled !== input || result.isPending) return { state: 'waiting', error: null };
  if (result.error) return { state: 'error', error: result.error };
  return { state: 'ready', error: null, input: settled, metrics: result.data };
}

export function LivePlanBasis({ live }: { live: LiveMetrics }) {
  if (live.state === 'invalid') return <p className="muted small">Enter valid body metrics to see your daily needs.</p>;
  if (live.state === 'waiting') return <p className="muted small">Calculating your daily needs…</p>;
  if (live.state === 'error') return <ErrorBox error={live.error} />;
  return <PlanBasis input={live.input} metrics={live.metrics} />;
}
