/**
 * Chapter 100: daily vitamin and mineral needs (13 nutrients, user choice).
 *
 * Values: US/Canada Dietary Reference Intakes (Institute of Medicine /
 * National Academies), read on the Health Canada reproduction of the DRI
 * tables (vitamins and elements pages, "Page details: 2025-11-19"; read
 * 2026-12-14; Report/nguon_tham_khao_calo_dinh_duong.txt [13.1]).
 * Vitamin D and calcium are the 2011 values, potassium and sodium the 2019
 * values, the rest 1997-2001.
 *
 * The tables set needs by SEX and AGE GROUP only (14-18, 19-30, 31-50, 51-70,
 * > 70); body size, BMI and activity do not change them. Those only add notes
 * (MicronutrientNote), each from a source that was read:
 *   - smokers +35 mg vitamin C; vegetarians iron x1.8, zinc up to +50 %;
 *     over 50: B12 mainly from fortified foods or supplements (DRI table notes);
 *   - female athletes: iron needs may be up to 70 % above the average
 *     requirement; energy restriction makes low intakes likely (about 6 mg
 *     iron per 1,000 kcal); high body fat is a risk factor for low vitamin D
 *     status (Thomas, Erdman, Burke 2016, J Acad Nutr Diet 116:501-528).
 *
 * Upper limits (UL) apply to a total intake unless `upperLimitScope` says
 * otherwise (table footnotes). Sodium has no UL; its limit here is the WHO
 * 2,000 mg already used for meal plans (SODIUM_MAX_MG), stricter than the
 * DRI chronic disease risk reduction intake (CDRR) of 2,300 mg.
 *
 * Food.com publishes none of these nutrients, so meal plans are not checked
 * against them. Since ch.102 a plan prefers dishes with a trusted USDA estimate
 * (ch.101) when a day stays as close to its other targets (planner step 7).
 */

export const MICRONUTRIENTS = [
  'vitaminA', 'vitaminC', 'vitaminD', 'vitaminE', 'vitaminB6', 'folate', 'vitaminB12',
  'calcium', 'iron', 'magnesium', 'zinc', 'potassium', 'sodium',
] as const;
export type Micronutrient = (typeof MICRONUTRIENTS)[number];

export const MICRONUTRIENT_AGE_GROUPS = ['14-18', '19-30', '31-50', '51-70', '71+'] as const;
export type MicronutrientAgeGroup = (typeof MICRONUTRIENT_AGE_GROUPS)[number];

export type UpperLimitScope =
  /** Total intake from food, drinks and supplements. */
  | 'total'
  /** Vitamin A: preformed vitamin A (retinol) only, not carotenoids. */
  | 'preformed_only'
  /** Vitamin E, folate: synthetic forms only (supplements, fortified foods). */
  | 'synthetic_only'
  /** Magnesium: from medicines or supplements only, not food and water. */
  | 'supplements_only'
  /** Sodium: no UL; the WHO limit used for meal plans. */
  | 'who_limit'
  /** Sodium: the stricter limit of a health condition (ch.122). */
  | 'condition_limit';

export interface MicronutrientTarget {
  nutrient: Micronutrient;
  unit: 'mg' | 'µg';
  /** RDA, or AI where the tables have no RDA (potassium, sodium). */
  basis: 'RDA' | 'AI';
  amount: number;
  upperLimit: number | null;
  upperLimitScope: UpperLimitScope | null;
}

export const MICRONUTRIENT_NOTES = [
  'smokers_vitamin_c',
  'vegetarian_iron_zinc',
  'over_50_vitamin_b12',
  'pregnancy_not_covered',
  'active_female_iron',
  'energy_restriction',
  'body_fat_vitamin_d',
  'recipes_not_counted',
] as const;
export type MicronutrientNote = (typeof MICRONUTRIENT_NOTES)[number];

export interface MicronutrientTargets {
  standard: 'iom_dri';
  ageGroup: MicronutrientAgeGroup;
  targets: MicronutrientTarget[];
  notes: MicronutrientNote[];
}

