import { t } from './i18n';
import { label } from './ui';

type Slot = 'breakfast' | 'lunch' | 'dinner' | 'snack';

/** Order of meals and share of daily calories; must match LAYOUTS in Backend meal-planner.ts. */
export const MEAL_LAYOUTS: Record<number, Array<[Slot, number]>> = {
  3: [['breakfast', 0.25], ['lunch', 0.4], ['dinner', 0.35]],
  4: [['breakfast', 0.25], ['lunch', 0.35], ['snack', 0.1], ['dinner', 0.3]],
  5: [['breakfast', 0.25], ['snack', 0.1], ['lunch', 0.3], ['snack', 0.1], ['dinner', 0.25]],
  6: [['breakfast', 0.2], ['snack', 0.1], ['lunch', 0.3], ['snack', 0.1], ['dinner', 0.25], ['snack', 0.05]],
};

/**
 * "6 meals = 3 main meals (breakfast, lunch, dinner) + 3 snacks." and the order
 * of the day with each meal's share of daily calories; null outside 3–6.
 */
export function mealLayoutNote(meals: number): { summary: string; order: string } | null {
  const layout = MEAL_LAYOUTS[meals];
  if (!layout) return null;
  const snacks = layout.filter(([slot]) => slot === 'snack').length;
  const summary = snacks === 0
    ? t('3 main meals: breakfast, lunch and dinner. No snacks.')
    : t(snacks === 1
      ? '{n} meals = 3 main meals (breakfast, lunch, dinner) + 1 snack.'
      : '{n} meals = 3 main meals (breakfast, lunch, dinner) + {k} snacks.', { n: meals, k: snacks });
  const order = layout.map(([slot, share]) => `${label(slot)} ${Math.round(share * 100)}%`).join(' → ');
  return { summary, order: t('Order in the day (share of daily calories): {order}.', { order }) };
}
