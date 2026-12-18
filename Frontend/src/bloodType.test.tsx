import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { BLOOD_TYPE_FOOD_NAMES, BloodTypeNote, DishBloodType } from './bloodType';
import { compactPreferences, EMPTY_PREFERENCES, PreferencesFields } from './forms';
import { setLang } from './i18n';
import { VI } from './locales/vi';
import { citedSources } from './methods';

afterEach(() => { cleanup(); setLang('en'); });

function Form({ onValue, forPlans }: { onValue: (p: typeof EMPTY_PREFERENCES) => void; forPlans?: boolean }) {
  const [value, setValue] = useState(EMPTY_PREFERENCES);
  return <PreferencesFields value={value} forPlans={forPlans} onChange={(next) => { setValue(next); onValue(next); }} />;
}

describe('Blood type food list (ch.122)', () => {
  it('is off by default and says that there is no evidence before the choice', () => {
    render(<Form onValue={() => {}} />);
    const select = screen.getByLabelText('Prefer foods by blood type (optional)') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(screen.getByText(/no scientific evidence/)).toBeTruthy();
    expect(compactPreferences(EMPTY_PREFERENCES)).toEqual({});
  });

  it('sends the chosen type and can be switched off again', () => {
    const seen: Array<string | null> = [];
    render(<Form onValue={(p) => seen.push(p.bloodType)} />);
    const select = screen.getByLabelText('Prefer foods by blood type (optional)');
    fireEvent.change(select, { target: { value: 'AB' } });
    fireEvent.change(select, { target: { value: '' } });
    expect(seen).toEqual(['AB', null]);
    expect(compactPreferences({ ...EMPTY_PREFERENCES, bloodType: 'O' })).toEqual({ bloodType: 'O' });
  });

  it('is left out of the recommendations form, which does not use it', () => {
    render(<Form onValue={() => {}} forPlans={false} />);
    expect(screen.queryByLabelText('Prefer foods by blood type (optional)')).toBeNull();
  });

  it('names the listed foods of a dish, and nothing for a dish without any', () => {
    const foods = { bloodType: 'A', items: [
      { recipeId: 1, recommended: ['Tofu', 'Broccoli'], avoid: ['Potatoes'] }, { recipeId: 2, recommended: [], avoid: [] },
    ] };
    const { container, rerender } = render(<DishBloodType foods={foods} recipeId={1} />);
    expect(container.textContent).toBe('Recommended (type A): Tofu, BroccoliTo avoid (type A): Potatoes');
    rerender(<DishBloodType foods={foods} recipeId={2} />);
    expect(container.textContent).toBe('');
  });

  it('keeps the warning with the plan, in both languages, and cites both studies', () => {
    const { container, unmount } = render(<MemoryRouter><BloodTypeNote type="B" /></MemoryRouter>);
    expect(container.textContent).toContain('no scientific evidence');
    unmount();
    setLang('vi');
    const vi = render(<MemoryRouter><BloodTypeNote type="B" /></MemoryRouter>);
    expect(vi.container.textContent).toContain(VI['There is no scientific evidence that eating by blood type improves health.']);
    expect(citedSources()).toEqual(expect.arrayContaining(['cusack2013', 'wang2014']));
  });

  it('has a Vietnamese name for every food the API can send', () => {
    for (const food of BLOOD_TYPE_FOOD_NAMES) expect(VI[food], food).toBeTruthy();
  });
});
