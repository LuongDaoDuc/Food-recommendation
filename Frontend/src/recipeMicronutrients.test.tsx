import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { MicronutrientNeed, PlanDayMicronutrients, RecipeDetail } from './api/endpoints';
import { amountText, DayMicronutrients, EstimatedMicronutrients } from './recipeMicronutrients';

afterEach(cleanup);

const recipe: RecipeDetail = {
  id: 43, name: 'test stew', minutes: 30, category: 'main_dish', calories: 300,
  nutritionPdv: {}, dietary: {}, ingredients: [], tags: [], ratingsCount: 0,
  description: '', steps: [], yieldText: null, nutrition: null,
  ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
  estimatedMicronutrients: {
    source: 'usda_fdc_estimate',
    perServing: {
      vitaminA: 135, vitaminC: 0.0709, vitaminD: null, vitaminE: 0.87, vitaminB6: 0.0951, folate: 33.4,
      vitaminB12: 0.537, calcium: 118, iron: 1.43, magnesium: 41.2, zinc: 0.949, potassium: 262,
    },
  },
};

const show = (r: RecipeDetail) => render(<MemoryRouter><EstimatedMicronutrients recipe={r} /></MemoryRouter>);

describe('EstimatedMicronutrients (ch.101)', () => {
  it('shows 12 nutrients per serving, labelled as estimated, unknown ones as not known', () => {
    show(recipe);
    expect(screen.getByRole('heading', { name: 'Vitamins and minerals (estimated)' })).toBeTruthy();
    const rows = document.querySelectorAll('[data-nutrient]');
    expect(rows).toHaveLength(12);
    expect(document.querySelector('[data-nutrient="sodium"]')).toBeNull();
    const cell = (name: string) => within(screen.getByRole('row', { name: new RegExp(`^${name}`) })).getByRole('cell').textContent;
    expect(cell('Vitamin A')).toBe('135 µg');
    expect(cell('Vitamin C')).toBe('0.07 mg');
    expect(cell('Vitamin D')).toBe('Not known');
    expect(cell('Iron')).toBe('1.43 mg');
  });

  it('explains the estimate and its limits with the ⓘ button', () => {
    show(recipe);
    fireEvent.click(screen.getByRole('button', { name: /Estimated vitamins and minerals of a recipe/ }));
    expect(screen.getByText(/These are estimates, not measurements/)).toBeTruthy();
  });

  it('shows nothing without an estimate', () => {
    show({ ...recipe, estimatedMicronutrients: null });
    expect(document.querySelector('[data-estimated-micronutrients]')).toBeNull();
  });
});

describe('DayMicronutrients (ch.102)', () => {
  const day: PlanDayMicronutrients = {
    dayIndex: 0, dishes: 3, dishesWithEstimate: 2,
    estimatedFromDishesWithEstimate: {
      vitaminA: 270, vitaminC: 12.5, vitaminD: 0, vitaminE: 1.74, vitaminB6: 0.19, folate: 66.8,
      vitaminB12: 1.07, calcium: 236, iron: 2.86, magnesium: 82.4, zinc: 1.9, potassium: 524,
    },
  };
  const showDay = (d: PlanDayMicronutrients) => render(<DayMicronutrients day={d} />);

  it('counts the dishes with an estimate and never compares the sum with the needs', () => {
    showDay(day);
    expect(screen.getByText('Vitamins and minerals (dishes with an estimate: 2/3)')).toBeTruthy();
    expect(screen.getByText(/Dishes without an estimate are not counted/)).toBeTruthy();
    expect(screen.getByText(/The plan is not checked against your needs/)).toBeTruthy();
    const items = document.querySelectorAll('[data-nutrient]');
    expect(items).toHaveLength(12);
    expect(document.querySelector('[data-nutrient="iron"] dd')?.textContent).toBe('2.86 mg');
    expect(document.querySelector('[data-nutrient="vitaminA"] dd')?.textContent).toBe('270 µg');
    // A list, not a table: tests count the dish rows of a day (tbody tr).
    expect(document.querySelector('[data-day-micronutrients] table')).toBeNull();
    expect(document.body.textContent).not.toMatch(/meets|enough/i);
  });

  it('says so when no dish has an estimate, and shows nothing for an empty day', () => {
    showDay({ ...day, dishesWithEstimate: 0, estimatedFromDishesWithEstimate: {} });
    expect(screen.getByText('Vitamins and minerals (dishes with an estimate: 0/3)')).toBeTruthy();
    expect(screen.getByText('No dish of this day has estimated vitamins and minerals.')).toBeTruthy();
    expect(document.querySelector('[data-nutrient]')).toBeNull();
    cleanup();
    showDay({ ...day, dishes: 0, dishesWithEstimate: 0 });
    expect(document.querySelector('[data-day-micronutrients]')).toBeNull();
  });
});

