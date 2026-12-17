import { GOALS } from './api/endpoints';

type Goal = (typeof GOALS)[number];
export type BmiGroup = 'Underweight' | 'Normal' | 'Overweight' | 'Obese';

/** Must match ALLOWED_GOALS in Backend nutrition.calculator.ts (the server checks again). */
export const ALLOWED_GOALS: Record<BmiGroup, readonly Goal[]> = {
  Underweight: ['maintain', 'gain_weight_mild', 'gain_weight'],
  Normal: ['lose_weight_mild', 'maintain', 'gain_weight_mild', 'gain_weight'],
  Overweight: ['lose_weight', 'lose_weight_mild', 'maintain'],
  Obese: ['lose_weight', 'lose_weight_mild', 'maintain'],
};

/** Unrounded BMI, as the server uses it; null while height or weight is not a usable number. */
export function bmiOf(heightCm: number, weightKg: number): number | null {
  if (!(heightCm > 0) || !(weightKg > 0)) return null;
  const m = heightCm / 100;
  return weightKg / (m * m);
}

/** WHO adult groups; same thresholds as bmiCategory in Backend nutrition.calculator.ts. */
export function bmiGroup(bmi: number): BmiGroup {
  if (bmi < 18.5) return 'Underweight';
  if (bmi < 25) return 'Normal';
  if (bmi < 30) return 'Overweight';
  return 'Obese';
}

export const isGoalAllowed = (goal: string, group: BmiGroup): boolean =>
  (ALLOWED_GOALS[group] as readonly string[]).includes(goal);
