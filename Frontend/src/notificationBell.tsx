import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router';
import { notificationApi } from './api/endpoints';
import { num, t } from './i18n';

/** How often the bell asks for the unread count while the page is open (a team choice). */
export const BELL_POLL_MS = 60_000;

/** Ch.133 (U4): the bell in the top bar; accounts only (guests get no notices). */
export function NotificationBell({ onPreload }: { onPreload?: () => void }) {
  const unread = useQuery({
    queryKey: ['notifications', 'unread'],
    queryFn: notificationApi.unread,
    refetchInterval: BELL_POLL_MS,
    refetchIntervalInBackground: false,
    // A failed count just shows no number; the page itself reports errors.
    retry: false,
  });
  const count = unread.data?.unread ?? 0;
  const label = count === 0 ? t('Notifications') : t('Notifications, {n} unread', { n: num(count) });
  return (
    <NavLink to="/notifications" className="bell" aria-label={label} title={label}
      onMouseEnter={onPreload} onFocus={onPreload} onTouchStart={onPreload}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {count > 0 && <span className="bell-count" aria-hidden="true">{count > 99 ? '99+' : num(count)}</span>}
    </NavLink>
  );
}
