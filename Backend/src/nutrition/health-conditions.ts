/**
 * Chapter 122: common health conditions a person may tick in the health
 * profile (list approved by the user, 2026-12-18; asked for by the thesis
 * supervisor). Obesity is not listed: BMI already handles it. The app
 * never diagnoses and never replaces a doctor; every condition shows a note.
 *
 * Three kinds of effect, each from a source that was read (full entries:
 * Report/nguon_tham_khao_calo_dinh_duong.txt, section 18):
 *
 *   targets   - a daily target is changed (applyConditionTargets):
 *     hypertension        sodium <= 1,500 mg: the "ideal" limit of the 2025
 *                         AHA/ACC guideline (Jones et al., section 5.1, table 12).
 *     high_blood_lipids   saturated fat <= 6 % of energy (Eckel et al. 2013,
 *                         AHA/ACC lifestyle guideline: 5-6 % for adults who
 *                         would benefit from lowering LDL cholesterol). The
 *                         2026 lipid guideline gives no percentage.
 *     cardiovascular      both of the above. For sodium the 2013 guideline
 *                         names <= 2,400 mg and says 1,500 mg lowers blood
 *                         pressure further.
 *     type2_diabetes      Vietnamese Ministry of Health, Decision 5481/QD-BYT
 *                         (2020), 5.2.2-5.2.3: carbohydrate 50-60 % of energy
 *                         and at least 130 g, fat 20-25 %, protein 15-20 %,
 *                         saturated fat < 10 %, sodium 2,000 mg. (Its summary
 *                         line says fat 20-30 %; 20-25 % of the detailed
 *                         section satisfies both.) The ADA Standards of Care
 *                         say there is no ideal split for everyone. These ranges
 *                         replace the protein rule of the goal: 25 % protein of
 *                         a weight-loss goal is above the source's 20 %.
 *     chronic_kidney_disease  sodium < 2,000 mg (KDIGO 2024, 3.3.2.1; already
 *                         the limit for everyone). Protein (ch.128), by stage:
 *                         stage 3-5 without dialysis: 0.8 g/kg ("maintaining"
 *                         0.8, KDIGO 3.3.1.1; "0.8 or less", Decision 2388),
 *                         see KIDNEY_PROTEIN; stage 1-2 or unknown: at most
 *                         1.3 g/kg (KDIGO practice point 3.3.1.1, Decision
 *                         2388). Dialysis: no plan is made (refusesPlans): the
 *                         need is different and no source here gives it.
 *                         Potassium and phosphorus depend on blood tests, so they change a
 *                         plan only when the person says a doctor asked for it:
 *       ckd_limit_potassium   dishes with less potassium are preferred, the plan no longer
 *                         looks for potassium, side foods have at most 200 mg as served
 *                         (condition-points.ts, condition-foods.ts). Decision 2388: only for
 *                         stages 4-5; KDIGO 2024, 3.11.5.2: stages 3-5 with a history or risk
 *                         of high potassium. Ch.129: the amount a day the doctor gave, when the
 *                         person types it (potassiumLimit, meal-plans/potassium-limit.ts).
 *       ckd_limit_phosphorus  dairy and nuts are left out (Decision 2388, 4.8.3.1: less
 *                         protein, no dairy, some nuts such as almonds, processed food).
 *                         No recipe or side food here states its phosphorus.
 *     kidney_stones (ch.128)  protein 0.8-1.0 g/kg of normal body weight
 *                         (Siener 2021, table 4, written for calcium oxalate
 *                         stones; NIDDK advises less animal protein for oxalate,
 *                         phosphate and uric acid stones alike).
 *                         These protein ranges replace those of the goal and of
 *                         diabetes; carbohydrate may then go up to 65 %.
 *   preference - between dishes that meet every target equally well
 *                (conditionPoints in meal-plans/condition-points.ts):
 *     iron_deficiency     iron and vitamin C; osteoporosis: calcium and vitamin D;
 *     hypertension        potassium (ch.128, not with kidney disease);
 *     type2_diabetes, hypertension, high_blood_lipids, cardiovascular: less sugar;
 *     gout, fatty_liver   (ch.127) the plan is built first without the foods their
 *                         sources say to limit, targets come first (buildWithoutLimitedFoods,
 *                         meal-plans/condition-foods.ts); fatty_liver also less sugar.
 *   filter    - lactose_intolerance leaves out dairy (conditionExclusions).
 *                Stricter than NIDDK, which says many people tolerate about
 *                12 g of lactose at once: recipes do not state their lactose.
 *                calcium_oxalate_stones (ch.127) leaves out the foods NIDDK
 *                names for this type of stone (spinach, rhubarb, nuts, peanuts,
 *                wheat bran) and the two other foods with the most oxalate in
 *                Siener 2021, table 4 (sorrel, Swiss chard).
 *   Foods to limit (ch.127-128, meal-plans/condition-foods.ts) also for blood
 *                pressure, blood lipids, heart disease, diabetes, anaemia, kidney
 *                disease, stones and reflux. Since ch.128 no condition is a note only.
 *
 * Conditions combine by the strictest limit; nothing here loosens a limit that
 * protects everyone (sodium, saturated fat, fat, fibre, minimum calories).
 * When one condition prefers what another limits (ch.127), limiting wins: see
 * conditionPoints.
 */
