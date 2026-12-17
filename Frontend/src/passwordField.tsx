import { useEffect, useId, useRef, useState } from 'react';
import { t, useLang } from './i18n';

export const PASSWORD_HINT = 'At least 8 characters, with a number and a special character (such as ! or @).';
/** PASSWORD_HINT in the current language. */
export const passwordHint = () => t(PASSWORD_HINT);

/**
 * What is wrong with a NEW password, or '' when it is fine.
 * Keep in step with Backend/src/auth/password-policy.ts, which has the final say.
 */
export function passwordProblem(password: string): string {
  const length = [...password].length;
  if (length < 8) return t('Use at least 8 characters.');
  if (length > 128) return t('Use at most 128 characters.');
  if (!/[0-9]/.test(password)) return t('Add at least one number.');
  if (!/[^\p{L}\p{M}\p{N}\s]/u.test(password)) return t('Add at least one special character, such as ! or @.');
  return '';
}

/**
 * Password input with a Show/Hide button. The button is outside the <label>,
 * so it does not become part of the input's name. The password is hidden
 * again when the form is submitted.
 *
 * `checkPolicy` is only for passwords being set. Never use it for a current
 * password: older accounts may not follow today's rules.
 */
export function PasswordField({ label, value, onChange, autoComplete, hint, checkPolicy = false, maxLength, autoFocus }: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
  checkPolicy?: boolean;
  maxLength?: number;
  autoFocus?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const lang = useLang();

  // An empty field keeps the browser's own "required" message.
  useEffect(() => {
    input.current?.setCustomValidity(checkPolicy && value !== '' ? passwordProblem(value) : '');
  }, [checkPolicy, value, lang]);

  useEffect(() => {
    const form = input.current?.form;
    const hide = () => setVisible(false);
    form?.addEventListener('submit', hide);
    return () => form?.removeEventListener('submit', hide);
  }, []);

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password-input">
        <input ref={input} id={id} type={visible ? 'text' : 'password'} autoComplete={autoComplete} required
          autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={maxLength} autoFocus={autoFocus}
          aria-describedby={hint ? `${id}-hint` : undefined}
          value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" aria-controls={id} onClick={() => setVisible((v) => !v)}>
          <span aria-hidden="true">{visible ? t('Hide') : t('Show')}</span>
          <span className="visually-hidden">{`${visible ? t('Hide') : t('Show')} ${label.toLowerCase()}`}</span>
        </button>
      </div>
      {hint ? <small id={`${id}-hint`}>{hint}</small> : null}
    </div>
  );
}
