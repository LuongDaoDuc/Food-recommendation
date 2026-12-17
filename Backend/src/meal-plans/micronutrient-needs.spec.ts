import { micronutrientTargets } from '../nutrition/micronutrients';
import { planMicronutrientGoals } from './meal-planner';
import { planMicronutrientNeeds } from './meal-plans.service';
import { sideFoodUpperLimits, type StoredSideFoods } from './side-foods';

describe('micronutrient needs shown with a plan (ch.112)', () => {
  const targets = micronutrientTargets({ gender: 'female', age: 30 } as never);
  const stored: StoredSideFoods = {
    version: 1,
    share: 0.1,
    goals: planMicronutrientGoals(targets),
    upperLimits: sideFoodUpperLimits(targets),
    days: [],
  };

  it('gives the stored need of each of the 12 nutrients, RDA or AI', () => {
    const needs = planMicronutrientNeeds(stored)!;
    expect(needs).toHaveLength(12);
    const byKey = Object.fromEntries(needs.map((n) => [n.nutrient, n]));
    for (const target of targets.targets) {
      if (byKey[target.nutrient]) expect(byKey[target.nutrient].need).toBe(target.amount);
    }
    expect(byKey.potassium.kind).toBe('ai');
    expect(byKey.vitaminD.kind).toBe('rda');
  });

  it('shows an upper limit only where it covers the whole intake from food', () => {
    const byKey = Object.fromEntries(planMicronutrientNeeds(stored)!.map((n) => [n.nutrient, n]));
    expect(byKey.vitaminD.upperLimit).toBeGreaterThan(0);
    expect(byKey.calcium.upperLimit).toBeGreaterThan(0);
    // preformed vitamin A only, synthetic only, supplements only, or none
    for (const key of ['vitaminA', 'vitaminE', 'folate', 'magnesium', 'vitaminB12', 'potassium']) {
      expect(byKey[key].upperLimit).toBeNull();
    }
  });

  it('gives every DRI upper limit with its scope, from the age group of the stored limits (ch.114)', () => {
    for (const age of [16, 30, 60]) {
      const t = micronutrientTargets({ gender: 'male', age } as never);
      const plan: StoredSideFoods = { ...stored, goals: planMicronutrientGoals(t), upperLimits: sideFoodUpperLimits(t) };
      const byKey = Object.fromEntries(planMicronutrientNeeds(plan)!.map((n) => [n.nutrient, n]));
      for (const target of t.targets) {
        const need = byKey[target.nutrient];
        if (!need) continue;
        expect(need.scopedUpperLimit).toBe(target.upperLimit);
        expect(need.upperLimitScope).toBe(target.upperLimit === null ? null : target.upperLimitScope);
        // Only a limit on the whole intake may be compared with the day's amounts.
        expect(need.upperLimit).toBe(target.upperLimitScope === 'total' ? target.upperLimit : null);
      }
    }
    const byKey = Object.fromEntries(planMicronutrientNeeds(stored)!.map((n) => [n.nutrient, n]));
    expect(byKey.vitaminA).toMatchObject({ scopedUpperLimit: 3000, upperLimitScope: 'preformed_only' });
    expect(byKey.magnesium).toMatchObject({ scopedUpperLimit: 350, upperLimitScope: 'supplements_only' });
    expect(byKey.vitaminB12).toMatchObject({ scopedUpperLimit: null, upperLimitScope: null });
  });

  it('leaves a scoped limit out when the stored limits match no age group', () => {
    const byKey = Object.fromEntries(
      planMicronutrientNeeds({ ...stored, upperLimits: { vitaminA: 1234 } })!.map((n) => [n.nutrient, n]),
    );
    expect(byKey.vitaminA.scopedUpperLimit).toBe(1234);
    expect(byKey.folate.scopedUpperLimit).toBeNull();
  });

  it('is null for plans without stored goals', () => {
    expect(planMicronutrientNeeds(null)).toBeNull();
    expect(planMicronutrientNeeds({ ...stored, goals: null })).toBeNull();
  });
});