import type { MacroTargets } from './nutrition.calculator';

export const HEALTH_CONDITIONS = [
  'hypertension',
  'high_blood_lipids',
  'cardiovascular',
  'type2_diabetes',
  'iron_deficiency',
  'osteoporosis',
  'lactose_intolerance',
  'chronic_kidney_disease',
  'gout',
  'fatty_liver',
  'reflux_gastritis',
  'kidney_stones',
  'calcium_oxalate_stones',
  // Ch.128. Sent together with kidney_stones or chronic_kidney_disease, as the type and the stage.
  'uric_acid_stones',
  'ckd_stage_1_2',
  'ckd_stage_3_5',
  'ckd_dialysis',
  // Ch.128, only when a doctor told the person to: they depend on blood tests.
  'ckd_limit_potassium',
  'ckd_limit_phosphorus',
] as const;
export type HealthCondition = (typeof HEALTH_CONDITIONS)[number];

/** The conditions of a stored value, in the order of HEALTH_CONDITIONS; unknown values are dropped. */
export function healthConditions(value: unknown): HealthCondition[] {
  return Array.isArray(value) ? HEALTH_CONDITIONS.filter((condition) => value.includes(condition)) : [];
}

/**
 * Ch.129: the most potassium a day, as the person's own doctor gave it. No
 * source here names an amount, so the app never proposes one; these bounds
 * only catch typing mistakes (own choice).
 */
export const POTASSIUM_LIMIT_MG = { min: 1000, max: 5000 } as const;

/** The limit a plan follows: only with the doctor's advice to eat less potassium. */
export function potassiumLimit(value: number | null | undefined, conditions: readonly HealthCondition[]): number | null {
  return typeof value === 'number' && conditions.includes('ckd_limit_potassium') ? value : null;
}

export const HYPERTENSION_SODIUM_MAX_MG = 1500;
/** KDIGO 2024, recommendation 3.3.2.1. */
export const KIDNEY_DISEASE_SODIUM_MAX_MG = 2000;
/**
 * Ch.128, g per kg per day. Stage 3-5: the sources name one number, 0.8, and a
 * day needs some room, so plans stay just under it (0.7 is our own choice;
 * 0.55-0.60 is a diet that needs supervision, Decision 2388).
 */
export const KIDNEY_PROTEIN = { stage3to5: { min: 0.7, max: 0.8 }, other: { min: 0.8, max: 1.3 } } as const;
/** Ch.128, g per kg of normal body weight (BMI 18.5-25). */
export const STONES_PROTEIN = { min: 0.8, max: 1.0 } as const;

/** Conditions no plan is made for (ch.128). */
export function refusesPlans(conditions: readonly HealthCondition[]): boolean {
  return conditions.includes('ckd_dialysis');
}

/** The targets with a protein range that a condition asks for; nothing above the limit that already held. */
function withProtein(targets: MacroTargets, range: { min: number; max: number }, dailyCalories: number, weightKg: number): MacroTargets {
  const max = Math.round(Math.min(targets.proteinUpperLimitG, range.max));
  const min = Math.round(Math.min(targets.proteinG.min, range.min));
  // Less protein: carbohydrate and fat take its place, carbohydrate up to the general 65 %.
  const carbMax = Math.round(Math.min(0.65 * dailyCalories, dailyCalories - min * 4 - targets.fatG.min * 9) / 4);
  return {
    ...targets,
    proteinG: { min, max },
    proteinUpperLimitG: max,
    proteinGPerKg: { min: Math.round((min / weightKg) * 100) / 100, max: Math.round((max / weightKg) * 100) / 100 },
    proteinClampedToEnergyShare: false,
    proteinBasis: 'body_weight',
    adjustedBodyWeightKg: null,
    carbohydrateG: { min: targets.carbohydrateG.min, max: Math.max(targets.carbohydrateG.max, carbMax) },
  };
}

export const LIPIDS_SATURATED_FAT_MAX_SHARE = 0.06;
export const DIABETES_ENERGY_SHARES = {
  protein: { min: 0.15, max: 0.2 },
  fat: { min: 0.2, max: 0.25 },
  carbohydrate: { min: 0.5, max: 0.6 },
  carbohydrateMinG: 130,
} as const;

