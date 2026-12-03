import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PASSWORD_HINT, PasswordField, passwordProblem } from './passwordField';

afterEach(cleanup);

describe('passwordProblem (same cases as Backend password-policy.spec.ts)', () => {
  it.each(['abcde1!x', `1!${'a'.repeat(126)}`, 'mật khẩu 1!', 'abcdef1_'])('accepts %s', (password) => {
    expect(passwordProblem(password)).toBe('');
  });

  it.each([
    ['abcd1!x', 'Use at least 8 characters.'],
    [`1!${'a'.repeat(127)}`, 'Use at most 128 characters.'],
    ['abcdefg!', 'Add at least one number.'],
    ['abcdefg1', 'Add at least one special character, such as ! or @.'],
    ['abcd efg1', 'Add at least one special character, such as ! or @.'],
    ['mậtkhẩu12', 'Add at least one special character, such as ! or @.'],
    ['mậtkhẩu12'.normalize('NFD'), 'Add at least one special character, such as ! or @.'],
    [' '.repeat(12), 'Add at least one number.'],
  ])('rejects %s', (password, text) => {
    expect(passwordProblem(password)).toBe(text);
  });
});

function Harness({ checkPolicy, onSubmit }: { checkPolicy?: boolean; onSubmit?: () => void }) {
  const [value, setValue] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      <PasswordField label="New password" hint={PASSWORD_HINT} autoComplete="new-password" checkPolicy={checkPolicy}
        value={value} onChange={setValue} />
      <button type="submit">Save</button>
    </form>
  );
}

const field = () => screen.getByLabelText('New password') as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });

describe('PasswordField', () => {
  it('shows and hides the password without submitting the form or losing the text', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    type('abcde1!x');
    expect(field().type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show new password' }));
    expect(field().type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide new password' }));
    expect(field().type).toBe('password');
    expect(field().value).toBe('abcde1!x');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('hides the password again when the form is submitted', () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    type('abcde1!x');
    fireEvent.click(screen.getByRole('button', { name: 'Show new password' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(field().type).toBe('password');
  });

  it('blocks a weak new password until it is fixed', () => {
    const onSubmit = vi.fn();
    render(<Harness checkPolicy onSubmit={onSubmit} />);
    type('abcdefg1');
    expect(field().validationMessage).toBe('Add at least one special character, such as ! or @.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).not.toHaveBeenCalled();
    type('abcdef1!');
    expect(field().validity.valid).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('does not apply the rules to a password that is only being checked', () => {
    render(<Harness />);
    type('old plain');
    expect(field().validity.valid).toBe(true);
  });

  it('links the hint to the input', () => {
    render(<Harness checkPolicy />);
    expect(document.getElementById(field().getAttribute('aria-describedby')!)?.textContent).toBe(PASSWORD_HINT);
  });
});
