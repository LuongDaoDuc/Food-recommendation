import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { guestApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { errorText } from '../ui';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Both ways of replacing the token of an expired trial ask first. */
const LOSE_PLANS = 'This browser will forget the expired trial. Its meal plans can no longer be opened.';
const START_NEW_QUESTION = `Start a new trial session? ${LOSE_PLANS}`;
const DISCARD_QUESTION = `Discard the old session? ${LOSE_PLANS}`;

export function GuestBanner() {
  const { dropGuest, startGuest } = useAuth();
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const startNew = async () => {
    if (!confirm(START_NEW_QUESTION)) return;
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
        Your trial session has expired and its meal plans can no longer be opened. <Link to="/login">Sign in</Link> or{' '}
        <Link to="/register">create an account</Link> to make new ones. You can also{' '}
        <button type="button" className="link" disabled={busy} onClick={() => void startNew()}>start a new session</button>
        {' or '}
        <button type="button" className="link" disabled={busy}
          onClick={() => { if (confirm(DISCARD_QUESTION)) dropGuest(); }}>discard the old session</button>.
        {Boolean(startError) && <span role="alert"> A new session was not started. {errorText(startError)}</span>}
      </div>
    );
  }
  if (summary.error instanceof ApiError && summary.error.status === 401) {
    // Token unknown to the server (deleted session): forget it.
    return (
      <div className="banner warn">
        Trial session not found. <button type="button" className="link" onClick={dropGuest}>Dismiss</button>
      </div>
    );
  }
  if (!summary.data) return null;
  const days = Math.floor(summary.data.remainingSeconds / 86400);
  const hours = Math.floor((summary.data.remainingSeconds % 86400) / 3600);
  return (
    <div className="banner">
      You are trying the app as a Guest — {plural(days, 'day')} {plural(hours, 'hour')} left,{' '}
      {plural(summary.data.mealPlans, 'meal plan')} saved.{' '}
      Trial meal plans are not added to an account; <Link to="/register">create an account</Link> to make plans that
      do not expire.
    </div>
  );
}