/** The daily targets of a person with these conditions (see the file comment). */
export function applyConditionTargets(
  base: MacroTargets,
  conditions: readonly HealthCondition[],
  dailyCalories: number,
  weightKg: number,
  heightCm: number,
): MacroTargets {
  const has = (...names: HealthCondition[]) => names.some((name) => conditions.includes(name));
  let targets = base;
  if (has('hypertension', 'cardiovascular')) {
    targets = { ...targets, sodiumMaxMg: Math.min(targets.sodiumMaxMg, HYPERTENSION_SODIUM_MAX_MG) };
  }
  const kidneys = has('chronic_kidney_disease', 'ckd_stage_1_2', 'ckd_stage_3_5', 'ckd_dialysis');
  if (kidneys) {
    targets = { ...targets, sodiumMaxMg: Math.min(targets.sodiumMaxMg, KIDNEY_DISEASE_SODIUM_MAX_MG) };
  }
  if (has('high_blood_lipids', 'cardiovascular')) {
    const limit = Math.round((LIPIDS_SATURATED_FAT_MAX_SHARE * dailyCalories) / 9);
    targets = { ...targets, saturatedFatMaxG: Math.min(targets.saturatedFatMaxG, limit) };
  }
  if (has('type2_diabetes')) {
    const { protein, fat, carbohydrate, carbohydrateMinG } = DIABETES_ENERGY_SHARES;
    const grams = (share: number, kcalPerG: number) => Math.round((share * dailyCalories) / kcalPerG);
    const proteinG = { min: grams(protein.min, 4), max: grams(protein.max, 4) };
    const carbMax = grams(carbohydrate.max, 4);
    targets = {
      ...targets,
      proteinG,
      proteinUpperLimitG: proteinG.max,
      proteinGPerKg: {
        min: Math.round((proteinG.min / weightKg) * 100) / 100,
        max: Math.round((proteinG.max / weightKg) * 100) / 100,
      },
      proteinClampedToEnergyShare: true,
      proteinBasis: 'body_weight',
      adjustedBodyWeightKg: null,
      fatG: { min: grams(fat.min, 9), max: grams(fat.max, 9) },
      carbohydrateG: { min: Math.min(carbMax, Math.max(carbohydrateMinG, grams(carbohydrate.min, 4))), max: carbMax },
    };
  }
  // Ch.128: after diabetes, whose guideline also gives 0.8 g/kg with kidney disease.
  if (has('kidney_stones', 'calcium_oxalate_stones', 'uric_acid_stones')) {
    const h2 = (heightCm / 100) ** 2;
    const normalKg = Math.min(Math.max(weightKg, 18.5 * h2), 25 * h2);
    targets = withProtein(targets, { min: STONES_PROTEIN.min * normalKg, max: STONES_PROTEIN.max * normalKg }, dailyCalories, weightKg);
  }
  if (kidneys) {
    const late = has('ckd_stage_3_5');
    const perKg = late ? KIDNEY_PROTEIN.stage3to5 : KIDNEY_PROTEIN.other;
    // Fat 20-30 % also with diabetes: Decision 5481 gives both 20-25 % and 20-30 %, and less protein needs the room.
    if (late && has('type2_diabetes')) targets = { ...targets, fatG: { min: targets.fatG.min, max: Math.round((0.3 * dailyCalories) / 9) } };
    targets = withProtein(targets, { min: perKg.min * weightKg, max: perKg.max * weightKg }, dailyCalories, weightKg);
  }
  return targets;
}

/** Words added to the excluded ingredients ('dairy' and 'nuts', with peanuts, are food groups of the ingredient filter). */
const EXCLUDED_BY_CONDITION: Partial<Record<HealthCondition, readonly string[]>> = {
  lactose_intolerance: ['dairy'],
  calcium_oxalate_stones: ['spinach', 'rhubarb', 'sorrel', 'swiss chard', 'nuts', 'wheat bran'],
  ckd_limit_phosphorus: ['dairy', 'nuts'],
};
export function conditionExclusions(conditions: readonly HealthCondition[]): string[] {
  return conditions.flatMap((condition) => EXCLUDED_BY_CONDITION[condition] ?? []);
}

/** `filters` with the exclusions of the conditions added. */
export function withConditionExclusions<T extends { excludedIngredients?: string[] }>(
  filters: T,
  conditions: readonly HealthCondition[],
): T {
  const words = conditionExclusions(conditions);
  if (words.length === 0) return filters;
  return { ...filters, excludedIngredients: [...new Set([...(filters.excludedIngredients ?? []), ...words])] };
}
