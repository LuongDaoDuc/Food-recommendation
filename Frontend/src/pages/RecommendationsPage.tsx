import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { RECIPE_CATEGORIES, RecipeSummary, recommendationApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { compactPreferences, EMPTY_PREFERENCES, PreferencesFields } from '../forms';
import { PageTitle } from '../pageTitle';
import { ErrorBox, Field, kcal, label } from '../ui';
import { RecipeGrid } from './RecipesPage';

const STRATEGY_TEXT: Record<string, string> = {
  hybrid: 'Hybrid (collaborative + content-based + popularity), based on the recipes you rated highly.',
  profile: 'Profile-based (calorie fit, preferences, popularity) — used until you have enough ratings.',
};

function CategorySelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select aria-label="Category" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All categories</option>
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
        No calorie target was used: you do not have a health profile yet. <Link to="/profile">Add one</Link> to rank
        recipes by your per-meal target.
      </p>
    );
  }
  return (
    <p className="muted small" data-calorie-target={target}>
      Ranked closer to your target of {kcal(target)} per meal (one third of your daily target).
    </p>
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
        <label className="inline">
          <input type="checkbox" checked={calorieAware} onChange={(e) => setCalorieAware(e.target.checked)} />
          Prefer recipes close to the per-meal calorie target (requires a health profile)
        </label>
      </div>
      {query.isFetching && <p className="muted">Computing recommendations…</p>}
      <ErrorBox error={query.error} />
      {query.data && (
        <>
          <p className="muted small">Strategy: {STRATEGY_TEXT[query.data.strategy] ?? query.data.strategy}</p>
          <CalorieTargetNote requested={calorieAware} target={query.data.targetCaloriesPerMeal} />
          <RecipeGrid items={query.data.items} />
        </>
      )}
      <p className="muted small">Rate recipes on the <Link to="/recipes">Recipes</Link> page to get closer recommendations.</p>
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
      <PreferencesFields value={prefs} onChange={(next) => change({ prefs: next })} />
      <div className="row">
        <CategorySelect value={category} onChange={(next) => change({ category: next })} />
        <Field label="Calories per meal (optional)">
          <input type="number" min={100} max={2500} value={mealKcal}
            onChange={(e) => change({ mealKcal: e.target.value === '' ? '' : Number(e.target.value) })} />
        </Field>
        <button type="submit" className="primary" disabled={mutation.isPending}>Recommend</button>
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
      <PageTitle>Recommendations</PageTitle>
      {role === 'guest' ? <GuestRecommendations /> : <UserRecommendations />}
    </section>
  );
}
