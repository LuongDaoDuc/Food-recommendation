import { healthMetricsOrHttpError, toHealthMetricsDto } from './health-metrics.http';
import {
  ACTIVITY_MULTIPLIERS,
  adjustedBodyWeightKg,
  calculateHealthMetrics,
  LEGACY_ACTIVITY_MULTIPLIERS,
  checkHealthInput,
  GoalNotAllowedError,
  GOALS,
  macroTargets,
  MINIMUM_DAILY_CALORIES,
  NoDeficitPossibleError,
  PROTEIN_MIN_ENERGY_SHARE,
  UnlikelyMeasurementsError,
} from './nutrition.calculator';

describe('calculateHealthMetrics', () => {
  it('matches the Mifflin-St Jeor and Deurenberg formulas; mild loss = TDEE - 250', () => {
    const result = calculateHealthMetrics({
      gender: 'male',
      age: 30,
      heightCm: 180,
      weightKg: 80,
      activityLevel: 'moderate',
      goal: 'lose_weight_mild',
    });

    // BMR = 10*80 + 6.25*180 - 5*30 + 5 = 1780; TDEE = 1780 * 1.55 = 2759
    expect(result).toMatchObject({
      bmi: 24.69,
      bmiCategory: 'Normal',
      bodyFatPercentage: 20.3, // 1.2*24.69 + 0.23*30 - 16.2
      bodyFatCategory: 'Average',
      bmrKcal: 1780,
      tdeeKcal: 2759,
      targetDailyCalories: 2509,
      calorieFloorApplied: false,
    });
    // Protein: 1.2-1.6 g/kg * 80 kg = 96-128 g, but a loss goal needs at least
    // 25 % of 2509 kcal = 156.8 g, so min = max = 156.8 g (1.96 g/kg);
    // upper limit = 35 % of 2509 kcal / 4 = 219.5 -> 220 g.
    // Fat 20-30 % = 55.8-83.6 g; carbohydrate = remaining energy:
    //   min = max(45 % = 1129.05, 2509 - 156.8*4 - 83.6*9 = 1129.05) -> 282 g
    //   max = min(65 % = 1630.85, 2509 - 156.8*4 - 55.8*9 = 1379.95) -> 345 g (55 %)
    expect(result.macroTargets).toEqual({
      proteinG: { min: 157, max: 157 },
      proteinUpperLimitG: 220,
      fatG: { min: 56, max: 84 },
      carbohydrateG: { min: 282, max: 345 },
      proteinGPerKg: { min: 1.96, max: 1.96 },
      proteinClampedToEnergyShare: true,
      proteinBasis: 'body_weight',
      adjustedBodyWeightKg: null,
      saturatedFatMaxG: 28,
      sodiumMaxMg: 2000,
      // Ch.98, advice only: 14 g x 2509 / 1000 = 35.1 -> 35; 10 % x 2509 / 4 = 62.7 -> 63.
      fiberMinG: 35,
      sugarMaxG: 63,
    });
    // Hall et al. 2011: -250 kcal/d -> about -10.5 kg eventually, half in year 1.
    expect(result.weightProjection).toEqual({
      eventualChangeKg: -10.5,
      firstYearChangeKg: -5.2,
      eventualBmi: 21.5,
      warning: null,
    });
  });

  it('rejects goals that do not fit the BMI category', () => {
    const normal = {
      gender: 'male' as const,
      age: 30,
      heightCm: 180,
      weightKg: 80,
      activityLevel: 'moderate' as const,
    };
    expect(() => calculateHealthMetrics({ ...normal, goal: 'lose_weight' })).toThrow(
      GoalNotAllowedError,
    );
    const underweight = { ...normal, weightKg: 55 }; // BMI 17.0
    expect(() =>
      calculateHealthMetrics({ ...underweight, goal: 'lose_weight_mild' }),
    ).toThrow(GoalNotAllowedError);
    expect(calculateHealthMetrics({ ...underweight, goal: 'gain_weight' }).bmiCategory).toBe(
      'Underweight',
    );
    const obese = { ...normal, weightKg: 110 }; // BMI 34.0
    expect(() => calculateHealthMetrics({ ...obese, goal: 'gain_weight_mild' })).toThrow(
      GoalNotAllowedError,
    );
  });

  it('never targets less than the minimum safe daily intake and warns on low projected BMI', () => {
    const result = calculateHealthMetrics({
      gender: 'female',
      age: 45,
      heightCm: 145,
      weightKg: 42, // BMI 20.0
      activityLevel: 'sedentary',
      goal: 'lose_weight_mild',
    });
    // TDEE = (420 + 906.25 - 225 - 161) * 1.4 = 1316 (ch.86); 1316 - 250 < 1200 floor.
    expect(result.tdeeKcal).toBe(1316);
    expect(result.targetDailyCalories).toBe(MINIMUM_DAILY_CALORIES.female);
    expect(result.calorieFloorApplied).toBe(true);
    // Effective deficit 116 kcal -> eventual BMI below 18.5.
    expect(result.weightProjection.eventualBmi).toBeLessThan(18.5);
    expect(result.weightProjection.warning).not.toBeNull();
  });

  it('clamps the g/kg protein range to 35 % of energy (rule without height)', () => {
    // Minimum max(1.2 * 90 = 108 g, 25 % = 93.75 g); 1.6 g/kg * 90 kg = 144 g > 35 % of 1500 kcal / 4 = 131.25 g.
    const m = macroTargets(1500, 'lose_weight', 90);
    expect(m.proteinG).toEqual({ min: 108, max: 131 });
    expect(m.proteinClampedToEnergyShare).toBe(true);
    expect(m.proteinBasis).toBe('body_weight');
  });

  it('uses 1.0-1.5 g/kg adjusted body weight for obese users losing weight (ch.87)', () => {
    const input = {
      gender: 'female' as const, age: 30, heightCm: 160, weightKg: 150,
      activityLevel: 'sedentary' as const, goal: 'lose_weight' as const,
    };
    const result = calculateHealthMetrics(input);
    // TDEE = (1500 + 1000 - 150 - 161) * 1.4 = 3065 (ch.86); target 2565 kcal.
    // Reference = 25 * 1.6^2 = 64 kg; adjusted = 64 + 0.33 * (150 - 64) = 92.38 kg.
    // Minimum = max(1.0 * 92.38, 60, 10 % of 2565 / 4 = 64.1) = 92.38 g; maximum = 1.5 * 92.38 = 138.6 g.
    // Carbohydrate: min = max(45 % = 1154.25, 2565 - 138.57*4 - 85.5*9 = 1241.2) -> 310 g;
    //               max = min(65 % = 1667.25, 2565 - 92.38*4 - 57*9 = 1682.5) -> 417 g.
    // Upper limit (ch.88) = min(35 % of 2565 / 4 = 224.4, 2 * 92.38 = 184.8) -> 185 g (224 g in ch.87).
    expect(result.targetDailyCalories).toBe(2565);
    expect(result.macroTargets).toMatchObject({
      proteinG: { min: 92, max: 139 },
      proteinUpperLimitG: 185,
      carbohydrateG: { min: 310, max: 417 },
      proteinGPerKg: { min: 0.62, max: 0.92 },
      proteinClampedToEnergyShare: false,
      proteinBasis: 'adjusted_body_weight',
      adjustedBodyWeightKg: 92.4,
    });
    expect(adjustedBodyWeightKg(150, 160)).toBeCloseTo(92.38, 2);
    // Before ch.87 (no height): max(1.2 g/kg * 150 = 180 g, 25 % = 160 g) .. min(1.6 * 150, 35 %) = 224 g.
    expect(macroTargets(2565, 'lose_weight', 150).proteinG).toEqual({ min: 180, max: 224 });
    expect(macroTargets(2565, 'lose_weight', 150).proteinUpperLimitG).toBe(224);
  });

  it('checks obese users losing weight against 2 g/kg adjusted weight, others against 35 % only (ch.88)', () => {
    for (const goal of ['lose_weight', 'lose_weight_mild'] as const) {
      for (const [kcal, kg, cm] of [
        [1200, 70, 150], [1800, 110, 165], [2600, 150, 170], [4250, 206, 186], [5233, 206, 186],
      ]) {
        const m = macroTargets(kcal, goal, kg, cm);
        const twoPerKg = 2 * adjustedBodyWeightKg(kg, cm);
        const energyLimit = (0.35 * kcal) / 4;
        expect(m.proteinUpperLimitG).toBe(Math.round(Math.max(m.proteinG.max, Math.min(energyLimit, twoPerKg))));
        expect(m.proteinUpperLimitG).toBeGreaterThanOrEqual(m.proteinG.max);
        expect(m.proteinUpperLimitG).toBeLessThanOrEqual(Math.round(energyLimit));
      }
    }
    // Same body maintaining, and BMI below 30 losing weight: 35 % of energy as before.
    expect(macroTargets(2600, 'maintain', 150, 170).proteinUpperLimitG).toBe(Math.round((0.35 * 2600) / 4));
    expect(macroTargets(2600, 'lose_weight', 86, 170).proteinUpperLimitG).toBe(Math.round((0.35 * 2600) / 4));
  });

  it('keeps at least 60 g of protein and leaves other goals and BMI below 30 unchanged (ch.87)', () => {
    const short = {
      gender: 'female' as const, age: 30, heightCm: 145, weightKg: 64, // BMI 30.4
      activityLevel: 'sedentary' as const, goal: 'lose_weight_mild' as const,
    };
    // Adjusted = 52.56 + 0.33 * 11.44 = 56.3 kg -> 56.3 g < 60 g minimum.
    const small = calculateHealthMetrics(short).macroTargets;
    expect(small.proteinG.min).toBe(60);
    expect(small.proteinClampedToEnergyShare).toBe(true);
    expect(small.proteinBasis).toBe('adjusted_body_weight');
    // Same person maintaining: the rule of the goal, on actual weight.
    const kept = calculateHealthMetrics({ ...short, goal: 'maintain' });
    expect(kept.macroTargets.proteinBasis).toBe('body_weight');
    expect(kept.macroTargets.proteinG.min).toBe(Math.round(0.83 * 64));
    // BMI 29.9 losing weight: 25 % of energy and 1.2 g/kg actual weight, as before.
    const overweight = { ...short, heightCm: 170, weightKg: 86.4, goal: 'lose_weight' as const };
    const o = calculateHealthMetrics(overweight);
    expect(o.bmiCategory).toBe('Overweight');
    expect(o.macroTargets.proteinBasis).toBe('body_weight');
    expect(o.macroTargets.proteinG).toEqual(macroTargets(o.targetDailyCalories, 'lose_weight', 86.4).proteinG);
    expect(o.macroTargets.proteinG.min * 4).toBeGreaterThanOrEqual(0.25 * o.targetDailyCalories - 4);
  });

  it('keeps the obese loss ranges inside the AMDR (ch.87)', () => {
    for (const goal of ['lose_weight', 'lose_weight_mild'] as const) {
      for (const [kcal, kg, cm] of [
        [1200, 70, 150], [1800, 110, 165], [2600, 150, 170], [4250, 206, 186], [5233, 206, 186],
      ]) {
        const m = macroTargets(kcal, goal, kg, cm);
        expect(m.proteinBasis).toBe('adjusted_body_weight');
        expect(m.proteinG.min).toBeGreaterThanOrEqual(60);
        expect(m.proteinG.min * 4).toBeGreaterThanOrEqual(0.1 * kcal - 4);
        expect(m.proteinG.max * 4).toBeLessThanOrEqual(0.35 * kcal + 4);
        expect(m.carbohydrateG.min * 4).toBeGreaterThanOrEqual(0.45 * kcal - 4);
        expect(m.carbohydrateG.max * 4).toBeLessThanOrEqual(0.65 * kcal + 4);
        expect(m.carbohydrateG.min).toBeLessThanOrEqual(m.carbohydrateG.max);
      }
    }
  });

  it('raises the protein minimum to 15 % of energy for an underweight user gaining weight', () => {
    const result = calculateHealthMetrics({
      gender: 'female',
      age: 25,
      heightCm: 165,
      weightKg: 48, // BMI 17.6
      activityLevel: 'light',
      goal: 'gain_weight',
    });
    // TDEE = (480 + 1031.25 - 125 - 161) * 1.4 = 1715.4 (ch.86); target 2215 kcal.
    // 1.2 g/kg * 48 = 57.6 g < 15 % of 2215 / 4 = 83.1 g; 1.6 g/kg = 76.8 g -> max = 83.1 g.
    // Carbohydrate max = min(65 % = 1439.75, 2215 - 83.1*4 - 49.2*9 = 1439.75) -> 360 g.
    expect(result.targetDailyCalories).toBe(2215);
    expect(result.macroTargets.proteinG).toEqual({ min: 83, max: 83 });
    expect(result.macroTargets.carbohydrateG.max).toBe(360);
  });

  it('keeps every range inside the AMDR (protein 10-35 %, fat 20-30 %, carbohydrate 45-65 %)', () => {
    for (const goal of GOALS) {
      for (const [kcal, kg] of [
        [1200, 45],
        [2000, 60],
        [2600, 90],
        [3200, 70],
      ]) {
        const m = macroTargets(kcal, goal, kg);
        expect(m.proteinG.min * 4).toBeGreaterThanOrEqual(PROTEIN_MIN_ENERGY_SHARE[goal] * kcal - 4);
        expect(m.proteinG.max * 4).toBeLessThanOrEqual(0.35 * kcal + 4);
        expect(m.fatG.min * 9).toBeGreaterThanOrEqual(0.2 * kcal - 9);
        expect(m.fatG.max * 9).toBeLessThanOrEqual(0.3 * kcal + 9);
        expect(m.carbohydrateG.min * 4).toBeGreaterThanOrEqual(0.45 * kcal - 4);
        expect(m.carbohydrateG.max * 4).toBeLessThanOrEqual(0.65 * kcal + 4);
        expect(m.carbohydrateG.min).toBeLessThanOrEqual(m.carbohydrateG.max);
      }
    }
  });

  it('rejects non-positive metrics', () => {
    expect(() =>
      calculateHealthMetrics({
        gender: 'female',
        age: 30,
        heightCm: 0,
        weightKg: 50,
        activityLevel: 'light',
        goal: 'maintain',
      }),
    ).toThrow(RangeError);
  });
});

