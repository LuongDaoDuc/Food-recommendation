import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { t } from './i18n';
import { label } from './ui';

export interface AccountMenuLink { to: string; text: string; preload?: () => void; highlight?: boolean }

/** First letter of the e-mail, the picture of the account in the top bar. */
export const initialOf = (email: string): string => email.trim().charAt(0).toUpperCase() || '?';

/**
 * The account in the top-right corner: a round avatar that opens a small panel
 * with the e-mail, the role, the account pages and Sign out (a disclosure, not
 * an ARIA menu: Tab moves through it, Escape or a click outside closes it).
 */
export function AccountMenu({ email, role, links, busy, onSignOut }: {
  email: string; role: string; links: AccountMenuLink[]; busy: boolean; onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const initial = initialOf(email);
  return (
    <div className="account-menu" ref={box}>
      <button ref={button} type="button" className="avatar-button" aria-expanded={open} aria-controls="account-menu-panel"
        aria-label={t('Account menu')} title={t('Signed in as {email}.', { email })} onClick={() => setOpen(!open)}>
        <span className="avatar" aria-hidden="true">{initial}</span>
        <svg className="chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div id="account-menu-panel" className="account-menu-panel">
          <div className="account-menu-head">
            <span className="avatar large" aria-hidden="true">{initial}</span>
            <div>
              <span className="account-menu-email">{email}</span>
              <span className="account-menu-role">{label(role)}</span>
            </div>
          </div>
          <ul>
            {links.map((link) => (
              <li key={link.to}>
                <Link to={link.to} className={link.highlight ? 'highlight' : undefined} onMouseEnter={link.preload} onFocus={link.preload}>{link.text}</Link>
              </li>
            ))}
          </ul>
          <button type="button" className="account-menu-signout" disabled={busy}
            onClick={() => { setOpen(false); onSignOut(); }}>{t('Sign out')}</button>
        </div>
      )}
    </div>
  );
}
