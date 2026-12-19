import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONDITIONS, ConditionNotes, conditionNoteTexts, CONFLICTS, DishLimitedFoods, DoctorConsent, doctorWarningTexts, LIMITED_FOOD_NAMES,
  PlanConditions, POTASSIUM_LIMIT_MG, useDoctorGate,
} from './conditions';
import { DEFAULT_HEALTH, HealthFields } from './forms';
import { setLang } from './i18n';
import { VI } from './locales/vi';
import { citedSources } from './methods';
import { LABELS } from './ui';

afterEach(() => { cleanup(); setLang('en'); });

function Form({ onValue }: { onValue: (conditions: string[] | undefined) => void }) {
  const [value, setValue] = useState(DEFAULT_HEALTH);
  return (
    <MemoryRouter>
      <HealthFields value={value} onChange={(next) => { setValue(next); onValue(next.conditions); }} />
    </MemoryRouter>
  );
}

describe('health conditions (ch.122)', () => {
  it('has the conditions of the Backend, each with a name, a cited source and Vietnamese text', () => {
    const backend = readFileSync('../Backend/src/nutrition/health-conditions.ts', 'utf8')
      .split('HEALTH_CONDITIONS = [')[1].split(']')[0];
    expect(Object.keys(CONDITIONS)).toEqual([...backend.matchAll(/'(\w+)'/g)].map((m) => m[1]));
    for (const [key, { plan, eat, limit, note, sources }] of Object.entries(CONDITIONS)) {
      expect(LABELS[key], key).toBeTruthy();
      expect(sources.length, key).toBeGreaterThan(0);
      for (const [source] of sources) expect(citedSources()).toContain(source);
      for (const sentence of [LABELS[key], plan, eat, limit, ...note].filter(Boolean)) expect(VI[sentence], sentence).toBeTruthy();
    }
  });

  it('starts with none, explains each choice and can be cleared', () => {
    const seen: Array<string[] | undefined> = [];
    const { container } = render(<Form onValue={(v) => seen.push(v)} />);
    expect(container.querySelector('[data-condition-notes]')).toBeNull();
    expect(screen.getByText(/does not replace medical advice/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'High blood pressure' }));
    expect(container.querySelector('[data-condition="hypertension"]')!.textContent).toContain('1,500 mg');
    fireEvent.click(screen.getByRole('button', { name: 'High blood pressure' }));
    expect(seen).toEqual([['hypertension'], []]);
  });

  it('changes plans for every condition, or makes none (ch.128)', () => {
    for (const [key, { plan }] of Object.entries(CONDITIONS)) {
      expect(plan, key).toMatch(/keep|avoid|prefer|left out|leave out|get 50|No meal plan is made/);
      expect(plan, key).not.toMatch(/not adjusted/);
    }
  });

  it('gives the same notes as lines for the downloaded files', () => {
    const lines = conditionNoteTexts(['gout', 'unknown']);
    expect(lines.slice(0, 3)).toEqual([
      `Gout, In your plans: ${CONDITIONS.gout.plan}`, `Gout, Eat more: ${CONDITIONS.gout.eat}`, `Gout, Eat less: ${CONDITIONS.gout.limit}`,
    ]);
    expect(lines.at(-1)).toContain('Plans only check for the foods named');
    expect(conditionNoteTexts(['unknown'])).toEqual([]);
  });

  it('shows what to eat and limit for each condition, and says when advice can disagree (ch.123)', () => {
    const { container, rerender } = render(<ConditionNotes conditions={['iron_deficiency']} />);
    expect([...container.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['In your plans', 'Eat more', 'Eat less', 'Keep in mind', 'Sources']);
    expect(container.querySelectorAll('.condition-sources a')).toHaveLength(2);
    expect(container.textContent).not.toContain('can disagree');
    rerender(<ConditionNotes conditions={['iron_deficiency', 'cardiovascular']} />);
    expect(container.querySelectorAll('[data-condition]')).toHaveLength(2);
    expect(container.textContent).toContain('can disagree');
  });

  it('asks for a doctor with three conditions, or two that disagree (ch.127)', () => {
    expect(doctorWarningTexts(['hypertension', 'gout'])).toEqual([]);
    // The type of stone does not count as one more condition.
    expect(doctorWarningTexts(['gout', 'kidney_stones', 'calcium_oxalate_stones'])).toEqual([]);
    // Kidney disease alone is enough; its stage is not one more condition (ch.128).
    expect(doctorWarningTexts(['chronic_kidney_disease', 'ckd_stage_3_5'])).toHaveLength(3);
    // Pairs with the same text share one line.
    const meat = doctorWarningTexts(['hypertension', 'type2_diabetes', 'iron_deficiency']);
    expect(meat).toHaveLength(4);
    expect(meat[3]).toContain('Iron-deficiency anaemia + High blood pressure + Type 2 diabetes: Red meat is rich in iron');
    expect(doctorWarningTexts(['hypertension', 'gout', 'fatty_liver']).join(' ')).toContain('You chose 3 health conditions');
    const two = doctorWarningTexts(['iron_deficiency', 'chronic_kidney_disease']);
    expect(two.at(-1)).toContain('Iron-deficiency anaemia + Chronic kidney disease: Red meat is rich in iron');
    expect(two.join(' ')).not.toContain('You chose');
    expect(conditionNoteTexts(['iron_deficiency', 'gout'])[0]).toContain('See a doctor');
    for (const { text } of CONFLICTS) expect(VI[text], text).toBeTruthy();
    for (const name of LIMITED_FOOD_NAMES) expect(VI[name], name).toBeTruthy();
  });

  it('locks until the box is ticked, and again when the conditions change (ch.127)', () => {
    function Gate({ conditions }: { conditions: string[] }) {
      const gate = useDoctorGate(conditions);
      return <><DoctorConsent gate={gate} /><button disabled={gate.locked}>go</button></>;
    }
    const locked = () => (screen.getByRole('button') as HTMLButtonElement).disabled;
    const { rerender } = render(<Gate conditions={['gout', 'iron_deficiency']} />);
    expect(locked()).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(locked()).toBe(false);
    rerender(<Gate conditions={['gout', 'iron_deficiency', 'hypertension']} />);
    expect(locked()).toBe(true);
    rerender(<Gate conditions={['chronic_kidney_disease', 'ckd_dialysis']} />);
    expect(locked()).toBe(true);
    expect(screen.queryByRole('checkbox')).toBeNull();
    rerender(<Gate conditions={['gout']} />);
    expect(locked()).toBe(false);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('asks for the type of stone or the stage only with its condition (ch.127-128)', () => {
    const seen: Array<string[] | undefined> = [];
    const { container } = render(<Form onValue={(v) => seen.push(v)} />);
    expect(screen.queryByLabelText(/Type of your kidney stones/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Kidney stones' }));
    fireEvent.change(screen.getByLabelText(/Type of your kidney stones/), { target: { value: 'uric_acid_stones' } });
    fireEvent.change(screen.getByLabelText(/Type of your kidney stones/), { target: { value: 'calcium_oxalate_stones' } });
    expect([...container.querySelectorAll('[data-condition]')].map((box) => box.getAttribute('data-condition'))).toEqual(['calcium_oxalate_stones']);
    fireEvent.click(screen.getByRole('button', { name: 'Kidney stones' }));
    expect(seen).toEqual([['kidney_stones'], ['kidney_stones', 'uric_acid_stones'], ['kidney_stones', 'calcium_oxalate_stones'], []]);
  });

  it('takes the amount of potassium a doctor gave, and drops it with its tick (ch.129)', () => {
    const seen: Array<number | null | undefined> = [];
    function WithLimit() {
      const [value, setValue] = useState(DEFAULT_HEALTH);
      return <MemoryRouter><HealthFields value={value} onChange={(next) => { setValue(next); seen.push(next.potassiumLimitMg); }} /></MemoryRouter>;
    }
    render(<WithLimit />);
    const amount = () => screen.queryByLabelText(/Most potassium a day, from your doctor/) as HTMLInputElement | null;
    fireEvent.click(screen.getByRole('button', { name: 'Chronic kidney disease' }));
    expect(amount()).toBeNull();
    fireEvent.click(screen.getByLabelText('Less potassium'));
    expect(amount()!.value).toBe('');
    expect(amount()!.required).toBe(false);
    const backend = readFileSync('../Backend/src/nutrition/health-conditions.ts', 'utf8');
    expect(backend).toContain(`min: ${POTASSIUM_LIMIT_MG.min}, max: ${POTASSIUM_LIMIT_MG.max}`);
    expect([amount()!.min, amount()!.max]).toEqual(['1000', '5000']);
    fireEvent.change(amount()!, { target: { value: '2000' } });
    expect(seen.at(-1)).toBe(2000);
    fireEvent.change(amount()!, { target: { value: '' } });
    expect(seen.at(-1)).toBeNull();
    fireEvent.change(amount()!, { target: { value: '2500' } });
    fireEvent.click(screen.getByLabelText('Less potassium'));
    expect(seen.at(-1)).toBeNull();
    fireEvent.click(screen.getByLabelText('Less potassium'));
    expect(amount()!.value).toBe('');
  });

  it('asks what the doctor said about potassium and phosphorus only with kidney disease (ch.128)', () => {
    const seen: Array<string[] | undefined> = [];
    const { container } = render(<Form onValue={(v) => seen.push(v)} />);
    expect(screen.queryByLabelText('Less potassium')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chronic kidney disease' }));
    fireEvent.change(screen.getByLabelText(/Stage of your kidney disease/), { target: { value: 'ckd_stage_3_5' } });
    fireEvent.click(screen.getByLabelText('Less potassium'));
    fireEvent.click(screen.getByLabelText('Less phosphorus'));
    expect(seen.at(-1)).toEqual(['chronic_kidney_disease', 'ckd_stage_3_5', 'ckd_limit_potassium', 'ckd_limit_phosphorus']);
    expect([...container.querySelectorAll('[data-condition]')].map((box) => box.getAttribute('data-condition')))
      .toEqual(['ckd_stage_3_5', 'ckd_limit_potassium', 'ckd_limit_phosphorus']);
    // Advice is not one more condition.
    expect(container.textContent).not.toContain('You chose');
    expect(container.textContent).not.toContain('can disagree');
    fireEvent.change(screen.getByLabelText(/Stage of your kidney disease/), { target: { value: 'ckd_dialysis' } });
    expect(seen.at(-1)).toEqual(['chronic_kidney_disease', 'ckd_dialysis']);
    expect(screen.queryByLabelText('Less potassium')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Stage of your kidney disease/), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Less phosphorus'));
    fireEvent.click(screen.getByRole('button', { name: 'Chronic kidney disease' }));
    expect(seen.at(-1)).toEqual([]);
  });

  it('names the foods to limit under the dish that has them (ch.127)', () => {
    const limited = [{ recipeId: 1, condition: 'gout', foods: ['Beef', 'Alcohol'] }];
    const { container, rerender } = render(<DishLimitedFoods limited={limited} recipeId={1} />);
    expect(container.textContent).toBe('Gout, eat less: Beef, Alcohol');
    rerender(<DishLimitedFoods limited={limited} recipeId={2} />);
    expect(container.textContent).toBe('');
  });

  it('repeats the notes with the plan, and shows nothing without conditions', () => {
    const { container, rerender } = render(<MemoryRouter><PlanConditions conditions={['type2_diabetes']} /></MemoryRouter>);
    expect(container.textContent).toContain('insulin');
    rerender(<MemoryRouter><PlanConditions conditions={[]} /></MemoryRouter>);
    expect(container.textContent).toBe('');
  });
});
