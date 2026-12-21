import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { HealthDraft, HealthInput, Preferences, profileApi } from '../api/endpoints';
import { DEFAULT_HEALTH, EMPTY_PREFERENCES, HealthFields, PreferencesFields } from '../forms';
import { Link } from 'react-router';
import { MetricsView } from '../healthSummary';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { ErrorBox, label } from '../ui';

const sameHealth = (a: HealthDraft, b: HealthInput) =>
  a.gender === b.gender && a.age === b.age && a.heightCm === b.heightCm && a.weightKg === b.weightKg
  && a.activityLevel === b.activityLevel && a.goal === b.goal
  && [...(a.conditions ?? [])].sort().join() === [...(b.conditions ?? [])].sort().join()
  && (a.potassiumLimitMg ?? null) === (b.potassiumLimitMg ?? null);

function HealthSection() {
  const queryClient = useQueryClient();
  const stored = useQuery({ queryKey: ['health-profile'], queryFn: profileApi.getHealth, retry: false });
  const missing = stored.error instanceof ApiError && stored.error.status === 404;
  const [form, setForm] = useState<HealthDraft>(DEFAULT_HEALTH);
  // Ch.161: the blood type is stored with the preferences but asked here, above the conditions.
  const profile = useQuery({ queryKey: ['profile'], queryFn: profileApi.get });
  const [bloodType, setBloodType] = useState<string | null>(null);
  useEffect(() => { if (profile.data) setBloodType(profile.data.bloodType ?? null); }, [profile.data]);
  useEffect(() => {
    if (stored.data) {
      const { gender, age, heightCm, weightKg, activityLevel, goal, conditions, potassiumLimitMg } = stored.data;
      setForm({ gender, age, heightCm, weightKg, activityLevel, goal, conditions: conditions ?? [], potassiumLimitMg: potassiumLimitMg ?? null });
    }
  }, [stored.data]);
  // Each action clears the other's result, so an old one is never shown next to the new one (L12).
  const preview = useMutation({ mutationFn: () => profileApi.calculate(form as HealthInput), onMutate: (): void => save.reset() });
  const save = useMutation({
    mutationFn: async () => {
      const health = await profileApi.putHealth(form as HealthInput);
      queryClient.setQueryData(['health-profile'], health);
      const p = profile.data;
      if (p && (p.bloodType ?? null) !== bloodType) {
        // Only the blood type changes; unsaved edits of the preferences form stay there.
        const { dietaryFlags, cuisines, favoriteIngredients, excludedIngredients, maxCookMinutes, displayName } = p;
        const saved = await profileApi.put({ dietaryFlags, cuisines, favoriteIngredients, excludedIngredients, maxCookMinutes, displayName, bloodType });
        queryClient.setQueryData(['profile'], saved);
      }
      return health;
    },
    onMutate: (): void => preview.reset(),
  });
  // Until the saved profile is known, the form would show defaults that could replace it (L17).
  if (!stored.data && !missing) {
    return (
      <div className="card">
        <h2>{t('Health profile')}</h2>
        {stored.error && !stored.isFetching ? (
          <>
            <ErrorBox error={stored.error} />
            <button type="button" onClick={() => void stored.refetch()}>{t('Try again')}</button>
          </>
        ) : <p className="muted">{t('Loading…')}</p>}
      </div>
    );
  }
  // Ch.119 (D+): the form on the left; on the right, what is calculated from it as one nutrition label.
  const labelShown = Boolean(preview.data || stored.data);
  return (
    <div className="card profile-health">
      <h2>{t('Health profile')}</h2>
      {missing && <p className="muted">{t('No profile yet. Enter your body metrics to get your calorie, protein, fat and carbohydrate targets.')}</p>}
      <div className="profile-layout">
        <form className="profile-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {/* TDEE vs target of the values shown: the preview, or the saved profile while the form still matches it. */}
          <HealthFields value={form} onChange={(next) => { setForm(next); preview.reset(); }}
            needs={preview.data ?? (stored.data && sameHealth(form, stored.data) ? stored.data : null)}
            bloodType={profile.data ? { value: bloodType, onChange: setBloodType } : undefined} />
          <ErrorBox error={save.error ?? preview.error} />
          <div className="row">
            {/* Not a submit button, so the browser does not check the fields by itself. */}
            <button type="button" disabled={preview.isPending}
              onClick={(e) => { if (e.currentTarget.form?.reportValidity()) preview.mutate(); }}>{t('Preview')}</button>
            <button type="submit" className="primary" disabled={save.isPending}>{t('Save profile')}</button>
          </div>
          {save.isSuccess && <p className="ok" role="status">{t('Health profile saved.')}</p>}
          <p className="muted small">
            {t('Health data is sensitive personal data. It is used to calculate your targets and meal plans. Administrators cannot view it unless you allow it.')}{' '}
            <Link to="/privacy">{t('How your data is used')}</Link>
          </p>
        </form>
        {labelShown && (
          <aside className="profile-label" aria-label={t('How your targets are set')}>
            {preview.data && (
              <div className="profile-block">
                <h3>{t('Preview (not saved)')}</h3>
                <MetricsView m={preview.data} input={form as HealthInput} />
              </div>
            )}
            {stored.data && (
              <div className="profile-block">
                <h3>{t('Current targets: {goal}', { goal: label(stored.data.goal) })}</h3>
                <MetricsView m={stored.data} input={stored.data} />
                <p className="profile-create">
                  <Link to="/meal-plans" className="button primary" data-create-plan>{t('Create a meal plan')}</Link>
                </p>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function PreferencesSection() {
  const queryClient = useQueryClient();
  const profile = useQuery({ queryKey: ['profile'], queryFn: profileApi.get });
  const [prefs, setPrefs] = useState<Required<Preferences> | null>(null);
  useEffect(() => {
    if (profile.data) {
      const { dietaryFlags, cuisines, favoriteIngredients, excludedIngredients, maxCookMinutes, bloodType } = profile.data;
      // Ch.161: once loaded, a save of the blood type above does not wipe unsaved edits here.
      setPrefs((prev) => prev ?? { dietaryFlags, cuisines, favoriteIngredients, excludedIngredients, maxCookMinutes, bloodType: bloodType ?? null });
    }
  }, [profile.data]);
  const save = useMutation({
    // Ch.148 (round 2): the name is set on the Account page; it is sent back unchanged here.
    // Ch.161: the blood type is saved with the health profile; the stored one is sent back unchanged.
    mutationFn: () => profileApi.put({ ...(prefs ?? EMPTY_PREFERENCES), bloodType: profile.data?.bloodType ?? null, displayName: profile.data?.displayName ?? null }),
    onSuccess: (data) => {
      queryClient.setQueryData(['profile'], data);
      void queryClient.invalidateQueries({ queryKey: ['recommendations'] });
    },
  });
  if (profile.isLoading || !prefs) return <div className="card"><ErrorBox error={profile.error} /><p className="muted">{t('Loading…')}</p></div>;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h2>{t('Preferences')}</h2>
      {/* key: remount when the server copy arrives so the text inputs pick it up */}
      <PreferencesFields key={profile.data?.updatedAt ?? 'new'} value={prefs} onChange={setPrefs} />
      <ErrorBox error={save.error} />
      {save.isSuccess && <p className="ok">{t('Saved.')}</p>}
      <button type="submit" className="primary" disabled={save.isPending}>{t('Save preferences')}</button>
    </form>
  );
}

export function ProfilePage() {
  return (
    <section>
      <PageTitle>{t('Profile')}</PageTitle>
      <HealthSection />
      <PreferencesSection />
    </section>
  );
}
