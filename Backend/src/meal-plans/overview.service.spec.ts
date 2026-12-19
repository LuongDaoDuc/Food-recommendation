import { ESTIMATED_MICRONUTRIENTS } from '../ml/ml.types';
import { nutrientShortDays } from './overview.service';

describe('nutrientShortDays (ch.126)', () => {
  const estimate = (amounts: Record<string, number | null>) => ({
    source: 'usda_fdc_estimate' as const,
    perServing: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, key in amounts ? amounts[key] : 1000])),
  });
  const recipes = [
    { id: 1, name: 'a', calories: 400, estimatedMicronutrients: estimate({ iron: 4, vitaminD: null }) },
    { id: 2, name: 'b', calories: 400, estimatedMicronutrients: estimate({ iron: 2 }) },
    { id: 3, name: 'c', calories: 400, estimatedMicronutrients: null },
  ] as any[];
  const plan = (days: number[][], servings = 1) => ({
    days: days.length,
    sideFoods: { version: 1, share: 0.1, goals: { iron: 8, vitaminD: 15, calcium: 900 }, upperLimits: {}, days: [] },
    items: days.flatMap((ids, dayIndex) => ids.map((recipeId, position) => ({ dayIndex, position, recipeId, servings }))),
  }) as any;

  it('counts a day for a nutrient only when every dish has a number for it', () => {
    // Day 1: iron 6 of 8, no vitamin D number. Day 2 has a dish without an estimate. Day 3: iron 4, vitamin D 2000.
    const result = nutrientShortDays([plan([[1, 2], [1, 3], [2, 2]])], recipes);
    expect(result).toEqual({ plans: 1, days: 2, nutrients: [{ nutrient: 'iron', shortDays: 2, days: 2 }] });
  });

  it('counts servings, and says nothing about plans without stored needs', () => {
    expect(nutrientShortDays([plan([[1, 2]], 1.5)], recipes).nutrients).toEqual([]);
    expect(nutrientShortDays([{ ...plan([[1, 2]]), sideFoods: null }], recipes)).toEqual({ plans: 1, days: 0, nutrients: [] });
  });
});
