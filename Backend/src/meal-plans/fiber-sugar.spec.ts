import { RecipeSummary } from '../ml/ml.types';
import { FIBER_MIN_G_PER_1000_KCAL, fiberSugarLimits } from '../nutrition/nutrition.calculator';
import { fiberSugarDay, offTargets, recipeFiberSugar, summarizeNutrients } from './meal-planner';

describe('fibre and sugar per dish and day (ch.98)', () => {
  it('limits: 14 g per 1,000 kcal of fibre, sugar below 10 % of energy', () => {
    expect(FIBER_MIN_G_PER_1000_KCAL).toBe(14);
    // 2000 kcal: 28 g fibre; 10 % x 2000 / 4 = 50 g sugar.
    expect(fiberSugarLimits(2000)).toEqual({ fiberMinG: 28, sugarMaxG: 50 });
    // 1500 kcal: 21 g; 37.5 -> 38 g.
    expect(fiberSugarLimits(1500)).toEqual({ fiberMinG: 21, sugarMaxG: 38 });
  });

  it('adds the dishes as eaten and advises from unrounded amounts', () => {
    const day = fiberSugarDay(
      [
        { fiberG: 4, sugarG: 10, servings: 1.5 },
        { fiberG: 10, sugarG: 20, servings: 1 },
        { fiberG: 7.9, sugarG: 15, servings: 1 },
      ],
      2000,
      2000,
    );
    // fibre 6 + 10 + 7.9 = 23.9 < 28; sugar 15 + 20 + 15 = 50, not above 50.
    expect(day).toEqual({
      fiberG: 24, sugarG: 50, sugarPct: 10, fiberMinG: 28, sugarMaxG: 50, advice: ['more_fiber'],
    });
  });

  it('flags sugar just above the limit even when the rounded amount equals it', () => {
    const day = fiberSugarDay([{ fiberG: 30, sugarG: 50.2, servings: 1 }], 2000, 2000);
    expect(day.sugarG).toBe(50);
    expect(day.advice).toEqual(['less_sugar']);
  });

  it('gives no amount (and no advice) when one dish has no value', () => {
    const day = fiberSugarDay(
      [{ fiberG: 2, sugarG: null, servings: 1 }, { fiberG: null, sugarG: 80, servings: 1 }],
      1800,
      2000,
    );
    expect(day).toMatchObject({ fiberG: null, sugarG: null, sugarPct: null, advice: [] });
    expect(fiberSugarDay([], 0, 2000)).toMatchObject({ fiberG: null, sugarG: null, sugarPct: null });
  });

  it('takes published grams only; no estimate from %DV', () => {
    const base = { id: 1, name: 'x', calories: 300, nutritionPdv: { sugar_pdv: 40 } } as unknown as RecipeSummary;
    expect(recipeFiberSugar(base)).toEqual({ fiberG: null, sugarG: null });
    const grams = { ...base, nutrition: { fiberG: 3.5, sugarG: -1 } } as unknown as RecipeSummary;
    expect(recipeFiberSugar(grams)).toEqual({ fiberG: 3.5, sugarG: null });
  });

  // ch.99: fibre became a target when the plan has fiberMinG (fiber-target.spec.ts); sugar never is.
  it('sugar is never part of the plan targets; fibre only with fiberMinG', () => {
    const n = { proteinG: 100, fatG: 60, carbohydrateG: 250, saturatedFatG: 15, sodiumMg: 1500 };
    const targets = {
      proteinG: { min: 80, max: 120 }, fatG: { min: 40, max: 70 }, carbohydrateG: { min: 200, max: 300 },
      saturatedFatMaxG: 20, sodiumMaxMg: 2000,
    };
    expect(offTargets(n, targets)).toEqual([]);
    expect(Object.keys(summarizeNutrients(n, targets))).not.toContain('fiberG');
  });
});
