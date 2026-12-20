import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), getHealth: vi.fn(), putHealth: vi.fn(), calculate: vi.fn() }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  profileApi: api,
}));
import { DEFAULT_HEALTH } from '../forms';
import { ProfilePage } from './ProfilePage';

afterEach(cleanup);

describe('Health profile: empty number fields (#7)', () => {
  beforeEach(() => {
    for (const mock of Object.values(api)) mock.mockReset().mockReturnValue(new Promise(() => {}));
    api.getHealth.mockRejectedValue(new ApiError(404, 'not_found', 'x'));
    render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><ProfilePage /></QueryClientProvider></MemoryRouter>);
  });
  // The form opens once the server has said that there is no profile yet (L17).
  // Ch.148: nothing is filled in for the person; type a whole body first.
  const BODY = { gender: 'female', age: 28, heightCm: 160, weightKg: 55 };
  beforeEach(async () => {
    await screen.findByLabelText('Weight (kg, 30–300)');
    fireEvent.change(screen.getByLabelText('Gender'), { target: { value: BODY.gender } });
    fireEvent.change(screen.getByLabelText('Age (18–45)'), { target: { value: String(BODY.age) } });
    fireEvent.change(screen.getByLabelText('Height (cm, 120–230)'), { target: { value: String(BODY.heightCm) } });
    fireEvent.change(screen.getByLabelText('Weight (kg, 30–300)'), { target: { value: String(BODY.weightKg) } });
  });
  const click = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  it.each(['Age (18–45)', 'Height (cm, 120–230)', 'Weight (kg, 30–300)'])('keeps "%s" empty and sends neither Preview nor Save', async (name) => {
    const input = screen.getByLabelText(name) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect.soft(input.value).toBe('');
    await click('Preview');
    expect.soft(api.calculate).not.toHaveBeenCalled();
    await click('Save profile');
    expect.soft(api.putHealth).not.toHaveBeenCalled();
  });

  it('does not preview a value outside the allowed range', async () => {
    fireEvent.change(screen.getByLabelText('Age (18–45)'), { target: { value: '46' } });
    await click('Preview');
    expect(api.calculate).not.toHaveBeenCalled();
  });

  it('previews the number typed after the field was emptied', async () => {
    const input = screen.getByLabelText('Weight (kg, 30–300)');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.change(input, { target: { value: '60.5' } });
    await click('Preview');
    expect(api.calculate).toHaveBeenCalledWith({ ...DEFAULT_HEALTH, ...BODY, weightKg: 60.5 });
  });
});

describe('Health profile: loading, saving and previewing (L12, L17, ch.84)', () => {
  const metrics = (target: number) => ({
    bmi: 22, bmiCategory: 'Normal', bodyFatPercentage: null, bodyFatCategory: null, bmrKcal: 1300, tdeeKcal: 2000,
    targetDailyCalories: target, calorieFloorApplied: false,
    macroTargets: {
      proteinG: { min: 50, max: 90 }, proteinUpperLimitG: 170, fatG: { min: 45, max: 67 },
      carbohydrateG: { min: 226, max: 327 }, saturatedFatMaxG: 22, sodiumMaxMg: 2000,
    },
    weightProjection: { eventualChangeKg: 0, firstYearChangeKg: 0, eventualBmi: 22, warning: null },
  });
  const saved = { ...DEFAULT_HEALTH, gender: 'female', age: 28, heightCm: 160, weightKg: 71, ...metrics(2100), updatedAt: '2026-12-01T00:00:00.000Z' };
  const show = () => render(
    <MemoryRouter><QueryClientProvider client={new QueryClient()}><ProfilePage /></QueryClientProvider></MemoryRouter>);

  beforeEach(() => {
    for (const mock of Object.values(api)) mock.mockReset().mockReturnValue(new Promise(() => {}));
  });

  it('shows each goal with its kcal/day change, TDEE next to the target, and a link to create a meal plan', async () => {
    api.getHealth.mockResolvedValue(saved);
    show();
    const goal = await screen.findByLabelText(/^Goal/) as HTMLSelectElement;
    expect([...goal.options].map((o) => o.text)).toEqual([
      'Lose weight (−500 kcal/day)', 'Lose weight (mild, −250 kcal/day)', 'Maintain weight (what you use ±5%)',
      // the saved profile is overweight: weight gain is greyed out
      'Gain weight (mild, +250 kcal/day) (not available for your BMI)', 'Gain weight (+500 kcal/day) (not available for your BMI)',
    ]);
    expect(document.querySelector('[data-daily-needs]')?.textContent)
      .toBe('Calories you use per day (TDEE): 2,000 kcal. Target with this goal: 2,100 kcal/day. '
        + 'Meal plans aim for 1,995–2,205 kcal/day (±5%).');
    expect(screen.getByRole('link', { name: 'Create a meal plan' }).getAttribute('href')).toBe('/meal-plans');
    // Edited values have no calculated numbers until Preview.
    fireEvent.change(goal, { target: { value: 'gain_weight' } });
    expect(document.querySelector('[data-daily-needs]')).toBeNull();
  });

  it('shows no form with default values while the saved profile cannot be loaded, then the saved values', async () => {
    api.getHealth.mockRejectedValueOnce(new ApiError(503, 'service_unavailable', 'x')).mockResolvedValue(saved);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('button', { name: 'Save profile' })).toBeNull();
    expect((await screen.findByLabelText('Weight (kg, 30–300)') as HTMLInputElement).value).toBe('71');
    expect(api.putHealth).not.toHaveBeenCalled();
  });

  it('says that the profile was saved, and can preview again afterwards', async () => {
    api.getHealth.mockResolvedValue(saved);
    api.putHealth.mockResolvedValue(saved);
    api.calculate.mockResolvedValue(metrics(1234));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Save profile' }));
    expect((await screen.findByRole('status')).textContent).toBe('Health profile saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('heading', { name: 'Preview (not saved)' })).toBeTruthy();
    expect(screen.queryByText('Health profile saved.')).toBeNull();
    expect(screen.getAllByText('Not available')).toHaveLength(2); // body fat, preview and saved
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Health profile saved.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Preview (not saved)' })).toBeNull();
  });
});

describe('Health profile: no example body (ch.148)', () => {
  it('opens with gender, age, height and weight empty and saves nothing until they are filled', async () => {
    for (const mock of Object.values(api)) mock.mockReset().mockReturnValue(new Promise(() => {}));
    api.getHealth.mockRejectedValue(new ApiError(404, 'not_found', 'x'));
    render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><ProfilePage /></QueryClientProvider></MemoryRouter>);
    const weight = await screen.findByLabelText('Weight (kg, 30–300)') as HTMLInputElement;
    expect(weight.value).toBe('');
    expect((screen.getByLabelText('Age (18–45)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Height (cm, 120–230)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Gender') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.putHealth).not.toHaveBeenCalled();
  });
});