const UNITS: Record<Micronutrient, 'mg' | 'µg'> = {
  vitaminA: 'µg', vitaminC: 'mg', vitaminD: 'µg', vitaminE: 'mg', vitaminB6: 'mg', folate: 'µg',
  vitaminB12: 'µg', calcium: 'mg', iron: 'mg', magnesium: 'mg', zinc: 'mg', potassium: 'mg', sodium: 'mg',
};
export const ADEQUATE_INTAKE: ReadonlySet<Micronutrient> = new Set(['potassium', 'sodium']);
export const UL_SCOPE: Record<Micronutrient, UpperLimitScope | null> = {
  vitaminA: 'preformed_only', vitaminC: 'total', vitaminD: 'total', vitaminE: 'synthetic_only',
  vitaminB6: 'total', folate: 'synthetic_only', vitaminB12: null, calcium: 'total', iron: 'total',
  magnesium: 'supplements_only', zinc: 'total', potassium: null, sodium: 'who_limit',
};

type Row = Record<Micronutrient, number>;
type Group = { male: Row; female: Row };

/**
 * RDA/AI per sex and age group (units in UNITS). Vitamin A as retinol activity
 * equivalents, folate as dietary folate equivalents, vitamin E as alpha-tocopherol.
 */
export const MICRONUTRIENT_INTAKES: Record<MicronutrientAgeGroup, Group> = {
  '14-18': {
    male: { vitaminA: 900, vitaminC: 75, vitaminD: 15, vitaminE: 15, vitaminB6: 1.3, folate: 400, vitaminB12: 2.4,
      calcium: 1300, iron: 11, magnesium: 410, zinc: 11, potassium: 3000, sodium: 1500 },
    female: { vitaminA: 700, vitaminC: 65, vitaminD: 15, vitaminE: 15, vitaminB6: 1.2, folate: 400, vitaminB12: 2.4,
      calcium: 1300, iron: 15, magnesium: 360, zinc: 9, potassium: 2300, sodium: 1500 },
  },
  '19-30': {
    male: { vitaminA: 900, vitaminC: 90, vitaminD: 15, vitaminE: 15, vitaminB6: 1.3, folate: 400, vitaminB12: 2.4,
      calcium: 1000, iron: 8, magnesium: 400, zinc: 11, potassium: 3400, sodium: 1500 },
    female: { vitaminA: 700, vitaminC: 75, vitaminD: 15, vitaminE: 15, vitaminB6: 1.3, folate: 400, vitaminB12: 2.4,
      calcium: 1000, iron: 18, magnesium: 310, zinc: 8, potassium: 2600, sodium: 1500 },
  },
  '31-50': {
    male: { vitaminA: 900, vitaminC: 90, vitaminD: 15, vitaminE: 15, vitaminB6: 1.3, folate: 400, vitaminB12: 2.4,
      calcium: 1000, iron: 8, magnesium: 420, zinc: 11, potassium: 3400, sodium: 1500 },
    female: { vitaminA: 700, vitaminC: 75, vitaminD: 15, vitaminE: 15, vitaminB6: 1.3, folate: 400, vitaminB12: 2.4,
      calcium: 1000, iron: 18, magnesium: 320, zinc: 8, potassium: 2600, sodium: 1500 },
  },
  '51-70': {
    male: { vitaminA: 900, vitaminC: 90, vitaminD: 15, vitaminE: 15, vitaminB6: 1.7, folate: 400, vitaminB12: 2.4,
      calcium: 1000, iron: 8, magnesium: 420, zinc: 11, potassium: 3400, sodium: 1500 },
    female: { vitaminA: 700, vitaminC: 75, vitaminD: 15, vitaminE: 15, vitaminB6: 1.5, folate: 400, vitaminB12: 2.4,
      calcium: 1200, iron: 8, magnesium: 320, zinc: 8, potassium: 2600, sodium: 1500 },
  },
  '71+': {
    male: { vitaminA: 900, vitaminC: 90, vitaminD: 20, vitaminE: 15, vitaminB6: 1.7, folate: 400, vitaminB12: 2.4,
      calcium: 1200, iron: 8, magnesium: 420, zinc: 11, potassium: 3400, sodium: 1500 },
    female: { vitaminA: 700, vitaminC: 75, vitaminD: 20, vitaminE: 15, vitaminB6: 1.5, folate: 400, vitaminB12: 2.4,
      calcium: 1200, iron: 8, magnesium: 320, zinc: 8, potassium: 2600, sodium: 1500 },
  },
};

