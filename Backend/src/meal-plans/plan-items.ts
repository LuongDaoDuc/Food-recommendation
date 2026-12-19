import type { MealPlanItem } from '@prisma/client';
import { RecipeSummary } from '../ml/ml.types';
import {
  DAILY_TOLERANCE, DayNutrition, nutrientsFromPdv, NutritionTargets, pdvForStorage, PlannedItem, recipeFiberSugar,
  scaleRecipe, summarizeNutrients, targetPenalty,
} from './meal-planner';
import { type StoredSideFood, storedSideRecipe } from './side-foods';

/** The stored columns that say what a dish adds to its day. */
export type DishRow = Pick<
  MealPlanItem,
  'recipeId' | 'recipeName' | 'category' | 'calories' | 'servings' | 'proteinPdv' | 'fatPdv' | 'carbohydratesPdv'
  | 'saturatedFatPdv' | 'sodiumPdv' | 'fiberG' | 'sugarG'
>;

/** %DV columns of a stored item; exact equivalents of published grams when available. */
export function itemPdv(recipe: RecipeSummary) {
  const pdv = pdvForStorage(recipe);
  return {
    proteinPdv: pdv.protein_pdv ?? null,
    fatPdv: pdv.total_fat_pdv ?? null,
    carbohydratesPdv: pdv.carbohydrates_pdv ?? null,
    saturatedFatPdv: pdv.saturated_fat_pdv ?? null,
    sodiumPdv: pdv.sodium_pdv ?? null,
    // Chapter 98: published grams per serving, advice only.
    ...recipeFiberSugar(recipe),
  };
}

/** The dish columns of a plan item the planner chose. */
export function plannedItemData(item: Pick<PlannedItem, 'recipe' | 'servings' | 'targetCalories' | 'score'>) {
  return {
    recipeId: item.recipe.id,
    recipeName: item.recipe.name.slice(0, 300),
    category: item.recipe.category,
    calories: item.recipe.calories,
    servings: item.servings,
    suggestedServings: item.servings,
    targetCalories: item.targetCalories,
    ...itemPdv(item.recipe),
    score: item.score,
  };
}

/** Ch.108: one item's nutrients as eaten (servings included); null without complete %DV. */
export function itemNutrition(item: DishRow) {
  const n = nutrientsFromPdv({
    protein_pdv: item.proteinPdv,
    total_fat_pdv: item.fatPdv,
    carbohydrates_pdv: item.carbohydratesPdv,
    saturated_fat_pdv: item.saturatedFatPdv,
    sodium_pdv: item.sodiumPdv,
  });
  if (!n) return null;
  const r = (value: number) => Math.round(value * item.servings * 10) / 10;
  return {
    proteinG: r(n.proteinG),
    fatG: r(n.fatG),
    saturatedFatG: r(n.saturatedFatG),
    carbohydrateG: r(n.carbohydrateG),
    sodiumMg: Math.round(n.sodiumMg * item.servings),
  };
}

/** Day nutrition from stored plan items as eaten (same rules as the planner). */
export function nutritionFromItems(
  items: readonly DishRow[],
  targets: NutritionTargets | null,
  sides: readonly StoredSideFood[] = [],
): DayNutrition | null {
  const total = { proteinG: 0, fatG: 0, carbohydrateG: 0, saturatedFatG: 0, sodiumMg: 0 };
  let fiberG: number | null = 0;
  for (const item of items) {
    const n = nutrientsFromPdv({
      protein_pdv: item.proteinPdv,
      total_fat_pdv: item.fatPdv,
      carbohydrates_pdv: item.carbohydratesPdv,
      saturated_fat_pdv: item.saturatedFatPdv,
      sodium_pdv: item.sodiumPdv,
    });
    if (!n) return null;
    const s = item.servings;
    total.proteinG += n.proteinG * s;
    total.fatG += n.fatG * s;
    total.carbohydrateG += n.carbohydrateG * s;
    total.saturatedFatG += n.saturatedFatG * s;
    total.sodiumMg += n.sodiumMg * s;
    fiberG = fiberG === null || item.fiberG === null ? null : fiberG + item.fiberG * s;
  }
  // ch.111: side foods count like dishes (amounts already for the portions eaten).
  for (const side of sides) {
    total.proteinG += side.proteinG;
    total.fatG += side.fatG;
    total.carbohydrateG += side.carbohydrateG;
    total.saturatedFatG += side.saturatedFatG;
    total.sodiumMg += side.sodiumMg;
    fiberG = fiberG === null ? null : fiberG + (side.fiberG ?? 0);
  }
  return summarizeNutrients({ ...total, fiberG }, targets);
}

/** A stored plan item as a recipe summary (calories and %DV are all the swap needs). */
export function itemAsRecipe(item: DishRow): RecipeSummary {
  return {
    id: item.recipeId,
    name: item.recipeName,
    minutes: null,
    category: item.category,
    calories: item.calories,
    nutritionPdv: {
      protein_pdv: item.proteinPdv,
      total_fat_pdv: item.fatPdv,
      carbohydrates_pdv: item.carbohydratesPdv,
      saturated_fat_pdv: item.saturatedFatPdv,
      sodium_pdv: item.sodiumPdv,
    },
    // Only fibre and sugar are kept as grams (ch.98); the other nutrients come from the %DV above.
    nutrition: { fiberG: item.fiberG, sugarG: item.sugarG },
    dietary: {},
    ingredients: [],
    tags: [],
    ratingsCount: 0,
  } as unknown as RecipeSummary;
}

export interface DayJudgement {
  totalCalories: number;
  withinTolerance: boolean;
  /** Null when a dish lacks nutrition data. */
  nutrition: DayNutrition | null;
  /** The day as the plan page shows it: calories within the tolerance and no target missed. */
  onTarget: boolean;
  /** How far the day is from its targets; 0 = every target met. */
  penalty: number;
}

/**
 * A day judged exactly as the plan page shows it: stored values, rounded day
 * total, calories within DAILY_TOLERANCE and every target met. A day that
 * cannot be checked (a dish without numbers) is judged on its calories.
 */
export function judgeDay(
  items: readonly DishRow[],
  sides: readonly StoredSideFood[],
  dailyCalories: number,
  targets: NutritionTargets | null,
): DayJudgement {
  const totalCalories = Math.round(
    items.reduce((sum, item) => sum + (item.calories ?? 0) * item.servings, 0)
    + sides.reduce((sum, side) => sum + side.calories, 0),
  );
  const withinTolerance = Math.abs(totalCalories - dailyCalories) / dailyCalories <= DAILY_TOLERANCE;
  const nutrition = nutritionFromItems(items, targets, sides);
  const eaten = [
    ...items.map((item) => scaleRecipe(itemAsRecipe(item), item.servings)),
    ...sides.map(storedSideRecipe),
  ];
  return {
    totalCalories,
    withinTolerance,
    nutrition,
    onTarget: withinTolerance && nutrition?.withinTargets !== false,
    penalty: targetPenalty(eaten, dailyCalories, targets ?? undefined),
  };
}
