/**
 * Health and energy calculations used to size meal plans.
 *
 *   - BMI = weight / height(m)^2, WHO international categories
 *     (< 18.5 underweight, 18.5-24.9 normal, 25-29.9 overweight, >= 30 obese).
 *   - Body fat % (Deurenberg 1991) = 1.20 * BMI + 0.23 * age - 16.2 (male)
 *     or - 5.4 (female)
 *   - BMR (Mifflin-St Jeor 1990) = 10 * kg + 6.25 * cm - 5 * age + 5 (male)
 *     or - 161 (female); most reliable of four equations in the systematic
 *     review of Frankenfield et al. 2005 (J Am Diet Assoc 105:775-789).
 *   - TDEE = BMR * activity multiplier (ACTIVITY_MULTIPLIERS; sedentary and
 *     light raised to 1.40 in chapter 86, FAO/WHO/UNU 2004)
 *   - Target = TDEE + goal adjustment, never below 1200 kcal (female) /
 *     1500 kcal (male) - the lower ends of the 2013 AHA/ACC/TOS ranges.
 *   - Fibre >= 14 g/1,000 kcal (IOM 2005) and sugar < 10 % of energy (WHO,
 *     free sugars), chapter 98 (fiberSugarLimits). Sugar is advice only;
 *     fibre is a meal plan target since chapter 99 (user decision).
 *   - Vitamins and minerals (chapter 100, micronutrients.ts): DRI by sex and
 *     age group, information only (recipes have no such data yet).
 *
 * Goals (kcal/day vs TDEE) and who may choose them:
 *   lose_weight      -500  overweight/obese only (AHA/ACC/TOS 2013: 500 or
 *                          750 kcal/d deficit for adults with overweight/obesity)
 *   lose_weight_mild -250  normal, overweight, obese (design choice; the Hall
 *                          et al. 2011 model is used only to estimate its effect)
 *   maintain            0  everyone
 *   gain_weight_mild +250  underweight, normal (design choice)
 *   gain_weight      +500  underweight, normal (+300-500 kcal is common
 *                          guidance; no formal clinical guideline found)
 *
 * New input only (checkHealthInput, chapter 84; never when a stored profile is read):
 *   - BMI outside 10-80 is refused as a likely typing error. The limits are a
 *     design choice, not medical thresholds.
 *   - a weight-loss goal is refused when the minimum intake leaves no deficit
 *     (target >= TDEE).
 *
 * Macronutrient targets are RANGES, not fixed shares:
 *   - fat 20-30 % of energy: intersection of the IOM AMDR (20-35 %) and the
 *     WHO limit (<= 30 %);
 *   - protein from g/kg ranges per goal, always kept within 10-35 % of energy
 *     (IOM AMDR). The g/kg maximum is a recommendation, not a limit: a plan
 *     violates the protein target only below the minimum or above 35 % of
 *     energy (proteinUpperLimitG; obese users losing weight: also above
 *     2 g/kg adjusted weight, chapter 88):
 *       loss goals     1.2-1.6 g/kg  (Leidy et al. 2015 AJCN; Wycherley et al.
 *                                     2012 AJCN: higher protein limits loss of
 *                                     fat-free mass during energy restriction)
 *       maintain       0.83-1.6 g/kg (EFSA 2012 PRI 0.83 g/kg; 1.2-1.6 g/kg
 *                                     proposed as a more optimal adult intake,
 *                                     Phillips et al. 2016 APNM)
 *       gain goals     1.2-1.6 g/kg  (gain of fat-free mass plateaus around
 *                                     1.6 g/kg/d with resistance training,
 *                                     Morton et al. 2018 BJSM)
 *   - protein minimum is also at least 25 % of energy for loss goals and 15 %
 *     for gain goals (PROTEIN_MIN_ENERGY_SHARE: Wycherley et al. 2012 AJCN,
 *     Bray et al. 2012 JAMA), so fat and carbohydrate make room for protein;
 *   - chapter 87: obese users (BMI >= 30) with a loss goal use
 *     1.0-1.5 g/kg ADJUSTED body weight, at least 60 g and 10 % of energy,
 *     without the 25 % share (OBESE_LOSS_PROTEIN: EASO/EFAD/ECPO 2026);
 *   - carbohydrate = the remaining energy, kept within 45-65 % (IOM AMDR);
 *     for loss goals this leaves at most 55 %;
 *   - saturated fat < 10 % of energy and sodium < 2000 mg/day (WHO).
 * Chapter 122: health conditions may change these targets (health-conditions.ts).
 * Full source list: Report/nguon_tham_khao_calo_dinh_duong.txt.
 */

