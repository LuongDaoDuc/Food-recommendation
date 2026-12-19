/** Ch.125 (accounts): put a recipe in a stored meal plan, in a meal where the day stays on target. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from './api/client';
import { mealPlanApi, RecipePlace } from './api/endpoints';
import { REFUSAL_TEXT } from './errors';
import { t } from './i18n';
import { offTargetNames } from './targetText';
import { useRecipeNames } from './recipeText';
import { ErrorBox, Field, kcal, label, planTitle, servingsText } from './ui';

export function AddToPlan({ recipeId, onClose }: { recipeId: number; onClose: () => void }) {
  const queryClient = useQueryClient();
  const plans = useQuery({ queryKey: ['meal-plans', 1], queryFn: () => mealPlanApi.list(1) });
  const [chosen, setChosen] = useState<string | null>(null);
  const planId = chosen ?? plans.data?.items[0]?.id ?? null;
  const placesKey = ['recipe-places', planId, recipeId];
  const places = useQuery({
    queryKey: placesKey,
    queryFn: () => mealPlanApi.places(planId!, recipeId),
    enabled: planId !== null,
    staleTime: 0,
    retry: false,
  });
  const place = useMutation({
    mutationFn: (p: RecipePlace) => mealPlanApi.place(planId!, p.itemId, p.recipeId, recipeId),
    onSuccess: (plan) => queryClient.setQueryData(['meal-plan', plan.id], plan),
    onError: (error) => {
      // The meal has another dish by now, or the day changed: show the places as they are.
      if (error instanceof ApiError && ['meal_plan_changed', 'dish_breaks_targets', 'dish_not_allowed'].includes(error.code)) {
        void queryClient.invalidateQueries({ queryKey: placesKey });
      }
    },
  });
  const all = places.data?.places ?? [];
  const fitting = all.filter((p) => p.fits);
  const others = all.filter((p) => !p.fits);
  const nameVi = useRecipeNames(all.map((p) => p.recipeId));
  const dish = (p: RecipePlace) => {
    const vi = nameVi(p.recipeId, p.recipeName);
    return <span className="place-dish" lang={vi === null ? 'en' : 'vi'}>{vi ?? p.recipeName}</span>;
  };
  const target = plans.data?.items.find((p) => p.id === planId)?.targetDailyCalories ?? 0;
  const missed = (p: RecipePlace) =>
    offTargetNames(p.caloriesOff ? (p.dayCalories < target ? 'below' : 'above') : null, p.offTargets).join(', ');
  const meal = (p: RecipePlace) => `${t('Day {n}', { n: p.dayIndex + 1 })}, ${label(p.slot).toLowerCase()}`;

  return (
    <section className="add-to-plan" aria-labelledby="add-to-plan-title" data-add-to-plan>
      <div className="panel-head">
        <h2 id="add-to-plan-title">{t('Add to a meal plan')}</h2>
        <button type="button" className="link" onClick={onClose}>{t('Close')}</button>
      </div>
      {place.isSuccess && place.variables ? (
        <p className="ok" role="status">
          {t('Added to {meal}, with {servings}. It replaces the dish that was there.', {
            meal: meal(place.variables), servings: servingsText(place.variables.servings),
          })}{' '}
          <Link to={`/meal-plans/${place.data.id}`}>{t('Open the meal plan')}</Link>
        </p>
      ) : plans.data?.total === 0 ? (
        <p className="muted">{t('You have no meal plan yet.')} <Link to="/meal-plans">{t('Create a meal plan')}</Link></p>
      ) : (
        <>
          <p className="muted small">
            {t('The recipe takes the place of one dish. You can choose a meal where the day stays on every target.')}
          </p>
          {plans.data && (
            <Field label={t('Meal plan')}>
              <select value={planId ?? ''} onChange={(e) => { setChosen(e.target.value); place.reset(); }}>
                {plans.data.items.map((p) => (
                  <option key={p.id} value={p.id}>{planTitle(p, true)}</option>
                ))}
              </select>
            </Field>
          )}
          <ErrorBox error={plans.error ?? places.error ?? place.error} />
          {(plans.isLoading || places.isLoading) && <p className="muted" role="status">{t('Checking each meal of the plan…')}</p>}
          {places.data?.refusal && <p className="warn">{t(REFUSAL_TEXT[places.data.refusal])}</p>}
          {places.data && !places.data.refusal && fitting.length === 0 && (
            <p className="warn">{t('With this recipe, every day of this plan would miss a target. Try another plan.')}</p>
          )}
          {fitting.length > 0 && (
            <ul className="places">
              {fitting.map((p) => (
                <li key={p.itemId}>
                  <div>
                    <b>{meal(p)}</b>
                    <span className="small">{t('Now:')} {dish(p)}</span>
                    <span className="muted small">
                      {t('With this recipe: {servings}, day total {kcal}', {
                        servings: servingsText(p.servings), kcal: kcal(p.dayCalories),
                      })}
                    </span>
                    {missed(p) && <span className="warn small">{t('The day misses a target already: {targets}', { targets: missed(p) })}</span>}
                  </div>
                  <button type="button" disabled={place.isPending} onClick={() => place.mutate(p)}
                    aria-label={t('Put it in {meal}', { meal: meal(p) })}>
                    {t('Put it here')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {fitting.length > 0 && others.length > 0 && (
            <details className="places-off small">
              <summary>{t('Meals where it does not fit ({n})', { n: others.length })}</summary>
              <ul>
                {others.map((p) => (
                  <li key={p.itemId}>
                    <b>{meal(p)}</b>: {missed(p) || t('the day would get further from its targets')}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
