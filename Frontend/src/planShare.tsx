/**
 * Ch.150 (U20, user decision 2026-12-21): an account makes a read-only link to one of its
 * meal plans. The reader sees the dishes and nutrients, never the owner's body measurements,
 * health conditions, blood type or note. A link works for 30 days and can be stopped at any time.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { mealPlanApi } from './api/endpoints';
import { t } from './i18n';
import { ConfirmButton, dateTime, ErrorBox } from './ui';

export const shareUrl = (token: string, origin = window.location.origin) => `${origin}/shared/${token}`;

export function PlanShareBox({ planId }: { planId: string }) {
  const queryClient = useQueryClient();
  const key = ['meal-plan-share', planId];
  const share = useQuery({ queryKey: key, queryFn: () => mealPlanApi.share(planId) });
  // Only the answer that made the link has its token; after a reload the link cannot be shown again.
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const create = useMutation({
    mutationFn: () => mealPlanApi.createShare(planId),
    onSuccess: (made) => { queryClient.setQueryData(key, made); setToken(made.token); setCopied(null); },
  });
  const stop = useMutation({
    mutationFn: () => mealPlanApi.stopShare(planId),
    onSuccess: () => {
      queryClient.setQueryData(key, { shared: false, token: null, createdAt: null, expiresAt: null });
      setToken(null);
    },
  });
  const busy = create.isPending || stop.isPending;
  const state = share.data;
  const url = token ? shareUrl(token) : null;
  const copy = async () => {
    if (!url) return;
    // Ch.152: a refused clipboard (no permission, an old browser) is said, not silent.
    try { await navigator.clipboard.writeText(url); setCopied('ok'); } catch { setCopied('failed'); }
  };

  return (
    <div className="plan-share" data-plan-share>
      <h3>{t('Share this meal plan')}</h3>
      <p className="muted small">
        {t('Anyone with the link can see the dishes, calories and nutrients, without signing in. Your body measurements, health conditions, blood type and note are not shown.')}
      </p>
      <ErrorBox error={share.error ?? create.error ?? stop.error} />
      {share.isLoading && <p className="muted small">{t('Loading…')}</p>}
      {url && (
        <div className="share-link">
          <input type="text" readOnly value={url} aria-label={t('Link to this meal plan')}
            onFocus={(e) => e.currentTarget.select()} data-share-url />
          <button type="button" onClick={() => void copy()}>{t('Copy link')}</button>
          {copied === 'ok' && <span className="small ok" role="status">{t('Copied')}</span>}
          {copied === 'failed' && <span className="small warn" role="status" data-copy-failed>{t('Could not copy. Select the link above and copy it yourself.')}</span>}
        </div>
      )}
      {state?.shared && state.expiresAt && (
        <p className="small" data-share-state>
          {url
            ? t('The link works until {date}. Copy it now: it is not shown again after you leave this page.', { date: dateTime(state.expiresAt) })
            : t('A link to this plan works until {date}. For safety it is not stored, so it cannot be shown again. Replace it if you need the link; the old one then stops working.', { date: dateTime(state.expiresAt) })}
        </p>
      )}
      {state && (
        <div className="actions">
          {/* Ch.152: replacing breaks the link someone may already have, so it asks first, like Stop sharing. */}
          {state.shared ? (
            <ConfirmButton disabled={busy} question={t('Replace the link? Anyone with the old link can no longer open the plan.')}
              confirmLabel={t('Replace the link')} onConfirm={() => create.mutate()}>
              {t('Replace the link (the old one stops working)')}
            </ConfirmButton>
          ) : (
            <button type="button" disabled={busy} onClick={() => create.mutate()} data-share-create>{t('Make a link')}</button>
          )}
          {state.shared && (
            <ConfirmButton disabled={busy} question={t('Stop sharing? The link stops working at once.')}
              confirmLabel={t('Stop sharing')} onConfirm={() => stop.mutate()}>
              {t('Stop sharing')}
            </ConfirmButton>
          )}
        </div>
      )}
    </div>
  );
}
