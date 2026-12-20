import { cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HealthDraft } from './api/endpoints';
import { bmiGroup, bmiOf } from './bmiGoals';
import { DEFAULT_HEALTH, HealthFields } from './forms';
import { setLang } from './i18n';
import { VI } from './locales/vi';
import { mealLayoutNote } from './mealLayout';

afterEach(() => { cleanup(); setLang('en'); });

function Form({ start }: { start: HealthDraft }) {
  const [value, setValue] = useState(start);
  return <form><HealthFields value={value} onChange={setValue} /></form>;
}
const goalSelect = () => screen.getByRole('combobox', { name: /Goal/ }) as HTMLSelectElement;
const option = (value: string) =>
  Array.from(goalSelect().options).find((o) => o.value === value) as HTMLOptionElement;

describe('BMI and goals', () => {
  it('uses the WHO thresholds on the unrounded BMI, like the server', () => {
    expect(bmiGroup(bmiOf(160, 47.3)!)).toBe('Underweight'); // 18.48
    expect(bmiGroup(bmiOf(160, 47.4)!)).toBe('Normal'); // 18.52
    expect(bmiGroup(bmiOf(160, 64.1)!)).toBe('Overweight'); // 25.04
    expect(bmiGroup(bmiOf(160, 76.9)!)).toBe('Obese'); // 30.04
    expect(bmiOf(0, 50)).toBeNull();
  });

  it('turns off weight loss and asks to see a doctor when BMI is below 18.5', () => {
    render(<Form start={{ ...DEFAULT_HEALTH, heightCm: 170, weightKg: 50 }} />); // 17.3
    expect(option('lose_weight').disabled).toBe(true);
    expect(option('lose_weight_mild').disabled).toBe(true);
    expect(option('maintain').disabled).toBe(false);
    expect(option('gain_weight').disabled).toBe(false);
    const warning = document.querySelector('[data-underweight-warning]')!;
    expect(warning.textContent).toContain('Your BMI is 17.3, below 18.5 (underweight).');
    expect(warning.textContent).toContain('see a doctor');
  });

  it('says "severe thinness" below BMI 16', () => {
    render(<Form start={{ ...DEFAULT_HEALTH, heightCm: 170, weightKg: 44 }} />); // 15.2
    expect(document.querySelector('[data-underweight-warning]')!.textContent).toContain('severe thinness');
  });

  it('blocks the form when the chosen goal no longer suits the BMI', () => {
    render(<Form start={{ ...DEFAULT_HEALTH, heightCm: 170, weightKg: 50, goal: 'lose_weight_mild' }} />);
    expect(goalSelect().validity.valid).toBe(false);
    expect(document.querySelector('[data-goal-blocked]')).not.toBeNull();
  });

  it('shows no warning for a normal BMI and keeps its goals open', () => {
    render(<Form start={{ ...DEFAULT_HEALTH, heightCm: 160, weightKg: 55 }} />); // 21.5
    expect(document.querySelector('[data-underweight-warning]')).toBeNull();
    expect(option('lose_weight_mild').disabled).toBe(false);
    expect(option('lose_weight').disabled).toBe(true); // overweight/obese only
    expect(goalSelect().validity.valid).toBe(true);
  });

  it('is translated into Vietnamese', () => {
    setLang('vi');
    render(<Form start={{ ...DEFAULT_HEALTH, heightCm: 170, weightKg: 50 }} />);
    expect(document.querySelector('[data-underweight-warning]')!.textContent).toContain(VI['Your BMI is {bmi}, below 18.5 (underweight).'].replace('{bmi}', '17,3'));
  });
});

describe('meals per day note', () => {
  it('names main meals and snacks', () => {
    expect(mealLayoutNote(3)!.summary).toBe('3 main meals: breakfast, lunch and dinner. No snacks.');
    expect(mealLayoutNote(4)!.summary).toBe('4 meals = 3 main meals (breakfast, lunch, dinner) + 1 snack.');
    expect(mealLayoutNote(6)!.summary).toBe('6 meals = 3 main meals (breakfast, lunch, dinner) + 3 snacks.');
    expect(mealLayoutNote(6)!.order).toContain('Breakfast 20% → Snack 10% → Lunch 30% → Snack 10% → Dinner 25% → Snack 5%');
    expect(mealLayoutNote(7)).toBeNull();
  });

  it('is translated into Vietnamese', () => {
    setLang('vi');
    expect(mealLayoutNote(6)!.summary)
      .toBe(VI['{n} meals = 3 main meals (breakfast, lunch, dinner) + {k} snacks.'].replace('{n}', '6').replace('{k}', '3'));
  });
});