describe('DayMicronutrients with the needs (ch.112)', () => {
  const day: PlanDayMicronutrients = {
    dayIndex: 0, dishes: 3, dishesWithEstimate: 2, sideFoods: 1,
    estimatedFromDishesWithEstimate: {
      vitaminA: 900, vitaminC: 12.5, vitaminD: 18, vitaminE: 1.74, vitaminB6: 0.19, folate: 66.8,
      vitaminB12: 1.07, calcium: 2600, iron: 2.86, magnesium: 82.4, zinc: 1.9, potassium: 524,
    },
  };
  const needs: MicronutrientNeed[] = [
    { nutrient: 'vitaminA', need: 700, kind: 'rda', upperLimit: null, upperLimitScope: 'preformed_only', scopedUpperLimit: 3000 },
    { nutrient: 'vitaminC', need: 75, kind: 'rda', upperLimit: 2000, upperLimitScope: 'total', scopedUpperLimit: 2000 },
    { nutrient: 'vitaminD', need: 15, kind: 'rda', upperLimit: 100 },
    { nutrient: 'calcium', need: 1000, kind: 'rda', upperLimit: 2500, upperLimitScope: 'total', scopedUpperLimit: 2500 },
    { nutrient: 'potassium', need: 2600, kind: 'ai', upperLimit: null, upperLimitScope: null, scopedUpperLimit: null },
  ];

  it('shows each nutrient against its need and upper limit, closed unless an amount is above its limit (ch.145)', () => {
    render(<DayMicronutrients day={day} needs={needs} />);
    const box = document.querySelector('[data-day-micronutrients]') as HTMLDetailsElement;
    // calcium is above its upper limit, so the box is open and the summary says so
    expect(box.open).toBe(true);
    expect(box.querySelector('summary')!.textContent).toBe('Vitamins and minerals: 3 of 5 reach your need 1 above the upper limit');
    expect(box.querySelector('.note-list')!.textContent).toContain('Dishes with an estimate: 2/3; side foods: 1.');
    const row = (key: string) => box.querySelector(`[data-nutrient="${key}"]`)!;
    const lines = (key: string) => [...row(key).querySelectorAll('dd > span')].map((s) => s.textContent);
    // vitamin D comes from an older Backend (no scope fields)
    expect(lines('vitaminD')).toEqual(['Need reached', 'Need 15–100 µg']);
    expect(lines('vitaminC')).toEqual(['17% of the need', 'Need 75–2,000 mg']);
    // ch.114: every limit is shown; ch.115: a partial one on its own line, never compared
    expect(lines('vitaminA')).toEqual(['Need reached', 'Need at least 700 µg', 'Limit 3,000 µg for retinol only']);
    expect(row('vitaminA').className).toBe('macro');
    expect(lines('potassium')).toEqual(['20% of the need', 'Need at least 2,600 mg', 'No upper limit set by the source']);
    // only going over an upper limit is marked; below the need is not (known part only)
    expect(row('calcium').className).toBe('macro out');
    expect(lines('calcium')[0]).toBe('Above the upper limit');
    expect(row('vitaminC').className).toBe('macro');
    expect(box.textContent).toContain('Dishes without an estimate count as 0');
    // ch.115: about three significant digits
    expect(row('vitaminC').querySelector('b')!.textContent).toBe('12.5 mg');
    // ch.118: no UL for potassium, so people with kidney problems are told to ask their doctor
    expect(box.querySelector('[data-potassium-note]')!.textContent).toContain('ask your doctor how much potassium to eat');
    // the note links straight to the MedlinePlus page and no longer repeats 'no upper limit'
    const note = box.querySelector('[data-potassium-note]')!;
    expect(note.querySelector('a')!.getAttribute('href')).toBe('https://medlineplus.gov/ency/article/001179.htm');
    expect(note.textContent).not.toContain('upper limit');
    // ch.120: the deficiency note is on every day too
    const deficiency = box.querySelector('[data-deficiency-note]')!;
    expect(deficiency.textContent).toContain('ask your doctor');
    expect(deficiency.querySelector('a')!.getAttribute('href')).toBe('https://medlineplus.gov/ency/article/002399.htm');
  });

  it('is closed when no amount is above its upper limit (ch.145)', () => {
    render(<DayMicronutrients day={{ ...day, estimatedFromDishesWithEstimate: { ...day.estimatedFromDishesWithEstimate, calcium: 900 } }} needs={needs} />);
    const box = document.querySelector('[data-day-micronutrients]') as HTMLDetailsElement;
    expect(box.open).toBe(false);
    expect(box.querySelector('summary')!.textContent).toBe('Vitamins and minerals: 2 of 5 reach your need');
  });

  it('draws the band to an upper limit only when it covers all food (ch.115)', () => {
    render(<DayMicronutrients day={day} needs={needs} />);
    const band = (key: string) => document.querySelector(`[data-nutrient="${key}"] .band`) as HTMLElement;
    const end = (el: HTMLElement) => parseFloat(el.style.left) + parseFloat(el.style.width);
    // vitamin A: limit only for retinol, so the band runs to the end of the bar
    expect(end(band('vitaminA'))).toBeCloseTo(100);
    expect(end(band('potassium'))).toBeCloseTo(100);
    // vitamin C: 75 to 2,000 mg on a bar to 2,100 mg
    expect(end(band('vitaminC'))).toBeCloseTo((2000 / 2100) * 100);
  });

  it('rounds amounts to about three significant digits (ch.115)', () => {
    expect(amountText(4035.4)).toBe('4,035');
    expect(amountText(290.07)).toBe('290');
    expect(amountText(26.72)).toBe('26.7');
    expect(amountText(9.22)).toBe('9.22');
  });

  it('keeps the plain sums for plans without needs', () => {
    render(<DayMicronutrients day={day} needs={null} />);
    expect(document.querySelector('.micronutrient-needs')).toBeNull();
    expect(document.querySelector('.micronutrient-sum')).toBeTruthy();
  });
});
