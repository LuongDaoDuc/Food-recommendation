import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { RECIPE_CATEGORIES, RecipeSummary, recommendationApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { compactPreferences, EMPTY_PREFERENCES, PreferencesFields } from '../forms';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { ErrorBox, Field, kcal, label } from '../ui';
import { RecipeGrid } from './RecipesPage';

const STRATEGY_TEXT: Record<string, string> = {
  hybrid: 'Mixed: recipes liked by people with similar taste, recipes like the ones you rated highly, and popular recipes.',
  profile: 'From your profile: recipes that fit your calories and preferences, and popular recipes. Used until you have rated enough recipes.',
};

function CategorySelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select aria-label={t('Category')} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('All categories')}</option>
      {RECIPE_CATEGORIES.filter((c) => c !== 'condiment').map((c) => <option key={c} value={c}>{label(c)}</option>)}
    </select>
  );
}

/** Says which per-meal target the list was ranked for, or why none was used. */
export function CalorieTargetNote({ requested, target }: { requested: boolean; target: number | null | undefined }) {
  if (!requested) return null;
  if (target === null || target === undefined) {
    return (
      <p className="warn small" data-calorie-target="missing">
        {t('No calorie target was used: you do not have a health profile yet.')}{' '}
        <Link to="/profile">{t('Add one')}</Link> {t('to rank recipes by your per-meal target.')}
      </p>
    );
  }
  return (
    <p className="muted small" data-calorie-target={target}>
      {t('Ranked closer to {kcal} per meal: one third of your daily target, since these recipes are not tied to one meal. A meal plan splits the day by meal instead (breakfast 25%, lunch 40%, dinner 35% with 3 meals).', { kcal: kcal(target) })}
    </p>
  );
}

function RecipeSkeletons() {
  return (
    <div className="recipes" aria-hidden="true" data-skeleton>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="recipe-skeleton"><span /><span /><span /></div>
      ))}
    </div>
  );
}

function UserRecommendations() {
  const [category, setCategory] = useState('');
  const [calorieAware, setCalorieAware] = useState(false);
  const query = useQuery({
    queryKey: ['recommendations', category, calorieAware],
    queryFn: () => recommendationApi.forUser({ limit: 12, category: category || undefined, calorieAware: calorieAware || undefined }),
  });
  return (
    <>
      <div className="row">
        <CategorySelect value={category} onChange={setCategory} />
        {/* Ch.148: a short label; what it needs is said under it. */}
        <div>
          <label className="inline">
            <input type="checkbox" checked={calorieAware} onChange={(e) => setCalorieAware(e.target.checked)}
              aria-describedby="calorie-aware-hint" />
            {t('Close to my per-meal calorie target')}
          </label>
          <small id="calorie-aware-hint" className="muted field-hint">{t('Uses your health profile.')}</small>
        </div>
      </div>
      {query.isFetching && <p className="muted" role="status">{t('Computing recommendations…')}</p>}
      {/* Ch.148: the shape of the list while the first answer is computed. */}
      {query.isFetching && !query.data && <RecipeSkeletons />}
      <ErrorBox error={query.error} />
      {query.data && (
        <>
          <p className="muted small">{t('Strategy:')} {STRATEGY_TEXT[query.data.strategy] ? t(STRATEGY_TEXT[query.data.strategy]) : query.data.strategy}</p>
          <CalorieTargetNote requested={calorieAware} target={query.data.targetCaloriesPerMeal} />
          <RecipeGrid items={query.data.items} />
        </>
      )}
      <p className="muted small">{t('Rate recipes on the')} <Link to="/recipes">{t('Recipes')}</Link> {t('page to get closer recommendations.')}</p>
    </>
  );
}

const GUEST_FORM = ['guest-recommendation-form'];
const EMPTY_GUEST_FORM = {
  prefs: EMPTY_PREFERENCES, category: '', mealKcal: '' as number | '', items: null as RecipeSummary[] | null,
};

/**
 * The form and its results stay in the query cache, so Back from a recipe
 * brings them back, including the ingredients to avoid (L14). Only in memory:
 * reloading the page or a change of session (which clears the cache) drops them.
 */
function useGuestForm() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() =>
    queryClient.getQueryData<typeof EMPTY_GUEST_FORM>(GUEST_FORM) ?? EMPTY_GUEST_FORM);
  const change = (next: Partial<typeof EMPTY_GUEST_FORM>) => {
    queryClient.setQueryDefaults(GUEST_FORM, { gcTime: Infinity });
    const value = { ...(queryClient.getQueryData<typeof EMPTY_GUEST_FORM>(GUEST_FORM) ?? form), ...next };
    queryClient.setQueryData(GUEST_FORM, value);
    setForm(value);
  };
  return [form, change] as const;
}

function GuestRecommendations() {
  const [{ prefs, category, mealKcal, items }, change] = useGuestForm();
  const mutation = useMutation({
    mutationFn: () =>
      recommendationApi.forGuest({
        ...compactPreferences(prefs),
        limit: 12,
        category: category || undefined,
        targetCaloriesPerMeal: mealKcal === '' ? undefined : mealKcal,
      }),
    onSuccess: (result) => change({ items: result.items }),
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
      <PreferencesFields forPlans={false} value={prefs} onChange={(next) => change({ prefs: next })} />
      <div className="row">
        <CategorySelect value={category} onChange={(next) => change({ category: next })} />
        <Field label={t('Calories per meal (optional)')}>
          <input type="number" min={100} max={2500} value={mealKcal}
            onChange={(e) => change({ mealKcal: e.target.value === '' ? '' : Number(e.target.value) })} />
        </Field>
        <button type="submit" className="primary" disabled={mutation.isPending}>{t('Recommend')}</button>
      </div>
      <ErrorBox error={mutation.error} />
      {items && <RecipeGrid items={items} />}
    </form>
  );
}

export function RecommendationsPage() {
  const { role } = useAuth();
  return (
    <section>
      <PageTitle>{t('Recommendations')}</PageTitle>
      {role === 'guest' ? <GuestRecommendations /> : <UserRecommendations />}
    </section>
  );
}