import { applyConditionTargets, HealthCondition, healthConditions, potassiumLimit } from './health-conditions';
import { micronutrientTargets, MicronutrientTargets } from './micronutrients';

export const GENDERS = ['male', 'female'] as const;
export const ACTIVITY_LEVELS = [
  'sedentary',
  'light',
  'moderate',
  'active',
  'very_active',
] as const;
export const GOALS = [
  'lose_weight',
  'lose_weight_mild',
  'maintain',
  'gain_weight_mild',
  'gain_weight',
] as const;
export const MIN_AGE = 18;
export const MAX_AGE = 45;

export type Gender = (typeof GENDERS)[number];
export type ActivityLevel = (typeof ACTIVITY_LEVELS)[number];
export type Goal = (typeof GOALS)[number];
export type BmiCategory = 'Underweight' | 'Normal' | 'Overweight' | 'Obese';

/**
 * Activity multipliers (PAL). Chapter 86 (user decision): the two levels below
 * 1.40 were raised to 1.40, the lower end of the sedentary/light lifestyle in
 * FAO/WHO/UNU 2004 (Table 5.3); the report calls 1.21 too low and suggests 1.40
 * (section 5.3.2). Since then sedentary and light give the same TDEE. The other
 * three values (1.55 / 1.725 / 1.9) have no published origin found yet and are
 * unchanged; they fall inside the FAO ranges.
 */
export const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.4,
  light: 1.4,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

/** Values before chapter 86; only for reproducing older experiments. */
export const LEGACY_ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

export const GOAL_ADJUSTMENTS: Record<Goal, number> = {
  lose_weight: -500,
  lose_weight_mild: -250,
  maintain: 0,
  gain_weight_mild: 250,
  gain_weight: 500,
};

export const ALLOWED_GOALS: Record<BmiCategory, readonly Goal[]> = {
  Underweight: ['maintain', 'gain_weight_mild', 'gain_weight'],
  Normal: ['lose_weight_mild', 'maintain', 'gain_weight_mild', 'gain_weight'],
  Overweight: ['lose_weight', 'lose_weight_mild', 'maintain'],
  Obese: ['lose_weight', 'lose_weight_mild', 'maintain'],
};

export const MINIMUM_DAILY_CALORIES: Record<Gender, number> = {
  male: 1500,
  female: 1200,
};

/** Accepted BMI of new input (chapter 84): catches typing errors, not a medical limit. */
export const BMI_INPUT_RANGE = { min: 10, max: 80 } as const;
/** Body fat estimates outside this range are not shown (chapter 84, design choice). */
export const BODY_FAT_SHOWN_RANGE = { min: 3, max: 70 } as const;

/** Protein ranges in g per kg body weight per day, by goal. */
export const PROTEIN_G_PER_KG: Record<Goal, { min: number; max: number }> = {
  lose_weight: { min: 1.2, max: 1.6 },
  lose_weight_mild: { min: 1.2, max: 1.6 },
  maintain: { min: 0.83, max: 1.6 },
  gain_weight_mild: { min: 1.2, max: 1.6 },
  gain_weight: { min: 1.2, max: 1.6 },
};

/**
 * Minimum protein share of energy by goal (the protein minimum is the larger
 * of this share and the g/kg minimum):
 *   loss goals 25 % - lower end of "high protein" (25-35 % of energy) in the
 *                     meta-analysis of energy-restricted trials of Wycherley
 *                     et al. 2012 AJCN (achieved 27-35 %, 1.07-1.60 g/kg, at
 *                     about 1,270-2,450 kcal/day). Not used for obese users
 *                     since chapter 87 (OBESE_LOSS_PROTEIN). Larsen et al.
 *                     2010 (DiOGenes) is weight MAINTENANCE after a diet and
 *                     is no longer the main source;
 *   gain goals 15 % - Bray et al. 2012 JAMA: overfeeding with 15 % or 25 %
 *                     protein added lean mass (+2.87 / +3.18 kg), 5 % did not;
 *   maintain   10 % - the AMDR minimum.
 * With fat >= 20 % this caps carbohydrate at 55 % of energy for loss goals.
 */
export const PROTEIN_MIN_ENERGY_SHARE: Record<Goal, number> = {
  lose_weight: 0.25,
  lose_weight_mild: 0.25,
  maintain: 0.1,
  gain_weight_mild: 0.15,
  gain_weight: 0.15,
};

