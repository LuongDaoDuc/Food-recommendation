import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { HealthInput, Preferences, profileApi } from '../api/endpoints';
import { DEFAULT_HEALTH, EMPTY_PREFERENCES, HealthFields, PreferencesFields } from '../forms';
import { Link } from 'react-router';
import { MetricsView } from '../healthSummary';
import { PageTitle } from '../pageTitle';
import { ErrorBox, Field, label } from '../ui';

const sameHealth = (a: HealthInput, b: HealthInput) =>
  a.gender === b.gender && a.age === b.age && a.heightCm === b.heightCm && a.weightKg === b.weightKg
  && a.activityLevel === b.activityLevel && a.goal === b.goal;

function HealthSection() {
  const queryClient = useQueryClient();
  const stored = useQuery({ queryKey: ['health-profile'], queryFn: profileApi.getHealth, retry: false });
  const missing = stored.error instanceof ApiError && stored.error.status === 404;
  const [form, setForm] = useState<HealthInput>(DEFAULT_HEALTH);
  useEffect(() => {
    if (stored.data) {
      const { gender, age, heightCm, weightKg, activityLevel, goal } = stored.data;
      setForm({ gender, age, heightCm, weightKg, activityLevel, goal });
    }
  }, [stored.data]);
  // Each action clears the other's result, so an old one is never shown next to the new one (L12).
  const preview = useMutation({ mutationFn: () => profileApi.calculate(form), onMutate: (): void => save.reset() });
  const save = useMutation({
    mutationFn: () => profileApi.putHealth(form),
    onMutate: (): void => preview.reset(),
    onSuccess: (data) => queryClient.setQueryData(['health-profile'], data),
  });
  // Until the saved profile is known, the form would show defaults that could replace it (L17).
  if (!stored.data && !missing) {
    return (
      <div className="card">
        <h3>Health profile</h3>
        {stored.error && !stored.isFetching ? (
          <>
            <ErrorBox error={stored.error} />
            <button type="button" onClick={() => void stored.refetch()}>Try again</button>
          </>
        ) : <p className="muted">Loading…</p>}
      </div>
    );
  }
  return (
    <div className="card">
      <h3>Health profile</h3>
      {missing && <p className="muted">No profile yet. Enter your metrics so the system can calculate calorie and macro targets.</p>}
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {/* TDEE vs target of the values shown: the preview, or the saved profile while the form still matches it. */}
        <HealthFields value={form} onChange={(next) => { setForm(next); preview.reset(); }}
          needs={preview.data ?? (stored.data && sameHealth(form, stored.data) ? stored.data : null)} />
        <ErrorBox error={save.error ?? preview.error} />
        <div className="row">
          {/* Not a submit button, so the browser does not check the fields by itself. */}
          <button type="button" disabled={preview.isPending}
            onClick={(e) => { if (e.currentTarget.form?.reportValidity()) preview.mutate(); }}>Preview</button>
          <button type="submit" className="primary" disabled={save.isPending}>Save profile</button>
        </div>
        {save.isSuccess && <p className="ok" role="status">Health profile saved.</p>}
      </form>
      {preview.data && <><h4>Preview (not saved)</h4><MetricsView m={preview.data} /></>}
      {stored.data && (
        <>
          <h4>Current targets: {label(stored.data.goal)}</h4>
          <MetricsView m={stored.data} />
          <p>
            <Link to="/meal-plans" className="button primary" data-create-plan>Create a meal plan</Link>
          </p>
        </>
      )}
    </div>
  );
}

function PreferencesSection() {
  const queryClient = useQueryClient();
  const profile = useQuery({ queryKey: ['profile'], queryFn: profileApi.get });
  const [prefs, setPrefs] = useState<Required<Preferences> | null>(null);
  const [displayName, setDisplayName] = useState('');
  useEffect(() => {
    if (profile.data) {
      const { dietaryFlags, cuisines, favoriteIngredients, excludedIngredients, maxCookMinutes, displayName: name } = profile.data;
      setPrefs({ dietaryFlags, cuisines, favoriteIngredients, excludedIngredients, maxCookMinutes });
      setDisplayName(name ?? '');
    }
  }, [profile.data]);
  const save = useMutation({
    mutationFn: () => profileApi.put({ ...(prefs ?? EMPTY_PREFERENCES), displayName: displayName.trim() || null }),
    onSuccess: (data) => {
      queryClient.setQueryData(['profile'], data);
      void queryClient.invalidateQueries({ queryKey: ['recommendations'] });
    },
  });
  if (profile.isLoading || !prefs) return <div className="card"><ErrorBox error={profile.error} /><p className="muted">Loading…</p></div>;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h3>Preferences</h3>
      <Field label="Display name">
        <input maxLength={80} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      </Field>
      {/* key: remount when the server copy arrives so the text inputs pick it up */}
      <PreferencesFields key={profile.data?.updatedAt ?? 'new'} value={prefs} onChange={setPrefs} />
      <ErrorBox error={save.error} />
      {save.isSuccess && <p className="ok">Saved.</p>}
      <button type="submit" className="primary" disabled={save.isPending}>Save preferences</button>
    </form>
  );
}

export function ProfilePage() {
  return (
    <section>
      <PageTitle>Profile</PageTitle>
      <HealthSection />
      <PreferencesSection />
    </section>
  );
}
