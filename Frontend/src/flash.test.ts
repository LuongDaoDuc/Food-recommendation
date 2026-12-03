import { afterEach, describe, expect, it } from 'vitest';
import { flash } from './flash';

describe('flash notice', () => {
  afterEach(() => sessionStorage.clear());

  it('keeps the text until cleared (peek is repeatable for StrictMode double renders)', () => {
    expect(flash.peek()).toBeNull();
    flash.set('Account deleted.');
    expect(flash.peek()).toBe('Account deleted.');
    expect(flash.peek()).toBe('Account deleted.');
    flash.clear();
    expect(flash.peek()).toBeNull();
  });
});
