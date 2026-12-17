import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { HealthInput, HealthMetrics } from './api/endpoints';
import { MetricsView } from './healthSummary';
import { setLang } from './i18n';
import { VI } from './locales/vi';
import { citedSources, DISCLAIMER, SOURCES, TOPICS, workedExamples } from './methods';
import { MethodsPage } from './pages/MethodsPage';

afterEach(() => {
  cleanup();
  act(() => setLang('en'));
  localStorage.clear();
});

/** Values of the Backend test "matches the Mifflin-St Jeor and Deurenberg formulas" (nutrition.calculator.spec.ts). */
const MAN: HealthInput = { gender: 'male', age: 30, heightCm: 180, weightKg: 80, activityLevel: 'moderate', goal: 'lose_weight_mild' };
const metrics = (over: Partial<HealthMetrics> = {}): HealthMetrics => ({
  bmi: 24.69, bmiCategory: 'Normal', bodyFatPercentage: 20.3, bodyFatCategory: 'Average',
  bmrKcal: 1780, tdeeKcal: 2759, targetDailyCalories: 2509, calorieFloorApplied: false,
  macroTargets: {
    proteinG: { min: 157, max: 157 }, proteinUpperLimitG: 220, fatG: { min: 56, max: 84 },
    carbohydrateG: { min: 282, max: 282 }, saturatedFatMaxG: 28, sodiumMaxMg: 2000,
  },
  weightProjection: { eventualChangeKg: -10.5, firstYearChangeKg: -5.2, eventualBmi: 21.4, warning: null },
  ...over,
});
/** The Backend test "never targets less than the minimum safe daily intake" (TDEE 1316, floor 1200). */
const SMALL: HealthInput = { gender: 'female', age: 45, heightCm: 145, weightKg: 42, activityLevel: 'sedentary', goal: 'lose_weight_mild' };
const SMALL_METRICS = metrics({
  bmi: 19.98, bodyFatPercentage: 28.9, bmrKcal: 940, tdeeKcal: 1316, targetDailyCalories: 1200, calorieFloorApplied: true,
  macroTargets: { ...metrics().macroTargets, fatG: { min: 27, max: 40 }, saturatedFatMaxG: 13 },
});

describe('methods (ch.97): texts and sources', () => {
  const texts = [
    DISCLAIMER,
    ...TOPICS.flatMap((topic) => [topic.title, topic.formula, ...topic.text, ...topic.limits]),
  ];

  it('has a Vietnamese entry for every text, with the same placeholders', () => {
    const missing = texts.filter((text) => !(text in VI));
    expect(missing).toEqual([]);
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const text of texts) expect(names(VI[text]), text).toEqual(names(text));
  });

  it('fills every placeholder of a topic from its own values', () => {
    for (const topic of TOPICS) {
      const vars = topic.vars?.() ?? {};
      for (const text of topic.text) {
        for (const [, name] of text.matchAll(/\{(\w+)\}/g)) expect(vars, `${topic.id}: ${name}`).toHaveProperty(name);
      }
    }
  });

  it('cites only known sources, each with an https link', () => {
    for (const id of citedSources()) expect(SOURCES[id].url).toMatch(/^https:\/\//);
    // Every source in the list is cited somewhere.
    expect(new Set(citedSources())).toEqual(new Set(Object.keys(SOURCES)));
  });
});