describe('rules for new input (ch.84)', () => {
  // TDEE = (365 + 875 - 225 - 161) * 1.4 = 1196 (ch.86), below the 1200 kcal minimum; BMI 18.6.
  const small = {
    gender: 'female' as const, age: 45, heightCm: 140, weightKg: 36.5,
    activityLevel: 'sedentary' as const, goal: 'lose_weight_mild' as const,
  };
  const codeOf = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as { getResponse(): { code: string; details: unknown } }).getResponse();
    }
    return null;
  };

  it('refuses weight loss when the minimum intake leaves no deficit, with the goals that remain', () => {
    expect(() => checkHealthInput(small)).toThrow(NoDeficitPossibleError);
    expect(codeOf(() => healthMetricsOrHttpError(small))).toMatchObject({
      code: 'weight_loss_not_possible',
      details: {
        tdeeKcal: 1196, minimumCalories: 1200,
        allowedGoals: ['maintain', 'gain_weight_mild', 'gain_weight'],
      },
    });
    expect(checkHealthInput({ ...small, goal: 'maintain' }).targetDailyCalories).toBe(1200);
  });

  it('still allows weight loss when the minimum leaves a small deficit', () => {
    // TDEE 1316, target raised to 1200: 116 kcal below the energy use.
    const result = checkHealthInput({ ...small, heightCm: 145, weightKg: 42 });
    expect(result).toMatchObject({ tdeeKcal: 1316, targetDailyCalories: 1200, calorieFloorApplied: true });
  });

  it('gives sedentary and light the FAO lower end 1.40; legacy values stay available (ch.86)', () => {
    expect(ACTIVITY_MULTIPLIERS).toEqual({ sedentary: 1.4, light: 1.4, moderate: 1.55, active: 1.725, very_active: 1.9 });
    expect(LEGACY_ACTIVITY_MULTIPLIERS).toEqual({ sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very_active: 1.9 });
    const input = { ...small, heightCm: 145, weightKg: 42, goal: 'maintain' as const };
    expect(calculateHealthMetrics(input).tdeeKcal).toBe(1316);
    expect(calculateHealthMetrics(input, LEGACY_ACTIVITY_MULTIPLIERS).tdeeKcal).toBe(1128);
    expect(calculateHealthMetrics({ ...input, activityLevel: 'light' }).tdeeKcal).toBe(1316);
    expect(calculateHealthMetrics({ ...input, activityLevel: 'moderate' }).tdeeKcal)
      .toBe(calculateHealthMetrics({ ...input, activityLevel: 'moderate' }, LEGACY_ACTIVITY_MULTIPLIERS).tdeeKcal);
  });

  it('refuses a BMI outside 10-80 and accepts the limits', () => {
    const body = { ...small, heightCm: 200, goal: 'maintain' as const };
    expect(() => checkHealthInput({ ...body, heightCm: 230, weightKg: 30 })).toThrow(UnlikelyMeasurementsError);
    expect(codeOf(() => healthMetricsOrHttpError({ ...body, heightCm: 120, weightKg: 200 })))
      .toMatchObject({ code: 'unlikely_measurements', details: { bmi: 138.9 } });
    expect(() => checkHealthInput({ ...body, weightKg: 39.9 })).toThrow(UnlikelyMeasurementsError);
    expect(checkHealthInput({ ...body, weightKg: 40 }).bmi).toBe(10);
    expect(checkHealthInput({ ...body, heightCm: 150, weightKg: 180 }).bmi).toBe(80);
    expect(() => checkHealthInput({ ...body, heightCm: 150, weightKg: 180.1 })).toThrow(UnlikelyMeasurementsError);
  });

  it('keeps saved profiles readable and leaves out an impossible body fat estimate', () => {
    expect(healthMetricsOrHttpError(small, { stored: true }).targetDailyCalories).toBe(1200);
    const thin = healthMetricsOrHttpError(
      { ...small, gender: 'male', age: 20, heightCm: 230, weightKg: 30, goal: 'maintain' }, { stored: true });
    expect(thin.bodyFatPercentage).toBeLessThan(0);
    expect(toHealthMetricsDto(thin)).toMatchObject({ bodyFatPercentage: null, bodyFatCategory: null });
    expect(toHealthMetricsDto(checkHealthInput({ ...small, goal: 'maintain' })))
      .toMatchObject({ bodyFatPercentage: expect.any(Number), bodyFatCategory: expect.any(String) });
  });
});