/**
 * Chapter 87 (user decision, 2026-12-02): protein of obese users (BMI >= 30)
 * with a weight-loss goal, from the EASO/EFAD/ECPO consensus statement
 * (Dobbie et al., Lancet Diabetes Endocrinol 2026, Table 1 and Table 3 item 3a):
 * 1.0-1.5 g/kg adjusted body weight per day during weight loss, at least 60 g;
 * adjusted = reference + 0.33 x (actual - reference), reference = weight at
 * BMI 25. The 25 % energy share is not applied to them: at 4,000-5,000 kcal it
 * asked for far more than any trial behind it (Wycherley et al. 2012 stop near
 * 2,450 kcal). The minimum stays at least 10 % of energy (AMDR) and the 35 %
 * limit is unchanged. Limits of the source: it is written for adults on
 * incretin-based drugs and the protein range is expert consensus; using it for
 * all obese users is an extension (Report/nguon_tham_khao_calo_dinh_duong.txt
 * [5.5f], [5.6]). The consensus also advises against prolonged intakes above
 * 2 g/kg adjusted weight. Chapter 87 only measured it; since chapter 88 (user
 * decision, 2026-12-02) it is part of the upper limit used to check a plan
 * (proteinUpperLimitG = the lower of 35 % of energy and this value).
 */
export const OBESE_LOSS_PROTEIN = {
  minBmi: 30,
  referenceBmi: 25,
  excessShare: 0.33,
  gPerAdjustedKg: { min: 1.0, max: 1.5 },
  minimumG: 60,
  adviseAgainstAboveGPerAdjustedKg: 2.0,
} as const;

/** Adjusted body weight of the EASO/EFAD/ECPO statement (OBESE_LOSS_PROTEIN). */
export function adjustedBodyWeightKg(weightKg: number, heightCm: number): number {
  const heightM = heightCm / 100;
  const reference = OBESE_LOSS_PROTEIN.referenceBmi * heightM * heightM;
  return weightKg <= reference
    ? weightKg
    : reference + OBESE_LOSS_PROTEIN.excessShare * (weightKg - reference);
}

/** True when the chapter 87 rule sets the protein range (obese and a loss goal). */
export function usesAdjustedWeightProtein(goal: Goal, weightKg: number, heightCm: number): boolean {
  const heightM = heightCm / 100;
  return GOAL_ADJUSTMENTS[goal] < 0 && weightKg / (heightM * heightM) >= OBESE_LOSS_PROTEIN.minBmi;
}

/** Shares of energy (fractions). */
export const ENERGY_SHARE_LIMITS = {
  protein: { min: 0.1, max: 0.35 },
  fat: { min: 0.2, max: 0.3 },
  carbohydrate: { min: 0.45, max: 0.65 },
  saturatedFatMax: 0.1,
} as const;
export const SODIUM_MAX_MG = 2000;

/**
 * Chapter 98: fibre and sugar are shown and flagged as advice. Chapter 99
 * (user decision): fibre is also a meal plan target, weighed like the other
 * nutrients (NutritionTargets.fiberMinG); sugar stays advice only.
 *   - Fibre: at least 14 g per 1,000 kcal (IOM 2005: the intake that gave the
 *     most protection against coronary heart disease, the basis of its
 *     Adequate Intake of 38 g men / 25 g women aged 19-50), applied to the
 *     daily calorie target.
 *   - Sugar: WHO advises free sugars below 10 % of energy. The recipe data has
 *     TOTAL sugar (also the natural sugar of fruit and milk), so comparing it
 *     with this limit is stricter than the advice itself.
 */
export const FIBER_MIN_G_PER_1000_KCAL = 14;
export const FREE_SUGARS_MAX_ENERGY_SHARE = 0.1;

/** Daily fibre minimum and sugar limit (grams) for a calorie target; see FIBER_MIN_G_PER_1000_KCAL. */
export function fiberSugarLimits(dailyCalories: number): { fiberMinG: number; sugarMaxG: number } {
  return {
    fiberMinG: round((FIBER_MIN_G_PER_1000_KCAL * dailyCalories) / 1000),
    sugarMaxG: round((FREE_SUGARS_MAX_ENERGY_SHARE * dailyCalories) / 4),
  };
}

/**
 * Rough Hall et al. (2011) relation used for the projection only: a lasting
 * change of ~100 kJ/day (~23.9 kcal) in intake changes body weight by ~1 kg
 * at the new steady state, about half of it within the first year.
 */
