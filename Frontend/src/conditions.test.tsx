import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { CONDITIONS, ConditionNotes, conditionNoteTexts, PlanConditions, UnadjustedConditions } from './conditions';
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
      for (const sentence of [LABELS[key], plan, eat, limit, ...note]) expect(VI[sentence], sentence).toBeTruthy();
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

  it('warns above a plan only about conditions it does not follow', () => {
    const { container, rerender } = render(<UnadjustedConditions conditions={['hypertension', 'gout', 'chronic_kidney_disease']} />);
    expect(container.textContent).toContain('This plan is not adjusted for: Gout, Chronic kidney disease.');
    rerender(<UnadjustedConditions conditions={['hypertension', 'iron_deficiency']} />);
    expect(container.textContent).toBe('');
  });

  it('gives the same notes as lines for the downloaded files', () => {
    const lines = conditionNoteTexts(['gout', 'unknown']);
    expect(lines.slice(0, 3)).toEqual([
      'Gout, In your plans: Plans are not adjusted for this.', `Gout, Eat more: ${CONDITIONS.gout.eat}`, `Gout, Eat less: ${CONDITIONS.gout.limit}`,
    ]);
    expect(lines.at(-1)).toContain('Plans do not check dishes against them');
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

  it('repeats the notes with the plan, and shows nothing without conditions', () => {
    const { container, rerender } = render(<MemoryRouter><PlanConditions conditions={['type2_diabetes']} /></MemoryRouter>);
    expect(container.textContent).toContain('insulin');
    rerender(<MemoryRouter><PlanConditions conditions={[]} /></MemoryRouter>);
    expect(container.textContent).toBe('');
  });
});
