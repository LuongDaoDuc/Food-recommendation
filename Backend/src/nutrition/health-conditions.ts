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
 *   preference - between dishes that meet every target equally well
 *                (conditionPoints in meal-plans/condition-points.ts):
 *     iron_deficiency     iron; osteoporosis: calcium and vitamin D;
 *     type2_diabetes      less sugar.
 *   filter    - lactose_intolerance leaves out dairy (conditionExclusions).
 *                Stricter than NIDDK, which says many people tolerate about
 *                12 g of lactose at once: recipes do not state their lactose.
 *   note only - chronic_kidney_disease, gout, fatty_liver, reflux_gastritis,
 *                kidney_stones: what helps depends on the stage, the tests or
 *                the person, so a plan is not changed and the person is told so.
 *
 * Conditions combine by the strictest limit; nothing here loosens a limit that
 * protects everyone (sodium, saturated fat, fat, fibre, minimum calories).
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
] as const;
export type HealthCondition = (typeof HEALTH_CONDITIONS)[number];

/** The conditions of a stored value, in the order of HEALTH_CONDITIONS; unknown values are dropped. */
export function healthConditions(value: unknown): HealthCondition[] {
  return Array.isArray(value) ? HEALTH_CONDITIONS.filter((condition) => value.includes(condition)) : [];
}

export const HYPERTENSION_SODIUM_MAX_MG = 1500;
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
): MacroTargets {
  const has = (...names: HealthCondition[]) => names.some((name) => conditions.includes(name));
  let targets = base;
  if (has('hypertension', 'cardiovascular')) {
    targets = { ...targets, sodiumMaxMg: Math.min(targets.sodiumMaxMg, HYPERTENSION_SODIUM_MAX_MG) };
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
  return targets;
}

/** Words added to the excluded ingredients ('dairy' is a food group of the ingredient filter). */
export function conditionExclusions(conditions: readonly HealthCondition[]): string[] {
  return conditions.includes('lactose_intolerance') ? ['dairy'] : [];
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