export const HALL_KCAL_PER_KG_STEADY_STATE = 100 / 4.184;

export interface HealthInput {
  gender: Gender;
  age: number;
  heightCm: number;
  weightKg: number;
  activityLevel: ActivityLevel;
  goal: Goal;
  /** Ch.122: conditions the person ticked; they change targets (health-conditions.ts). */
  conditions?: readonly HealthCondition[];
  /** Ch.129: mg a day a doctor gave, with ckd_limit_potassium. */
  potassiumLimitMg?: number | null;
}

export interface Range {
  min: number;
  max: number;
}

export interface MacroTargets {
  /** Recommended protein range (g/kg range clamped to 10-35 % of energy). */
  proteinG: Range;
  /**
   * Upper protein limit used when checking a plan: 35 % of energy (IOM AMDR);
   * for obese users losing weight, the lower of that and 2 g/kg adjusted body
   * weight (chapter 88, OBESE_LOSS_PROTEIN). Intakes above the recommended g/kg
   * maximum show no further benefit (Morton et al. 2018) but are not treated as
   * a violation below this limit.
   */
  proteinUpperLimitG: number;
  fatG: Range;
  carbohydrateG: Range;
  /** Protein range actually applied, in g per kg of ACTUAL body weight (after the clamps). */
  proteinGPerKg: Range;
  /** True when the g/kg range was raised to the minimum (energy share, or 60 g) or lowered to the 35 % limit. */
  proteinClampedToEnergyShare: boolean;
  /** Weight the g/kg protein range is applied to: adjusted weight for obese users losing weight (ch.87). */
  proteinBasis: 'body_weight' | 'adjusted_body_weight';
  /** Adjusted body weight in kg when proteinBasis is adjusted_body_weight, otherwise null. */
  adjustedBodyWeightKg: number | null;
  saturatedFatMaxG: number;
  sodiumMaxMg: number;
  /** Fibre at least, g/day (chapter 98; a meal plan target since chapter 99). */
  fiberMinG: number;
  /** Advice only (chapter 98): sugar below, g/day (WHO free sugars < 10 % of energy). */
  sugarMaxG: number;
}

export interface WeightProjection {
  /** Estimated eventual weight change (kg) if the adjustment is kept. */
  eventualChangeKg: number;
  /** About half of it is expected within the first year (Hall et al. 2011). */
  firstYearChangeKg: number;
  eventualBmi: number;
  warning: string | null;
}

export interface HealthMetrics {
  bmi: number;
  bmiCategory: BmiCategory;
  bodyFatPercentage: number;
  bodyFatCategory: string;
  bmrKcal: number;
  tdeeKcal: number;
  targetDailyCalories: number;
  calorieFloorApplied: boolean;
  macroTargets: MacroTargets;
  /** Chapter 100: daily vitamin and mineral needs (DRI), information only. */
  micronutrientTargets: MicronutrientTargets;
  weightProjection: WeightProjection;
  /** Ch.122: the conditions these targets were made for. */
  conditions: HealthCondition[];
  /** Ch.129: the daily potassium limit a doctor gave (mg); null = none. */
  potassiumLimitMg: number | null;
}

export class GoalNotAllowedError extends Error {
  constructor(
    readonly goal: Goal,
    readonly category: BmiCategory,
    readonly allowed: readonly Goal[],
  ) {
    super(
      `Goal '${goal}' is not available for BMI category ${category}; choose one of: ${allowed.join(', ')}.`,
    );
  }
}

/** BMI outside BMI_INPUT_RANGE: height or weight was probably mistyped. */
export class UnlikelyMeasurementsError extends Error {
  constructor(readonly bmi: number) {
    super(
      `The height and weight give a BMI of ${bmi}, outside ${BMI_INPUT_RANGE.min}-${BMI_INPUT_RANGE.max}; check both values.`,
    );
  }
}

/** The minimum daily intake is not below the estimated energy use. */
export class NoDeficitPossibleError extends Error {
  constructor(
    readonly tdeeKcal: number,
    readonly minimumCalories: number,
    readonly allowed: readonly Goal[],
  ) {
    super(
      `Weight loss is not available: the minimum of ${minimumCalories} kcal/day is not below the estimated energy use of ${tdeeKcal} kcal/day.`,
    );
  }
}

function round(value: number, digits = 0): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function bmiCategory(bmi: number): BmiCategory {
  if (bmi < 18.5) return 'Underweight';
  if (bmi < 25) return 'Normal';
  if (bmi < 30) return 'Overweight';
  return 'Obese';
}

