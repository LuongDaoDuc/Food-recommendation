/**
 * Ch.134 (U17, user decision 2026-12-20): an account says whether a plan suited
 * it and, when it did not, ticks reasons from a fixed list (no free text).
 * Administrators only see counts over many accounts (A9); the answer never
 * changes recommendations or later plans.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { mealPlanApi, PLAN_FEEDBACK_REASONS, PlanFeedbackReason } from './api/endpoints';
import { t } from './i18n';
import { ErrorBox } from './ui';

export const FEEDBACK_REASON_TEXT: Record<PlanFeedbackReason, string> = {
  hard_to_cook: 'Hard to cook',
  hard_to_buy: 'Ingredients hard to find',
  repeated: 'Too many similar dishes',
  taste: 'Not to my taste',
  portions: 'Portions did not suit me',
  other: 'Something else',
};

export function reasonText(reason: PlanFeedbackReason): string {
  return t(FEEDBACK_REASON_TEXT[reason]);
}

export function PlanFeedbackBox({ planId }: { planId: string }) {
  const queryClient = useQueryClient();
  const key = ['meal-plan-feedback', planId];
  const saved = useQuery({ queryKey: key, queryFn: () => mealPlanApi.feedback(planId) });
  // null = showing the saved answer (or the question); a list = choosing reasons for "No".
  const [choosing, setChoosing] = useState<PlanFeedbackReason[] | null>(null);
  const save = useMutation({
    mutationFn: (input: { satisfied: boolean; reasons: PlanFeedbackReason[] }) => mealPlanApi.setFeedback(planId, input),
    onSuccess: (feedback) => { queryClient.setQueryData(key, { feedback }); setChoosing(null); },
  });
  const remove = useMutation({
    mutationFn: () => mealPlanApi.removeFeedback(planId),
    onSuccess: () => { queryClient.setQueryData(key, { feedback: null }); setChoosing(null); },
  });
  const busy = save.isPending || remove.isPending;
  const feedback = saved.data?.feedback ?? null;
  const toggle = (reason: PlanFeedbackReason) =>
    setChoosing((list) => (list ?? []).includes(reason) ? (list ?? []).filter((r) => r !== reason) : [...(list ?? []), reason]);

  return (
    <div className="plan-feedback" data-plan-feedback>
      <h3>{t('Did this meal plan suit you?')}</h3>
      <p className="muted small">
        {t('Administrators only see counts over many accounts, never your answer. It does not change your recommendations or later plans.')}
      </p>
      <ErrorBox error={saved.error ?? save.error ?? remove.error} />
      {saved.isLoading && <p className="muted small">{t('Loading…')}</p>}
      {saved.isSuccess && choosing === null && feedback === null && (
        <div className="actions">
          <button type="button" disabled={busy} data-feedback="yes"
            onClick={() => save.mutate({ satisfied: true, reasons: [] })}>{t('Yes')}</button>
          <button type="button" disabled={busy} data-feedback="no" onClick={() => setChoosing([])}>{t('No')}</button>
        </div>
      )}
      {saved.isSuccess && choosing === null && feedback !== null && (
        <>
          <p data-feedback-saved={feedback.satisfied ? 'yes' : 'no'}>
            {feedback.satisfied
              ? t('You said this plan suited you.')
              : feedback.reasons.length === 0
                ? t('You said this plan did not suit you.')
                : t('You said this plan did not suit you: {reasons}.', {
                  reasons: feedback.reasons.map(reasonText).join(', ').toLowerCase(),
                })}
          </p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => setChoosing(feedback.satisfied ? [] : feedback.reasons)}>
              {feedback.satisfied ? t('Change to “No”') : t('Change reasons')}
            </button>
            {!feedback.satisfied && (
              <button type="button" disabled={busy} onClick={() => save.mutate({ satisfied: true, reasons: [] })}>
                {t('Change to “Yes”')}
              </button>
            )}
            <button type="button" className="link" disabled={busy} onClick={() => remove.mutate()}>{t('Remove my answer')}</button>
          </div>
        </>
      )}
      {choosing !== null && (
        <form onSubmit={(event) => { event.preventDefault(); save.mutate({ satisfied: false, reasons: choosing }); }}>
          <fieldset className="feedback-reasons">
            <legend>{t('What did not suit you? (optional)')}</legend>
            {PLAN_FEEDBACK_REASONS.map((reason) => (
              <label key={reason} className="inline">
                <input type="checkbox" checked={choosing.includes(reason)} onChange={() => toggle(reason)} data-reason={reason} />
                {reasonText(reason)}
              </label>
            ))}
          </fieldset>
          <div className="actions">
            <button type="submit" disabled={busy}>{t('Save')}</button>
            <button type="button" className="link" disabled={busy} onClick={() => setChoosing(null)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
    </div>
  );
}
