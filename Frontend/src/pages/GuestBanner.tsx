import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { guestApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { t } from '../i18n';
import { errorText } from '../ui';

/** "1 day", "2 days": both forms are keys of the dictionary. */
const plural = (n: number, one: string, many: string) => t(n === 1 ? one : many, { n });

/** What an account adds to the trial (ch.93). */
export const ACCOUNT_BENEFITS =
  'An account keeps your details and meal plans, makes longer plans than the trial, and learns from the recipes you rate.';

/** Both ways of replacing the token of an expired trial ask first. */
const LOSE_PLANS = 'This browser will forget the expired trial. Its meal plans can no longer be opened.';
const startNewQuestion = () => `${t('Start a new trial session?')} ${t(LOSE_PLANS)}`;
const discardQuestion = () => `${t('Discard the old session?')} ${t(LOSE_PLANS)}`;

export function GuestBanner() {
  const { dropGuest, startGuest } = useAuth();
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const startNew = async () => {
    if (!confirm(startNewQuestion())) return;
    setBusy(true);
    setStartError(null);
    try {
      await startGuest(); // replaces the old token only on success
    } catch (error) {
      setStartError(error);
    } finally {
      setBusy(false);
    }
  };
  const summary = useQuery({ queryKey: ['guest-session'], queryFn: guestApi.summary });

  if (summary.error instanceof ApiError && summary.error.code === 'guest_expired') {
    return (
      <div className="banner warn">
        {t('Your trial session has expired and its meal plans can no longer be opened.')}{' '}
        <Link to="/login">{t('Sign in')}</Link> {t('or')}{' '}
        <Link to="/register">{t('create an account')}</Link> {t('to make new ones.')} {t(ACCOUNT_BENEFITS)} {t('You can also')}{' '}
        <button type="button" className="link" disabled={busy} onClick={() => void startNew()}>{t('start a new session')}</button>
        {` ${t('or')} `}
        <button type="button" className="link" disabled={busy}
          onClick={() => { if (confirm(discardQuestion())) dropGuest(); }}>{t('discard the old session')}</button>.
        {Boolean(startError) && <span role="alert"> {t('A new session was not started.')} {errorText(startError)}</span>}
      </div>
    );
  }
  if (summary.error instanceof ApiError && summary.error.status === 401) {
    // Token unknown to the server (deleted session): forget it.
    return (
      <div className="banner warn">
        {t('Trial session not found.')} <button type="button" className="link" onClick={dropGuest}>{t('Dismiss')}</button>
      </div>
    );
  }
  if (!summary.data) return null;
  const days = Math.floor(summary.data.remainingSeconds / 86400);
  const hours = Math.floor((summary.data.remainingSeconds % 86400) / 3600);
  return (
    <div className="banner">
      {t('You are trying the app as a Guest — {days} {hours} left, {plans} saved.', {
        days: plural(days, '{n} day', '{n} days'), hours: plural(hours, '{n} hour', '{n} hours'),
        plans: plural(summary.data.mealPlans, '{n} meal plan', '{n} meal plans'),
      })}{' '}
      {t('Trial meal plans are not added to an account.')} {t(ACCOUNT_BENEFITS)}{' '}
      <Link to="/register">{t('Create an account')}</Link>
    </div>
  );
}