export function bodyFatCategory(percentage: number, gender: Gender): string {
  const [essential, athletes, fitness, average] =
    gender === 'male' ? [5, 13, 17, 24] : [13, 20, 24, 31];
  if (percentage <= essential) return 'Essential fat';
  if (percentage <= athletes) return 'Athletes';
  if (percentage <= fitness) return 'Fitness';
  if (percentage <= average) return 'Average';
  return 'Obese';
}

/**
 * Macronutrient gram ranges for a daily energy target, goal and body weight.
 * With heightCm, obese users with a loss goal get the chapter 87 protein rule
 * (OBESE_LOSS_PROTEIN); without it the rule before chapter 87 is used (kept for
 * reproducing older experiments).
 */
export function macroTargets(
  dailyCalories: number,
  goal: Goal,
  weightKg: number,
  heightCm?: number,
): MacroTargets {
  const limits = ENERGY_SHARE_LIMITS;
  const adjusted =
    heightCm !== undefined && usesAdjustedWeightProtein(goal, weightKg, heightCm)
      ? adjustedBodyWeightKg(weightKg, heightCm)
      : null;
  // g/kg range and minimum of the rule in force (see OBESE_LOSS_PROTEIN).
  const perKgMinG = adjusted !== null
    ? OBESE_LOSS_PROTEIN.gPerAdjustedKg.min * adjusted
    : PROTEIN_G_PER_KG[goal].min * weightKg;
  const perKgMaxG = adjusted !== null
    ? OBESE_LOSS_PROTEIN.gPerAdjustedKg.max * adjusted
    : PROTEIN_G_PER_KG[goal].max * weightKg;
  const proteinFloorG = adjusted !== null
    ? Math.max(OBESE_LOSS_PROTEIN.minimumG, (limits.protein.min * dailyCalories) / 4)
    : (PROTEIN_MIN_ENERGY_SHARE[goal] * dailyCalories) / 4;
  const proteinCeilingG = (limits.protein.max * dailyCalories) / 4;
  // Minimum: the larger of the g/kg minimum and the floor, never above 35 %.
  // Recommended maximum: the g/kg maximum, raised to the minimum when the floor
  // pushes the minimum above it, never above 35 %.
  const proteinMin = Math.min(Math.max(perKgMinG, proteinFloorG), proteinCeilingG);
  const proteinMax = Math.min(Math.max(perKgMaxG, proteinMin), proteinCeilingG);
  const clamped = perKgMinG < proteinFloorG || perKgMaxG > proteinCeilingG;
  // Chapter 88: obese users losing weight are also checked against 2 g/kg
  // adjusted weight; never below the recommended maximum.
  const upperLimitG = adjusted !== null
    ? Math.max(
        proteinMax,
        Math.min(proteinCeilingG, OBESE_LOSS_PROTEIN.adviseAgainstAboveGPerAdjustedKg * adjusted),
      )
    : proteinCeilingG;

  const fatMin = (limits.fat.min * dailyCalories) / 9;
  const fatMax = (limits.fat.max * dailyCalories) / 9;
  // Carbohydrate takes the remaining energy, within 45-65 %.
  const carbMinKcal = Math.max(
    limits.carbohydrate.min * dailyCalories,
    dailyCalories - proteinMax * 4 - fatMax * 9,
  );
  const carbMaxKcal = Math.min(
    limits.carbohydrate.max * dailyCalories,
    dailyCalories - proteinMin * 4 - fatMin * 9,
  );

  return {
    proteinG: { min: round(proteinMin), max: round(proteinMax) },
    proteinUpperLimitG: round(upperLimitG),
    fatG: { min: round(fatMin), max: round(fatMax) },
    carbohydrateG: { min: round(carbMinKcal / 4), max: round(carbMaxKcal / 4) },
    proteinGPerKg: {
      min: round(proteinMin / weightKg, 2),
      max: round(proteinMax / weightKg, 2),
    },
    proteinClampedToEnergyShare: clamped,
    proteinBasis: adjusted !== null ? 'adjusted_body_weight' : 'body_weight',
    adjustedBodyWeightKg: adjusted !== null ? round(adjusted, 1) : null,
    saturatedFatMaxG: round((limits.saturatedFatMax * dailyCalories) / 9),
    sodiumMaxMg: SODIUM_MAX_MG,
    ...fiberSugarLimits(dailyCalories),
  };
}

