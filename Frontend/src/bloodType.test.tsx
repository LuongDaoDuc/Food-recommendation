import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BLOOD_TYPE_FOOD_NAMES, BLOOD_TYPE_LIST, BLOOD_TYPE_STUDY, bloodTypeList, BloodTypeNote, DishBloodType } from './bloodType';
import { compactPreferences, DEFAULT_HEALTH, EMPTY_PREFERENCES, HealthFields, PreferencesFields } from './forms';
import { setLang } from './i18n';
import { VI } from './locales/vi';
import { citedSources } from './methods';

afterEach(() => { cleanup(); setLang('en'); });

/** Ch.161: asked with the health details, above the conditions. */
function Form({ onValue }: { onValue: (p: string | null) => void }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <MemoryRouter>
      <HealthFields value={DEFAULT_HEALTH} onChange={() => {}}
        bloodType={{ value, onChange: (next) => { setValue(next); onValue(next); } }} />
    </MemoryRouter>
  );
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
    render(<Form onValue={(p) => seen.push(p)} />);
    const select = screen.getByLabelText('Prefer foods by blood type (optional)');
    fireEvent.change(select, { target: { value: 'AB' } });
    fireEvent.change(select, { target: { value: '' } });
    expect(seen).toEqual(['AB', null]);
    expect(compactPreferences({ ...EMPTY_PREFERENCES, bloodType: 'O' })).toEqual({ bloodType: 'O' });
  });

  it('is not among the food preferences, and comes before the health conditions', () => {
    render(<PreferencesFields value={EMPTY_PREFERENCES} onChange={() => {}} />);
    expect(screen.queryByLabelText('Prefer foods by blood type (optional)')).toBeNull();
    cleanup();
    const { container } = render(<Form onValue={() => {}} />);
    const blood = container.querySelector('[data-blood-type-field]')!;
    const conditions = container.querySelector('[data-conditions-field]')!;
    expect(blood.compareDocumentPosition(conditions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows what the list of the chosen type prefers and limits', () => {
    const { container } = render(<Form onValue={() => {}} />);
    expect(container.querySelector('[data-blood-type-list]')).toBeNull();
    fireEvent.change(screen.getByLabelText('Prefer foods by blood type (optional)'), { target: { value: 'O' } });
    const list = container.querySelector('[data-blood-type-list]')!.textContent!;
    expect(list).toContain('Preferred for type O:');
    expect(list).toContain('Limited for type O:');
    expect(list).toContain('plans never prefer processed meat');
    expect(bloodTypeList('A').recommended).toContain('Tofu');
    expect(bloodTypeList('A').avoid).toContain('Beef');
    expect(bloodTypeList('O').recommended).not.toContain('Hot dogs');
  });

  it('says why the book gives the list and what Wang 2014 measured, with its numbers (ch.167)', () => {
    const { container } = render(<Form onValue={() => {}} />);
    const select = screen.getByLabelText('Prefer foods by blood type (optional)');
    fireEvent.change(select, { target: { value: 'A' } });
    const study = container.querySelector('[data-blood-type-study]')!.textContent!;
    expect(study).toContain('vegetarian diet');
    expect(study).toContain('1,455 young adults');
    expect(study).toContain('no extra benefit');
    const rows = () => [...container.querySelectorAll('[data-blood-type-study-table] tbody tr')].map((row) => row.textContent);
    expect(rows()).toHaveLength(9);
    expect(rows()).toContain('Systolic blood pressure (mm Hg)117.6115.4< 0.001');
    fireEvent.change(select, { target: { value: 'O' } });
    expect(rows()).toEqual(['Triglycerides (mmol/L)1.040.91< 0.001']);
    fireEvent.change(select, { target: { value: 'B' } });
    expect(container.querySelector('[data-blood-type-study]')!.textContent).toContain('not clearly linked');
    expect(Object.keys(BLOOD_TYPE_STUDY)).toEqual(['A', 'B', 'AB', 'O']);
  });

  it('writes the numbers of the study the Vietnamese way', () => {
    setLang('vi');
    const { container } = render(<Form onValue={() => {}} />);
    fireEvent.change(container.querySelector('[data-blood-type-field] select')!, { target: { value: 'O' } });
    const rows = [...container.querySelectorAll('[data-blood-type-study-table] tbody tr')].map((row) => row.textContent);
    expect(rows).toEqual([`${VI['Triglycerides (mmol/L)']}1,040,91< 0,001`]);
  });

  it('has the same marks as the Backend list', () => {
    const backend = readFileSync('../Backend/src/meal-plans/blood-type-foods.ts', 'utf8');
    const rows = [...backend.matchAll(/(\{ \.\.\.)?food\('([^']+)', '[^']+', '([-+/]{4})'/g)]
      .map(([, processed, food, marks]) => (processed ? [food, marks, true] : [food, marks]));
    expect(BLOOD_TYPE_LIST).toEqual(rows);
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