/** Upper limits per age group (same for both sexes); null = none set. Sodium: WHO 2,000 mg. */
export const MICRONUTRIENT_UPPER_LIMITS: Record<MicronutrientAgeGroup, Record<Micronutrient, number | null>> = (() => {
  const adult = { vitaminA: 3000, vitaminC: 2000, vitaminD: 100, vitaminE: 1000, vitaminB6: 100, folate: 1000,
    vitaminB12: null, calcium: 2500, iron: 45, magnesium: 350, zinc: 40, potassium: null, sodium: 2000 };
  return {
    '14-18': { vitaminA: 2800, vitaminC: 1800, vitaminD: 100, vitaminE: 800, vitaminB6: 80, folate: 800,
      vitaminB12: null, calcium: 3000, iron: 45, magnesium: 350, zinc: 34, potassium: null, sodium: 2000 },
    '19-30': adult,
    '31-50': adult,
    '51-70': { ...adult, calcium: 2000 },
    '71+': { ...adult, calcium: 2000 },
  };
})();

/** DRI life-stage group of an age in years (14-18 covers age 18). */
export function micronutrientAgeGroup(age: number): MicronutrientAgeGroup {
  if (age <= 18) return '14-18';
  if (age <= 30) return '19-30';
  if (age <= 50) return '31-50';
  if (age <= 70) return '51-70';
  return '71+';
}

export interface MicronutrientInput {
  gender: 'male' | 'female';
  age: number;
  activityLevel: string;
  /** Daily calorie adjustment of the goal (negative = eating less than TDEE). */
  goalAdjustmentKcal: number;
  bmi: number;
  /** Sodium limit of the person's targets when it is below the WHO limit (ch.122). */
  sodiumMaxMg?: number;
}

/** Activity levels for the female athlete iron note (Thomas et al. 2016). */
const HIGH_ACTIVITY = new Set(['active', 'very_active']);

export function micronutrientTargets(input: MicronutrientInput): MicronutrientTargets {
  const ageGroup = micronutrientAgeGroup(input.age);
  const row = MICRONUTRIENT_INTAKES[ageGroup][input.gender];
  const upper = MICRONUTRIENT_UPPER_LIMITS[ageGroup];
  const targets = MICRONUTRIENTS.map((nutrient): MicronutrientTarget => ({
    nutrient,
    unit: UNITS[nutrient],
    basis: ADEQUATE_INTAKE.has(nutrient) ? 'AI' : 'RDA',
    amount: row[nutrient],
    upperLimit: upper[nutrient],
    upperLimitScope: upper[nutrient] === null ? null : UL_SCOPE[nutrient],
  }));
  const sodium = targets.find((target) => target.nutrient === 'sodium')!;
  if (input.sodiumMaxMg !== undefined && input.sodiumMaxMg < (sodium.upperLimit ?? Infinity)) {
    sodium.upperLimit = input.sodiumMaxMg;
    sodium.upperLimitScope = 'condition_limit';
  }
  const notes: MicronutrientNote[] = ['smokers_vitamin_c', 'vegetarian_iron_zinc'];
  if (input.age > 50) notes.push('over_50_vitamin_b12');
  if (input.gender === 'female') notes.push('pregnancy_not_covered');
  if (input.gender === 'female' && HIGH_ACTIVITY.has(input.activityLevel)) notes.push('active_female_iron');
  if (input.goalAdjustmentKcal < 0) notes.push('energy_restriction');
  if (input.bmi >= 30) notes.push('body_fat_vitamin_d');
  notes.push('recipes_not_counted');
  return { standard: 'iom_dri', ageGroup, targets, notes };
}