export function weightProjection(
  adjustmentKcal: number,
  weightKg: number,
  heightCm: number,
): WeightProjection {
  const change = adjustmentKcal / HALL_KCAL_PER_KG_STEADY_STATE;
  const heightM = heightCm / 100;
  const eventualBmi = (weightKg + change) / (heightM * heightM);
  let warning: string | null = null;
  if (change < 0 && eventualBmi < 18.5) {
    warning =
      'Keeping this deficit long term is projected to bring BMI below 18.5; review the goal once the target weight is reached.';
  } else if (change > 0 && eventualBmi >= 25) {
    warning =
      'Keeping this surplus long term is projected to bring BMI to 25 or above; review the goal once the target weight is reached.';
  }
  return {
    eventualChangeKg: round(change, 1),
    firstYearChangeKg: round(change / 2, 1),
    eventualBmi: round(eventualBmi, 1),
    warning,
  };
}

/** Metrics of new input, after the chapter 84 checks (see the file comment). */
export function checkHealthInput(input: HealthInput): HealthMetrics {
  const heightM = input.heightCm / 100;
  const bmi = input.weightKg / (heightM * heightM);
  if (bmi < BMI_INPUT_RANGE.min || bmi > BMI_INPUT_RANGE.max) {
    throw new UnlikelyMeasurementsError(round(bmi, 1));
  }
  const metrics = calculateHealthMetrics(input);
  if (GOAL_ADJUSTMENTS[input.goal] < 0 && metrics.targetDailyCalories >= metrics.tdeeKcal) {
    throw new NoDeficitPossibleError(
      metrics.tdeeKcal,
      MINIMUM_DAILY_CALORIES[input.gender],
      ALLOWED_GOALS[metrics.bmiCategory].filter((goal) => GOAL_ADJUSTMENTS[goal] >= 0),
    );
  }
  return metrics;
}

/** Rules are only those of the BMI category: a stored profile must stay readable. */
export function calculateHealthMetrics(
  input: HealthInput,
  multipliers: Record<ActivityLevel, number> = ACTIVITY_MULTIPLIERS,
): HealthMetrics {
  for (const [name, value] of [
    ['age', input.age],
    ['heightCm', input.heightCm],
    ['weightKg', input.weightKg],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${name} must be a positive finite number.`);
    }
  }

  const heightM = input.heightCm / 100;
  const bmi = input.weightKg / (heightM * heightM);
  const category = bmiCategory(bmi);
  const allowed = ALLOWED_GOALS[category];
  if (!allowed.includes(input.goal)) {
    throw new GoalNotAllowedError(input.goal, category, allowed);
  }
  const bodyFat =
    1.2 * bmi + 0.23 * input.age + (input.gender === 'male' ? -16.2 : -5.4);
  const bmr =
    10 * input.weightKg +
    6.25 * input.heightCm -
    5 * input.age +
    (input.gender === 'male' ? 5 : -161);
  const tdee = bmr * multipliers[input.activityLevel];
  const rawTarget = Math.round(tdee + GOAL_ADJUSTMENTS[input.goal]);
  const floor = MINIMUM_DAILY_CALORIES[input.gender];
  const targetDailyCalories = Math.max(rawTarget, floor);
  const conditions = healthConditions(input.conditions);
  const macros = applyConditionTargets(
    macroTargets(targetDailyCalories, input.goal, input.weightKg, input.heightCm),
    conditions, targetDailyCalories, input.weightKg, input.heightCm,
  );

  return {
    bmi: round(bmi, 2),
    bmiCategory: category,
    bodyFatPercentage: round(bodyFat, 1),
    bodyFatCategory: bodyFatCategory(bodyFat, input.gender),
    bmrKcal: Math.round(bmr),
    tdeeKcal: Math.round(tdee),
    targetDailyCalories,
    calorieFloorApplied: rawTarget < floor,
    macroTargets: macros,
    micronutrientTargets: micronutrientTargets({
      gender: input.gender,
      age: input.age,
      activityLevel: input.activityLevel,
      goalAdjustmentKcal: GOAL_ADJUSTMENTS[input.goal],
      bmi,
      sodiumMaxMg: macros.sodiumMaxMg,
    }),
    weightProjection: weightProjection(
      targetDailyCalories - Math.round(tdee),
      input.weightKg,
      input.heightCm,
    ),
    conditions,
    potassiumLimitMg: potassiumLimit(input.potassiumLimitMg, conditions),
  };
}