describe('workedExamples (ch.97)', () => {
  it('reproduces the Backend numbers with the person\'s values', () => {
    const w = workedExamples(MAN, metrics());
    expect(w.bmi).toBe('80 ÷ 1.8² = 24.69');
    expect(w['body-fat']).toBe('1.20 × 24.69 + 0.23 × 30 − 16.2 = 20.3%');
    expect(w.bmr).toBe('10 × 80 + 6.25 × 180 − 5 × 30 + 5 = 1,780 kcal');
    expect(w.tdee).toBe('1,780 × 1.55 = 2,759 kcal');
    expect(w.target).toBe('2,759 − 250 ≈ 2,509 kcal');
    expect(w.fat).toBe('20% × 2,509 ÷ 9 ≈ 56 g; 30% × 2,509 ÷ 9 ≈ 84 g');
    expect(w['saturated-fat']).toBe('10% × 2,509 ÷ 9 ≈ 28 g');
  });

  it('shows the minimum when it raised the target', () => {
    const w = workedExamples(SMALL, SMALL_METRICS);
    expect(w.bmr).toBe('10 × 42 + 6.25 × 145 − 5 × 45 − 161 = 940.25 kcal');
    expect(w.tdee).toBe('940.25 × 1.4 = 1,316.35 kcal');
    expect(w.target).toBe('1,316.35 − 250 ≈ 1,066 kcal, raised to the minimum of 1,200 kcal');
    expect(w.fat).toBe('20% × 1,200 ÷ 9 ≈ 27 g; 30% × 1,200 ÷ 9 ≈ 40 g');
  });

  it('leaves out every step from the first number that differs from the API', () => {
    const w = workedExamples(MAN, metrics({ bmrKcal: 1781 }));
    expect(Object.keys(w).sort()).toEqual(['bmi', 'body-fat']);
    expect(workedExamples({ ...MAN, activityLevel: 'unknown' }, metrics()).tdee).toBeUndefined();
  });
});

describe('ⓘ buttons in MetricsView (ch.97)', () => {
  const show = (input?: HealthInput) => render(<MemoryRouter><MetricsView m={metrics()} input={input} /></MemoryRouter>);

  it('opens one explanation at a time, with the person\'s numbers and sources', () => {
    show(MAN);
    const bmr = screen.getByRole('button', { name: 'How is this calculated? Basal metabolic rate (BMR)' });
    expect(bmr.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(bmr);
    expect(bmr.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('region', { name: 'Basal metabolic rate (BMR)' });
    expect(bmr.getAttribute('aria-controls')).toBe(panel.id);
    expect(within(panel).getByText('10 × 80 + 6.25 × 180 − 5 × 30 + 5 = 1,780 kcal')).toBeTruthy();
    const links = within(panel).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      SOURCES.mifflin1990.url, SOURCES.frankenfield2005.url, '/methods#bmr',
    ]);
    for (const a of links) expect(a.getAttribute('target')).toBe('_blank');
    // Another ⓘ replaces it; the same one closes it.
    const tdee = screen.getByRole('button', { name: 'How is this calculated? Total daily energy expenditure (TDEE)' });
    fireEvent.click(tdee);
    expect(screen.queryByRole('region', { name: 'Basal metabolic rate (BMR)' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Total daily energy expenditure (TDEE)' }).textContent).toContain('moderate 1.55');
    fireEvent.click(tdee);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('keeps the labels\' text (the icon is drawn) and has no worked numbers without the input', () => {
    show();
    expect(screen.getByText('BMR').textContent).toBe('BMR');
    fireEvent.click(screen.getByRole('button', { name: 'How is this calculated? Body mass index (BMI)' }));
    expect(screen.queryByText('With your numbers:')).toBeNull();
  });

  it('is in Vietnamese when the page is', () => {
    act(() => setLang('vi'));
    show(MAN);
    fireEvent.click(screen.getByRole('button', { name: `${VI['How is this calculated? {topic}'].replace('{topic}', VI['Total daily energy expenditure (TDEE)'])}` }));
    const panel = screen.getByRole('region', { name: VI['Total daily energy expenditure (TDEE)'] });
    expect(panel.textContent).toContain(' 1,4, ');  // decimal comma in the activity factors
    expect(panel.textContent).toContain('1.780 × 1,55 = 2.759 kcal');
  });
});

describe('/methods page (ch.97)', () => {
  it('lists every topic and every cited source once', () => {
    render(<MemoryRouter><MethodsPage /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'How the numbers are calculated' })).toBeTruthy();
    for (const topic of TOPICS) expect(document.getElementById(topic.id)?.querySelector('h2')?.textContent).toBe(topic.title);
    const references = document.querySelectorAll('ol.sources > li');
    expect(references.length).toBe(citedSources().length);
    expect(screen.getByText(DISCLAIMER)).toBeTruthy();
  });
});
