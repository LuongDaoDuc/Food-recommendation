import type { MealPlanDay, OffTarget } from './api/endpoints';
import { t } from './i18n';

const NUTRIENT_TEXT: Record<OffTarget['nutrient'], string> = {
  protein: 'protein', fat: 'fat', carbohydrate: 'carbohydrate', saturatedFat: 'saturated fat', sodium: 'sodium',
  fiber: 'fibre',
};
const tooText = (direction: OffTarget['direction']) => (direction === 'below' ? t('too low') : t('too high'));

/** "calories too high", "fibre too low": what the Backend says is off target. */
export function offTargetNames(calories: OffTarget['direction'] | null, off: readonly OffTarget[]): string[] {
  const nutrients = off.map((o) => `${t(NUTRIENT_TEXT[o.nutrient])} ${tooText(o.direction)}`);
  return calories === null ? nutrients : [`${t('calories')} ${tooText(calories)}`, ...nutrients];
}

/** Every target the day misses, calories (withinTolerance from the API) included. */
export function missedTargets(day: MealPlanDay): string[] {
  return offTargetNames(
    day.withinTolerance ? null : day.totalCalories < day.targetCalories ? 'below' : 'above', day.nutrition?.offTargets ?? [],
  );
}
