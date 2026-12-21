/**
 * Ch.151 (U9, user decision 2026-12-21): an e-mail on the last day of a meal plan (ch.158: not only the newest), for Free and
 * Premium accounts that turn it on (off by default). It is written in the language chosen when it was
 * turned on; the e-mail names no dish, calorie target or health detail.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { emailPreferencesApi } from './api/endpoints';
import { getLang, t } from './i18n';
import { ErrorBox } from './ui';

const KEY = ['email-preferences'];

export function PlanReminderCard() {
  const queryClient = useQueryClient();
  const prefs = useQuery({ queryKey: KEY, queryFn: emailPreferencesApi.get });
  const save = useMutation({
    mutationFn: (planReminder: boolean) => emailPreferencesApi.set({ planReminder, language: getLang() }),
    onSuccess: (data) => queryClient.setQueryData(KEY, data),
  });
  const data = prefs.data;
  return (
    <div className="card" id="email-reminders" data-plan-reminder={data ? (data.planReminder ? 'on' : 'off') : undefined}>
      <h2>{t('Email reminders')}</h2>
      <ErrorBox error={prefs.error ?? save.error} />
      {data && (
        <>
          <label className="inline">
            <input type="checkbox" checked={data.planReminder} disabled={save.isPending}
              onChange={(event) => save.mutate(event.target.checked)} />{' '}
            {t('Email me on the last day of a meal plan')}
          </label>
          <p className="muted small">
            {t('One email from 8:00 on that day, with a link to make the next plan; none when the next plan is already made or the monthly plans are used up. It names no dish and nothing about your health. Off by default.')}
          </p>
          {data.planReminder && (
            <p className="muted small" data-reminder-language>
              {data.language === 'vi' ? t('Reminders are written in Vietnamese.') : t('Reminders are written in English.')}
            </p>
          )}
        </>
      )}
    </div>
  );
}
