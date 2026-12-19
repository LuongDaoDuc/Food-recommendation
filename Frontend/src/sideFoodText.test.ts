import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from './i18n';
import { VI } from './locales/vi';
import { SIDE_FOOD_NAMES, SIDE_FOOD_PORTIONS, sideText } from './sideFoodText';

/** The Backend's side food table (generated JSON-like TypeScript), read as text. */
const DATA = readFileSync(join(__dirname, '..', '..', 'Backend', 'src', 'meal-plans', 'side-foods.data.ts'), 'utf8');
const field = (name: string) => new Set([...DATA.matchAll(new RegExp(`^  "${name}": ("(?:[^"\\\\]|\\\\.)*")`, 'gm'))]
  .map((m) => JSON.parse(m[1]) as string));

afterEach(() => act(() => setLang('en')));

describe('side food text (ch.117)', () => {
  it('lists every side food name and portion of the Backend, and only those', () => {
    expect(new Set(SIDE_FOOD_NAMES)).toEqual(field('name'));
    expect(new Set(SIDE_FOOD_PORTIONS)).toEqual(field('portion'));
    expect(SIDE_FOOD_NAMES).toHaveLength(100);
  });

  it('has a Vietnamese text for each, keeping the numbers', () => {
    for (const text of [...SIDE_FOOD_NAMES, ...SIDE_FOOD_PORTIONS]) {
      expect(VI[text], text).toBeTruthy();
      const digits = (s: string) => (s.match(/\d+/g) ?? []).join();
      expect(digits(VI[text]), text).toBe(digits(text));
    }
  });

  it('shows English in English, Vietnamese in Vietnamese', () => {
    expect(sideText('Guava')).toEqual({ text: 'Guava', lang: 'en' });
    act(() => setLang('vi'));
    expect(sideText('Guava')).toEqual({ text: 'Ổi', lang: 'vi' });
    expect(sideText('Not a side food')).toEqual({ text: 'Not a side food', lang: 'en' });
  });
});
