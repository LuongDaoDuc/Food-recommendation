import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from './i18n';
import { label, rangeText } from './ui';

afterEach(() => setLang('en'));

describe('label (impeccable pass, 2026-12-15)', () => {
  it('never shows a raw snake_case code', () => {
    expect(label('middle_eastern')).toBe('Middle Eastern');
    expect(label('italian')).toBe('Italian');
    expect(label('lose_weight_mild')).toBe('Lose weight (mild)');
  });
  it('uses the Vietnamese name when there is one', () => {
    setLang('vi');
    expect(label('middle_eastern')).not.toBe('middle_eastern');
    expect(label('middle_eastern')).not.toBe('Middle Eastern');
  });
  it('keeps codes that are not snake_case words as they are', () => {
    expect(label('Normal')).toBe('Normal');
    expect(label(null)).toBe('—');
  });
});

describe('rangeText', () => {
  it('shows one amount when both ends are equal', () => {
    expect(rangeText(119, 119, 'g')).toBe('119 g');
    expect(rangeText(42, 63, 'g')).toBe('42–63 g');
  });
});
