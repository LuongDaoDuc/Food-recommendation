import { calculateHealthMetrics, SODIUM_MAX_MG } from './nutrition.calculator';
import {
  MICRONUTRIENT_AGE_GROUPS,
  MICRONUTRIENT_INTAKES,
  MICRONUTRIENTS,
  micronutrientAgeGroup,
  micronutrientTargets,
  MicronutrientInput,
} from './micronutrients';

const base: MicronutrientInput = {
  gender: 'female', age: 25, activityLevel: 'moderate', goalAdjustmentKcal: 0, bmi: 22,
};
const amount = (input: MicronutrientInput, nutrient: string) =>
  micronutrientTargets(input).targets.find((target) => target.nutrient === nutrient)!;

describe('micronutrient targets (ch.100, DRI)', () => {
  it('uses the DRI age groups, with 18 in the 14-18 group', () => {
    expect([18, 19, 30, 31, 45, 50, 51, 70, 71].map(micronutrientAgeGroup)).toEqual([
      '14-18', '19-30', '19-30', '31-50', '31-50', '31-50', '51-70', '51-70', '71+',
    ]);
  });

  it('gives the DRI table values for each sex and age', () => {
    expect(amount(base, 'iron')).toMatchObject({ amount: 18, unit: 'mg', basis: 'RDA', upperLimit: 45 });
    expect(amount(base, 'magnesium')).toMatchObject({ amount: 310, upperLimit: 350, upperLimitScope: 'supplements_only' });
    expect(amount({ ...base, age: 35 }, 'magnesium').amount).toBe(320);
    expect(amount({ ...base, gender: 'male', age: 35 }, 'magnesium').amount).toBe(420);
    expect(amount({ ...base, gender: 'male' }, 'iron').amount).toBe(8);
    expect(amount({ ...base, age: 18 }, 'iron').amount).toBe(15);
    expect(amount({ ...base, age: 18 }, 'calcium')).toMatchObject({ amount: 1300, upperLimit: 3000 });
    expect(amount({ ...base, age: 18 }, 'vitaminC')).toMatchObject({ amount: 65, upperLimit: 1800 });
    expect(amount(base, 'vitaminA')).toMatchObject({ amount: 700, unit: 'µg', upperLimit: 3000, upperLimitScope: 'preformed_only' });
    expect(amount(base, 'potassium')).toMatchObject({ amount: 2600, basis: 'AI', upperLimit: null, upperLimitScope: null });
    expect(amount({ ...base, gender: 'male' }, 'potassium').amount).toBe(3400);
    expect(amount(base, 'vitaminB12')).toMatchObject({ amount: 2.4, upperLimit: null });
  });

  it('keeps sodium at the WHO limit used for meal plans', () => {
    for (const group of MICRONUTRIENT_AGE_GROUPS) {
      for (const gender of ['male', 'female'] as const) {
        expect(MICRONUTRIENT_INTAKES[group][gender].sodium).toBe(1500);
      }
    }
    expect(amount(base, 'sodium')).toMatchObject({ basis: 'AI', upperLimit: SODIUM_MAX_MG, upperLimitScope: 'who_limit' });
  });

  it('lists the 13 nutrients, every amount below its upper limit except supplement-only ones', () => {
    for (const group of [18, 25, 40, 60, 75]) {
      for (const gender of ['male', 'female'] as const) {
        const { targets } = micronutrientTargets({ ...base, gender, age: group });
        expect(targets.map((target) => target.nutrient)).toEqual([...MICRONUTRIENTS]);
        for (const target of targets) {
          expect(target.amount).toBeGreaterThan(0);
          // The magnesium UL counts supplements only, so it is below the food RDA (DRI footnote).
          if (target.upperLimit !== null && target.upperLimitScope !== 'supplements_only') {
            expect(target.amount).toBeLessThan(target.upperLimit);
          }
        }
      }
    }
  });

  it('adds notes only where their source applies', () => {
    expect(micronutrientTargets({ ...base, gender: 'male' }).notes).toEqual([
      'smokers_vitamin_c', 'vegetarian_iron_zinc', 'recipes_not_counted',
    ]);
    expect(micronutrientTargets(base).notes).toContain('pregnancy_not_covered');
    expect(micronutrientTargets({ ...base, activityLevel: 'very_active' }).notes).toContain('active_female_iron');
    expect(micronutrientTargets({ ...base, gender: 'male', activityLevel: 'very_active' }).notes)
      .not.toContain('active_female_iron');
    expect(micronutrientTargets({ ...base, goalAdjustmentKcal: -250 }).notes).toContain('energy_restriction');
    expect(micronutrientTargets({ ...base, goalAdjustmentKcal: 250 }).notes).not.toContain('energy_restriction');
    expect(micronutrientTargets({ ...base, bmi: 30 }).notes).toContain('body_fat_vitamin_d');
    expect(micronutrientTargets({ ...base, bmi: 29.9 }).notes).not.toContain('body_fat_vitamin_d');
    expect(micronutrientTargets({ ...base, age: 55 }).notes).toContain('over_50_vitamin_b12');
  });

  it('is part of the health metrics and does not depend on weight or activity', () => {
    const input = { gender: 'female' as const, age: 28, heightCm: 165, weightKg: 60, activityLevel: 'sedentary' as const, goal: 'maintain' as const };
    const light = calculateHealthMetrics(input).micronutrientTargets;
    const heavy = calculateHealthMetrics({ ...input, weightKg: 95, activityLevel: 'very_active', goal: 'lose_weight' })
      .micronutrientTargets;
    expect(light.ageGroup).toBe('19-30');
    expect(heavy.targets).toEqual(light.targets);
    expect(heavy.notes).toEqual(expect.arrayContaining(['active_female_iron', 'energy_restriction', 'body_fat_vitamin_d']));
  });
});
