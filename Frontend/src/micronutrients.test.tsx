import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { MicronutrientTargets } from './api/endpoints';
import { MicronutrientView } from './healthSummary';
import { setLang } from './i18n';
import { VI } from './locales/vi';

afterEach(() => {
  cleanup();
  act(() => setLang('en'));
  localStorage.clear();
});

/** Shape of the Backend micronutrientTargets (ch.100) for a woman aged 25 who trains hard. */
const WOMAN: MicronutrientTargets = {
  standard: 'iom_dri',
  ageGroup: '19-30',
  targets: [
    { nutrient: 'iron', unit: 'mg', basis: 'RDA', amount: 18, upperLimit: 45, upperLimitScope: 'total' },
    { nutrient: 'magnesium', unit: 'mg', basis: 'RDA', amount: 310, upperLimit: 350, upperLimitScope: 'supplements_only' },
    { nutrient: 'vitaminB12', unit: 'µg', basis: 'RDA', amount: 2.4, upperLimit: null, upperLimitScope: null },
    { nutrient: 'potassium', unit: 'mg', basis: 'AI', amount: 2600, upperLimit: null, upperLimitScope: null },
    { nutrient: 'sodium', unit: 'mg', basis: 'AI', amount: 1500, upperLimit: 2000, upperLimitScope: 'who_limit' },
  ],
  notes: ['smokers_vitamin_c', 'vegetarian_iron_zinc', 'pregnancy_not_covered', 'active_female_iron', 'recipes_not_counted'],
};

const show = () => render(<MemoryRouter><MicronutrientView mt={WOMAN} /></MemoryRouter>);

describe('vitamins and minerals (ch.100)', () => {
  it('shows each need from the API with its upper limit and what the limit counts', () => {
    show();
    const row = (nutrient: string) => document.querySelector(`[data-nutrient="${nutrient}"]`) as HTMLElement;
    expect(row('iron').textContent).toBe('Iron18 mg45 mg');
    expect(row('magnesium').textContent).toBe('Magnesium310 mg350 mg (supplements only)');
    expect(row('vitaminB12').textContent).toBe('Vitamin B122.4 µgNot set');
    expect(row('potassium').textContent).toBe('Potassium2,600 mg (adequate intake)Not set');
    expect(row('sodium').textContent).toBe('Sodium1,500 mg (adequate intake)2,000 mg (WHO limit)');
    expect(screen.getByText(/Dietary Reference Intakes for your sex and age group \(19-30 years\)/)).toBeTruthy();
  });

  it('lists the notes the API sent, and opens the explanation with its sources', () => {
    show();
    const notes = [...document.querySelectorAll('[data-note]')].map((li) => li.getAttribute('data-note'));
    expect(notes).toEqual(WOMAN.notes);
    expect(screen.getByText('With hard training, women may need up to 70% more iron than the average requirement.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /How is this calculated\? Vitamins and minerals/ }));
    const panel = document.querySelector('[data-info-panel="micronutrients"]') as HTMLElement;
    const links = within(panel).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining([
      expect.stringContaining('reference-values-vitamins'),
      expect.stringContaining('reference-values-elements'),
      'https://doi.org/10.1016/j.jand.2015.12.006',
    ]));
  });

  it('tells people with a deficiency to ask their doctor, with the MedlinePlus source (ch.120)', () => {
    show();
    const note = document.querySelector('[data-deficiency-note]') as HTMLElement;
    expect(note.textContent).toContain('These needs are for healthy people.');
    expect(note.textContent).toContain('ask your doctor');
    const link = within(note).getByRole('link', { name: 'Read more on MedlinePlus' });
    expect(link.getAttribute('href')).toBe('https://medlineplus.gov/ency/article/002399.htm');
    expect(link.getAttribute('target')).toBe('_blank');
    fireEvent.click(screen.getByRole('button', { name: /How is this calculated\? Vitamins and minerals/ }));
    const panel = document.querySelector('[data-info-panel="micronutrients"]') as HTMLElement;
    const links = within(panel).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining([
      'https://medlineplus.gov/ency/article/002399.htm',
      'https://medlineplus.gov/ency/article/000584.htm',
    ]));
  });

  it('is translated to Vietnamese', () => {
    act(() => setLang('vi'));
    show();
    expect(screen.getByText(VI['Vitamins and minerals per day'])).toBeTruthy();
    expect((document.querySelector('[data-nutrient="iron"]') as HTMLElement).textContent).toContain(VI.Iron);
    expect(screen.getByText(VI['With hard training, women may need up to 70% more iron than the average requirement.'])).toBeTruthy();
  });
});
