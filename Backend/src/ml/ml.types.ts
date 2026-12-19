export const DIETARY_FLAGS = [
  'vegetarian',
  'vegan',
  'gluten_free',
  'dairy_free',
  'nut_free',
] as const;
export type DietaryFlag = (typeof DIETARY_FLAGS)[number];

export const RECIPE_CATEGORIES = [
  'breakfast',
  'appetizer',
  'main_dish',
  'side_dish',
  'dessert',
  'beverage',
  'salad',
  'soup',
  'bread',
  /** Sauces, dressings, crusts, ... - never used for a meal slot. */
  'condiment',
  'other',
] as const;
export type RecipeCategory = (typeof RECIPE_CATEGORIES)[number];

/** Per-serving amounts published by Food.com (Kaggle "Recipes and Reviews" export). */
export interface RecipeGrams {
  calories: number;
  proteinG: number;
  fatG: number;
  carbohydrateG: number;
  saturatedFatG: number | null;
  fiberG: number | null;
  sugarG: number | null;
  sodiumMg: number | null;
  cholesterolMg: number | null;
  source: 'foodcom_grams';
}

/** A stand-in photo for a recipe without its own. It shows something else: always label it. */
export interface RecipeIllustration {
  url: string;
  /** same_name = Food.com photo of another recipe with this name; similar_name = Food.com photo of the recipe with the most similar name (ch.92); dish_type = open photo (Commons/Flickr) of this kind of dish or category. */
  kind: 'same_name' | 'similar_name' | 'dish_type';
  title: string | null;
  author: string | null;
  license: string | null;
  licenseUrl: string | null;
  /** Where it comes from: /recipes/<id> for same_name and similar_name, the Commons or Flickr page for dish_type. */
  pageUrl: string | null;
}

export interface RecipeSummary {
  id: number;
  name: string;
  minutes: number | null;
  category: string | null;
  calories: number | null;
  nutritionPdv: Record<string, number | null>;
  /** Null/absent when the ML service has no enrichment row for the recipe. */
  nutrition?: RecipeGrams | null;
  servings?: number | null;
  imageUrl?: string | null;
  illustration?: RecipeIllustration | null;
  dietary: Record<string, boolean>;
  /**
   * ch.101: USDA FoodData Central estimate; only for recipes whose estimate matched Food.com.
   * Sent with recipe details, and with ranking lists asked with includeMicronutrients (ch.102).
   */
  estimatedMicronutrients?: EstimatedMicronutrients | null;
  /** Added by micronutrientRich after the usual list (ch.110); the planner uses it in step 7 only. */
  micronutrientRich?: boolean;
  ingredients: string[];
  tags: string[];
  /** Cuisine choices (with hyphens) from all tags; `tags` has only the first 15 (ch.83). */
  cuisines?: string[];
  ratingsCount: number;
  /** foodcom_kaggle = extended catalogue (no tags/interactions, no dietary flags). */
  catalogue?: 'foodcom_raw' | 'foodcom_kaggle';
  /** Ingredient lines the Kaggle list lost (ch.53); 0 for RAW recipes and when the full lines are known (ch.73). */
  missingIngredientLines?: number;
  score?: number;
}

export interface RecipeDetail extends RecipeSummary {
  description: string;
  steps: string[];
  yieldText?: string | null;
  /** Ingredient lines with amounts and units, for the whole recipe (ch.72). */
  ingredientLines?: string[] | null;
  /** A line offers a choice ("a or b"); the source may have dropped another option. */
  ingredientLinesMayOmitChoices?: boolean;
  /** Ingredient names that no line has; only sent with ingredientLinesMayOmitChoices. */
  otherIngredientNames?: string[];
}

/** The 12 vitamins and minerals estimated per recipe (sodium is published by Food.com). */
export const ESTIMATED_MICRONUTRIENTS = [
  'vitaminA', 'vitaminC', 'vitaminD', 'vitaminE', 'vitaminB6', 'folate', 'vitaminB12',
  'calcium', 'iron', 'magnesium', 'zinc', 'potassium',
] as const;
export type EstimatedMicronutrient = (typeof ESTIMATED_MICRONUTRIENTS)[number];

export interface EstimatedMicronutrients {
  source: 'usda_fdc_estimate';
  /** Per serving, in the units of micronutrients.ts; null = the matched foods do not give it. */
  perServing: Record<EstimatedMicronutrient, number | null>;
}

/** Preference filters shared by every ranking request. */
export interface PreferenceFilters {
  dietary?: string[];
  cuisines?: string[];
  favoriteIngredients?: string[];
  excludedIngredients?: string[];
  maxCookMinutes?: number | null;
  excludeRecipeIds?: number[];
  /** Rank these recipes only (ch.125), e.g. to check whether a dish passes the filters; at most 500. */
  onlyRecipeIds?: number[];
  categories?: string[];
}

export interface MacroShares {
  protein: number;
  fat: number;
  carbohydrate: number;
}

export interface ProfileRecommendationRequest extends PreferenceFilters {
  limit: number;
  targetCaloriesPerMeal?: number;
  /** Target protein/fat/carbohydrate shares of energy (sum ~1); ranks recipes with a close macro split higher. */
  targetMacroShares?: MacroShares;
  strict?: boolean;
  /** Take the recipes of each cuisine in turn, then the usual ranking (ch.83). */
  balanceCuisines?: boolean;
  /** Add up to this many recipes per cuisine after the usual `limit` (ch.83). */
  perCuisineLimit?: number;
  /** Each recipe carries estimatedMicronutrients (null = no trusted estimate), ch.102. */
  includeMicronutrients?: boolean;
  /**
   * Add up to `limit` trusted recipes richest in `needs` (daily amount per
   * nutrient) after the usual list (ch.110).
   */
  micronutrientRich?: { limit: number; needs: Partial<Record<string, number>> };
  /** Only recipes with a trusted estimate of potassium, at most this much per 1,000 kcal (ch.129). */
  maxPotassiumMgPer1000Kcal?: number;
  /** Ch.129: only dishes with at least this much published fibre. */
  minFiberGPer1000Kcal?: number;
}

export interface HybridRecommendationRequest extends PreferenceFilters {
  limit: number;
  userId: string;
  seedRecipeIds: number[];
  ratedRecipeIds?: number[];
  /** ch.58: re-rank the hybrid candidates by closeness to this per-meal calorie target. */
  targetCaloriesPerMeal?: number;
}

/** A recipe found by the ingredients a person has (ch.126). */
export interface PantryRecipe extends RecipeSummary {
  /** How many of the asked ingredients it uses. */
  matchedTerms: number;
  /** Its ingredient names that were asked for. */
  atHand: string[];
  /** Its other ingredient names, without water, salt and pepper. */
  toBuy: string[];
  /** Further ingredient lines whose names the source lost. */
  unlistedIngredients: number;
}

export interface PantryResult {
  items: PantryRecipe[];
  /** Recipes with at least one of the ingredients. */
  total: number;
  /** Recipes with all of them. */
  withAll: number;
  /** Asked ingredients no recipe lists. */
  unknown: string[];
}

/** unreachable: no valid answer from the ML service. */
export const ML_STATES = ['ready', 'loading', 'failed', 'unreachable'] as const;
export type MlState = (typeof ML_STATES)[number];

export interface MlServiceStatus {
  status: MlState;
  /** Recipes in the catalogue; null unless ready. */
  recipes: number | null;
}
