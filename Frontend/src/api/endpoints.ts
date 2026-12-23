import { flash } from '../flash';
import { getLang } from '../i18n';
import { api, API_BASE, ApiError, guestToken, setSession, TokenResponse, withoutRefresh } from './client';

// ---- shared vocabularies (mirror Backend DTOs) ----
export const DIETARY_FLAGS = ['vegetarian', 'vegan', 'gluten_free', 'dairy_free', 'nut_free'] as const;
export const CUISINES = [
  'italian', 'mexican', 'chinese', 'indian', 'french', 'japanese', 'thai',
  'mediterranean', 'american', 'middle_eastern', 'spanish', 'greek', 'vietnamese', 'korean',
] as const;
export const RECIPE_CATEGORIES = [
  'breakfast', 'appetizer', 'main_dish', 'side_dish', 'dessert', 'beverage',
  'salad', 'soup', 'bread', 'condiment', 'other',
] as const;
export const GENDERS = ['male', 'female'] as const;
export const ACTIVITY_LEVELS = ['sedentary', 'light', 'moderate', 'active', 'very_active'] as const;
export const GOALS = ['lose_weight', 'lose_weight_mild', 'maintain', 'gain_weight_mild', 'gain_weight'] as const;

export interface Preferences {
  dietaryFlags?: string[];
  cuisines?: string[];
  favoriteIngredients?: string[];
  excludedIngredients?: string[];
  maxCookMinutes?: number | null;
  /** Ch.122: blood type food list preferred in meal plans; null = off. */
  bloodType?: string | null;
}

/** Ch.122: listed foods found in the dishes of a plan. */
export interface BloodTypeFoods {
  bloodType: string;
  items: Array<{ recipeId: number; recommended: string[]; avoid: string[] }>;
}

export interface UserProfile extends Required<Omit<Preferences, 'maxCookMinutes' | 'bloodType'>> {
  displayName: string | null;
  maxCookMinutes: number | null;
  /** Absent from an older Backend. */
  bloodType?: string | null;
  updatedAt: string | null;
}

export interface HealthInput {
  gender: string;
  age: number;
  heightCm: number;
  weightKg: number;
  activityLevel: string;
  goal: string;
  /** Ch.122: health conditions (conditions.tsx). Left out when saving: the stored list is kept. */
  conditions?: string[];
  /** Ch.129: the most potassium a day a doctor gave, mg; null = none. Left out when saving: the stored one is kept. */
  potassiumLimitMg?: number | null;
}

export interface Range { min: number; max: number }

export interface HealthMetrics {
  bmi: number;
  bmiCategory: string;
  /** null when the estimate is not plausible. */
  bodyFatPercentage: number | null;
  bodyFatCategory: string | null;
  bmrKcal: number;
  tdeeKcal: number;
  targetDailyCalories: number;
  calorieFloorApplied: boolean;
  /** Ch.122: the conditions the targets follow; absent from an older Backend. */
  conditions?: string[];
  potassiumLimitMg?: number | null;
  macroTargets: {
    proteinG: Range;
    proteinUpperLimitG: number;
    fatG: Range;
    carbohydrateG: Range;
    saturatedFatMaxG: number;
    sodiumMaxMg: number;
    /** Fibre at least, g/day (ch.98; a meal plan target since ch.99). Optional: absent from an older Backend. */
    fiberMinG?: number;
    /** Advice only (ch.98): sugar below, g/day (WHO free sugars < 10 % of energy). */
    sugarMaxG?: number;
  };
  /** Ch.100: information only. Optional: absent from an older Backend. */
  micronutrientTargets?: MicronutrientTargets;
  weightProjection: { eventualChangeKg: number; firstYearChangeKg: number; eventualBmi: number; warning: string | null };
}

/** Ch.100: one daily vitamin or mineral need (DRI), from the API. */
export interface MicronutrientTarget {
  nutrient: string;
  unit: 'mg' | 'µg';
  basis: 'RDA' | 'AI';
  amount: number;
  upperLimit: number | null;
  /** What the upper limit counts: total, preformed_only, synthetic_only, supplements_only or who_limit. */
  upperLimitScope: string | null;
}

export interface MicronutrientTargets {
  standard: 'iom_dri';
  ageGroup: string;
  targets: MicronutrientTarget[];
  notes: string[];
}

/**
 * Ch.148: the health form before it is complete. Gender and body metrics start
 * empty ('' / null), so a profile is never saved with example numbers; the
 * form's required fields stop it until each one is filled.
 */
export type HealthDraft = Omit<HealthInput, 'age' | 'heightCm' | 'weightKg'> & {
  age: number | null; heightCm: number | null; weightKg: number | null;
};

/** A draft whose required fields are filled, as the API takes it. */
export const isCompleteHealth = (h: HealthDraft): h is HealthInput =>
  h.gender !== '' && h.age !== null && h.heightCm !== null && h.weightKg !== null;

export type HealthProfile = HealthInput & HealthMetrics & { updatedAt: string };

/** A stand-in photo for a recipe without its own. It shows something else: always label it. */
export interface RecipeIllustration {
  url: string;
  /** same_name = Food.com photo of another recipe with this name; similar_name = Food.com photo of the recipe with the most similar name (ch.92); dish_type = openly licensed photo of this kind of dish (Commons, or Flickr via Openverse). */
  kind: 'same_name' | 'similar_name' | 'dish_type';
  title: string | null;
  author: string | null;
  license: string | null;
  licenseUrl: string | null;
  /** Where it comes from: /recipes/<id> for same_name and similar_name, the photo's page (Commons or Flickr) for dish_type. */
  pageUrl: string | null;
}

export interface RecipeSummary {
  id: number;
  name: string;
  minutes: number | null;
  category: string | null;
  calories: number | null;
  nutritionPdv: Record<string, number | null>;
  /** Food.com servings; null/absent when unknown. */
  servings?: number | null;
  /** Food.com photo (https://img.sndimg.com/...); null/absent when none. */
  imageUrl?: string | null;
  illustration?: RecipeIllustration | null;
  dietary: Record<string, boolean>;
  ingredients: string[];
  tags: string[];
  ratingsCount: number;
  /** foodcom_kaggle = only in the newer Kaggle scrape: category predicted, no dietary flags, ingredient list may be incomplete. */
  catalogue?: 'foodcom_raw' | 'foodcom_kaggle';
  /** Ingredient lines whose names the Kaggle export lost; 0 for RAW recipes (ch.53) and when the full lines are known (ch.73). */
  missingIngredientLines?: number;
  score?: number;
}

export interface RecipeNutrition {
  /** foodcom_grams = published per-serving grams; pdv_estimate = converted from %DV. */
  source: 'foodcom_grams' | 'pdv_estimate';
  proteinG: number;
  fatG: number;
  carbohydrateG: number;
  saturatedFatG: number;
  sodiumMg: number;
  fiberG: number | null;
  sugarG: number | null;
  cholesterolMg: number | null;
}

/** Ch.117: a translated text and the English text it is for (show it only next to that text). */
export interface TranslatedSegment {
  en: string;
  /** null: this text could not be translated safely; show the English. */
  vi: string | null;
}

export interface TranslatedLine extends TranslatedSegment {
  /** Vietnamese with {k} for number k of `numbers`. */
  template: string | null;
  numbers: string[];
}

export interface RecipeTranslation {
  id: number;
  language: 'vi';
  status: 'ready' | 'pending' | 'unavailable';
  reason: 'not_configured' | 'daily_limit' | 'quota' | 'failed' | null;
  content: {
    name: TranslatedSegment;
    description: TranslatedSegment | null;
    ingredients: TranslatedSegment[];
    ingredientLines: TranslatedLine[] | null;
    steps: TranslatedSegment[];
  } | null;
}

export interface RecipeDetail extends RecipeSummary {
  /** Ch.131: an administrator hid it after a report (not in search, recommendations or new plans). */
  hiddenByAdmin?: boolean;
  description: string;
  steps: string[];
  yieldText: string | null;
  /** Ingredient lines with amounts, for the whole recipe; null when not available. */
  ingredientLines: string[] | null;
  /** A line offers a choice ("a or b"); the dataset may have dropped another option. */
  ingredientLinesMayOmitChoices: boolean;
  /** Ingredient names that no line has; only filled with ingredientLinesMayOmitChoices. */
  otherIngredientNames: string[];
  /** Null when a value is missing. */
  nutrition: RecipeNutrition | null;
  /** Ch.101: USDA estimate per serving, only for recipes whose estimate matched Food.com; else null. */
  estimatedMicronutrients: EstimatedMicronutrients | null;
}

/** The 12 estimated vitamins and minerals (sodium is in nutrition, published by Food.com). */
export const ESTIMATED_MICRONUTRIENTS = [
  'vitaminA', 'vitaminC', 'vitaminD', 'vitaminE', 'vitaminB6', 'folate', 'vitaminB12',
  'calcium', 'iron', 'magnesium', 'zinc', 'potassium',
] as const;

/** Ch.102: per day, dishes with estimated vitamins and minerals and the sum of their estimates. */
export interface PlanDayMicronutrients {
  dayIndex: number;
  /** Dishes of the day the recommendation service knows. */
  dishes: number;
  dishesWithEstimate: number;
  /** Ch.111: side foods of the day; their USDA amounts are in the sums below. Absent from an older Backend. */
  sideFoods?: number;
  /** Times the servings; dishes without an estimate add nothing (a lower bound for the day). */
  estimatedFromDishesWithEstimate: Partial<Record<(typeof ESTIMATED_MICRONUTRIENTS)[number], number>>;
  /** Ch.129: the day against the doctor's limit; null without one. */
  potassium?: DayPotassium | null;
}

/** within = every dish has a figure and the total fits; unknown = the known part fits, but a dish has no figure. */
export interface DayPotassium {
  limitMg: number;
  mg: number;
  dishesWithoutFigure: number;
  status: 'within' | 'unknown' | 'above';
}

/** Ch.112: a day's need of one vitamin or mineral, as the plan was made for (sex and age). */
export interface MicronutrientNeed {
  nutrient: (typeof ESTIMATED_MICRONUTRIENTS)[number];
  need: number;
  kind: 'rda' | 'ai';
  /** Only where the upper limit covers the whole intake from food; otherwise null. */
  upperLimit: number | null;
  /** Ch.114: what scopedUpperLimit covers; absent from an older Backend. */
  upperLimitScope?: 'total' | 'preformed_only' | 'synthetic_only' | 'supplements_only' | null;
  /** Ch.114: the DRI upper limit whatever its scope (shown only; compare upperLimit). */
  scopedUpperLimit?: number | null;
}

export interface EstimatedMicronutrients {
  source: 'usda_fdc_estimate';
  /** Null = the matched foods do not give this nutrient. */
  perServing: Record<(typeof ESTIMATED_MICRONUTRIENTS)[number], number | null>;
}

export interface RecipeSearchPage {
  items: RecipeSummary[];
  total: number;
  offset: number;
  limit: number;
}

/** Ch.126: a recipe with what the reader has and still needs for it. */
export interface PantryRecipe extends RecipeSummary {
  matchedTerms: number;
  atHand: string[];
  /** Without water, salt and pepper. */
  toBuy: string[];
  /** Further ingredients whose names the dataset lost. */
  unlistedIngredients: number;
}

export interface PantryPage {
  items: PantryRecipe[];
  total: number;
  withAll: number;
  /** Given names that no recipe lists. */
  unknown: string[];
  offset: number;
  limit: number;
}

export interface RecipeRating {
  recipeId: number;
  rating: number;
  updatedAt: string;
  recipeName: string | null;
  category: string | null;
  calories: number | null;
}

export interface ItemNutrition {
  proteinG: number;
  fatG: number;
  saturatedFatG: number;
  carbohydrateG: number;
  sodiumMg: number;
}

export interface MealPlanItem {
  /** Ch.131: an administrator hid this recipe after a report; the saved plan keeps it. */
  hiddenByAdmin?: boolean;
  id: string;
  position: number;
  slot: string;
  targetCalories: number;
  recipeId: number;
  recipeName: string;
  category: string | null;
  /** As eaten: caloriesPerServing × servings. */
  calories: number | null;
  caloriesPerServing: number | null;
  /** 0.5, 1, 1.5 or 2 Food.com servings. */
  servings: number;
  /** Ch.108: protein, fat, saturated fat, carbohydrate (g) and sodium (mg) as eaten; null without complete data. */
  nutrition?: ItemNutrition | null;
  /** Ch.108: servings chosen by the planner (plan made or dish swapped); kept when servings change. */
  suggestedServings?: number;
  /** As eaten, g (ch.98); null for plans made before ch.98 or recipes without published grams. */
  fiberG?: number | null;
  /** Total sugar as eaten, g (ch.98). */
  sugarG?: number | null;
  score: number | null;
}

/** Quarter steps since ch.94; must match ADJUSTABLE_SERVING_OPTIONS in the Backend (meal-planner.ts). */
export const SERVING_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export interface DayNutrition {
  proteinG: number;
  fatG: number;
  carbohydrateG: number;
  saturatedFatG: number;
  sodiumMg: number;
  proteinPct: number;
  fatPct: number;
  carbohydratePct: number;
  /** Nutrients only; calories are MealPlanDay.withinTolerance. Null without targets. */
  withinTargets: boolean | null;
  /** What makes withinTargets false, checked by the Backend on unrounded amounts. */
  offTargets: OffTarget[] | null;
}

export interface OffTarget {
  nutrient: 'protein' | 'fat' | 'carbohydrate' | 'saturatedFat' | 'sodium' | 'fiber';
  direction: 'below' | 'above';
}

/** Ch.98. Sugar is advice only; fibre is also a plan target (ch.99) when nutritionTargets.fiberMinG is set. */
export interface DayFiberSugar {
  /** As eaten, g; null when a dish of the day has no value. */
  fiberG: number | null;
  sugarG: number | null;
  /** Share of the day's calories from sugar, percent. */
  sugarPct: number | null;
  fiberMinG: number;
  sugarMaxG: number;
  advice: Array<'more_fiber' | 'less_sugar'>;
}

/** Ch.111: another food to eat instead of a side food (shown only, not in the totals). */
export interface SideFoodAlternative {
  key: string;
  fdcId: number;
  name: string;
  /** One USDA portion, e.g. "1 cup". */
  portion: string;
  portions: number;
  grams: number;
  calories: number;
  /** Ch.112: present when this alternative also needs more portions of the day's other side food. */
  adjust?: SideFoodAdjustment;
}

/** Ch.112: the day's other side food with the portions to eat when the alternative is taken. */
export interface SideFoodAdjustment {
  key: string;
  name: string;
  portion: string;
  /** New number of portions (more than in the plan). */
  portions: number;
  grams: number;
  calories: number;
}

/** Ch.111: a side food of the day (USDA FoodData Central), amounts for the portions eaten. */
export interface SideFood {
  key: string;
  fdcId: number;
  name: string;
  portion: string;
  portions: number;
  grams: number;
  calories: number;
  proteinG: number;
  fatG: number;
  carbohydrateG: number;
  saturatedFatG: number;
  sodiumMg: number;
  fiberG: number | null;
  sugarG: number | null;
  alternatives: SideFoodAlternative[];
}

export interface MealPlanDay {
  dayIndex: number;
  date: string;
  targetCalories: number;
  totalCalories: number;
  deviationPct: number;
  withinTolerance: boolean;
  estimatedProteinG: number | null;
  nutrition: DayNutrition | null;
  /** Ch.98; absent from an older Backend. */
  fiberSugar?: DayFiberSugar;
  items: MealPlanItem[];
  /** Ch.111: counted in the totals above; empty or absent for older plans. */
  sideFoods?: SideFood[];
}

export interface MealPlan {
  id: string;
  startDate: string;
  days: number;
  mealsPerDay: number;
  targetDailyCalories: number;
  goal: string;
  strategy: string;
  nutritionTargets: {
    proteinG: Range;
    proteinUpperLimitG?: number;
    fatG: Range;
    carbohydrateG: Range;
    saturatedFatMaxG: number;
    sodiumMaxMg: number;
    /** Ch.99: fibre minimum; absent in plans not checked on fibre (and from an older Backend). */
    fiberMinG?: number;
  } | null;
  /** False: the plan's food restrictions were not saved, so its dishes cannot be swapped. */
  swapAvailable: boolean;
  /** Ch.122: conditions the plan was made for; absent from an older Backend. */
  healthConditions?: string[];
  /** Ch.129: the daily potassium limit (mg) of a doctor the plan was made for. */
  potassiumLimitMg?: number | null;
  /** Ch.111: share of the daily calories kept for side foods; null/absent without them. */
  sideFoodShare?: number | null;
  createdAt: string;
  /** Ch.124: given by the account; null/absent = none. */
  name?: string | null;
  note?: string | null;
  dayPlans: MealPlanDay[];
  notes: string[];
  /** Same notes as stable keys (ch.40); shown in Vietnamese via PLAN_NOTE_TEXT. */
  noteCodes?: string[];
}

/** Photo of one dish of a plan; neither field is set when it has no photo. */
/** Ch.121: one dish the person may pick for a meal (GET .../choices). */
export interface MealPlanItemChoice {
  recipeId: number;
  name: string;
  category: string | null;
  minutes: number | null;
  cuisines: string[];
  caloriesPerServing: number | null;
  /** The portion the dish would get (as Swap dish would give it). */
  servings: number;
  calories: number | null;
  imageUrl: string | null;
  illustration: RecipeIllustration | null;
}

export interface MealPlanItemChoices {
  itemId: string;
  recipeId: number;
  /** The day meets every target now; if not, no listed dish takes it further off. */
  dayOnTarget: boolean;
  choices: MealPlanItemChoice[];
}

export interface DishPhoto {
  recipeId: number;
  imageUrl: string | null;
  illustration: RecipeIllustration | null;
}

/** How a plan's dishes match its favourite cuisines; unknown dishes are not counted. */
export interface CuisineMatches {
  cuisines: { cuisine: string; dishes: number }[];
  slots: { slot: string; dishes: number; matching: number }[];
}

export interface MealPlanSummary {
  id: string;
  startDate: string;
  days: number;
  mealsPerDay: number;
  targetDailyCalories: number;
  createdAt: string;
  /** Ch.124; null/absent = none. */
  name?: string | null;
}

/** Ch.125: POST /meal-plans/:id/rebuild. */
export interface RebuiltMealPlan {
  plan: MealPlan;
  changedDays: number[];
  /** No other dishes around the kept ones meet the targets of these days. */
  unchangedDays: number[];
}

export interface ReplacedDish {
  dayIndex: number;
  slot: string;
  from: string;
  to: string;
  reason: 'restrictions' | 'blocked' | 'condition' | 'unavailable' | 'targets' | 'hidden';
}

/** Ch.125: POST /meal-plans/:id/reuse. */
export interface ReusedMealPlan {
  plan: MealPlan;
  keptDishes: number;
  servingsChanged: number;
  replaced: ReplacedDish[];
}

/** Ch.125: one meal of a plan a recipe could take. */
export interface RecipePlace {
  itemId: string;
  dayIndex: number;
  slot: string;
  /** The dish the meal has now. */
  recipeId: number;
  recipeName: string;
  fits: boolean;
  servings: number;
  dayCalories: number;
  caloriesOff: boolean;
  offTargets: OffTarget[];
}

export interface RecipePlaces {
  recipeId: number;
  refusal: 'in_plan' | 'blocked' | 'hidden' | 'no_calories' | 'not_a_meal' | 'restrictions' | null;
  places: RecipePlace[];
}

export interface CreateMealPlanInput {
  health?: HealthInput;
  preferences?: Preferences;
  days?: number;
  mealsPerDay?: number;
  startDate?: string;
  timeZone?: string;
}

export interface Account {
  id: string;
  email: string;
  role: string;
  emailVerified: boolean;
  [key: string]: unknown;
}

export interface AccountSession {
  id: string;
  /** "Chrome · Windows" from the login User-Agent; null when none was sent. */
  deviceLabel: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
}

export interface GuestSummary {
  createdAt: string;
  expiresAt: string;
  remainingSeconds: number;
  mealPlans: number;
}

export interface AdminStats {
  users: number;
  admins: number;
  active: number;
  disabled: number;
  unverified: number;
  lockedNow: number;
  activeSessions: number;
  mealPlans: number;
  ratings: number;
  auditEventsLast24h: number;
  emailDeadLetter: number;
}

export interface EmailOutboxItem {
  id: string;
  /** null: the answer to a guest's support question (ch.132); its address is not kept. */
  userId: string | null;
  email: string | null;
  messageType: 'verify_email' | 'password_reset' | 'support_reply' | 'plan_reminder';
  status: string;
  attemptCount: number;
  maxAttempts: number;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string;
  finishedAt: string | null;
  payloadExpiresAt: string;
  payloadPurged: boolean;
  resendable: boolean;
}

export interface EmailOutboxSummary {
  byStatus: Record<string, number>;
  deadLetterLast24h: number;
  deadLetterErrors: { code: string | null; count: number }[];
  oldestWaitingAt: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  role: string;
  isActive: boolean;
  emailVerified: boolean;
  /** Ch.130: the person lets administrators view their health data. */
  sharesHealth: boolean;
  /** Ch.144: a Premium period in force now. */
  tier: 'free' | 'premium';
  /** Ch.171: Premium not over yet (in force or bought ahead) and the unused part of its paid periods. */
  premium: { until: string; refundableVnd: number } | null;
  lockedUntil: string | null;
  activeSessions: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuditEvent {
  id: string;
  occurredAt: string;
  eventType: string;
  outcome: string;
  actorUserId: string | null;
  targetUserId: string | null;
  actorEmail: string | null;
  targetEmail: string | null;
  metadata: unknown;
}

export interface AdminMlStatus {
  status: 'ready' | 'loading' | 'failed' | 'unreachable';
  recipes: number | null;
  checkedAt: string;
}

export const browserTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

// ---- auth ----
export const authApi = {
  async login(email: string, password: string): Promise<TokenResponse> {
    const tokens = await api<TokenResponse>('/auth/login', {
      method: 'POST', body: { email, password }, noRefresh: true,
    });
    setSession(tokens); // also pauses the trial: its data stays out of the account
    return tokens;
  },
  /**
   * Only the server can delete the HttpOnly cookie. When the call fails, this
   * browser is still signed in, so the session is kept and the error is thrown.
   */
  async logout(): Promise<void> {
    await withoutRefresh(() => api<void>('/auth/logout', { method: 'POST', noRefresh: true }));
    setSession(null);
  },
  // language: the e-mail is written in the language of the page (ch.95).
  register: (email: string, password: string) =>
    api<{ message: string }>('/auth/register', {
      method: 'POST', body: { email, password, language: getLang() }, noRefresh: true,
    }),
  resendVerification: (email: string) =>
    api<{ message: string }>('/auth/resend-verification', {
      method: 'POST', body: { email, language: getLang() }, noRefresh: true,
    }),
  verifyEmail: (token: string, password: string) =>
    api<void>('/auth/verify-email', { method: 'POST', body: { token, password }, noRefresh: true }),
  forgotPassword: (email: string) =>
    api<{ message: string }>('/auth/forgot-password', {
      method: 'POST', body: { email, language: getLang() }, noRefresh: true,
    }),
  resetPassword: (token: string, newPassword: string) =>
    api<void>('/auth/reset-password', { method: 'POST', body: { token, newPassword }, noRefresh: true }),
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await api<void>('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } });
    // Before the session ends: the route guard may open /login right away (flash.ts).
    flash.set('Your password has been changed and all devices were signed out. Sign in with the new password.');
    setSession(null); // every session, including this one, is revoked
  },
  me: () => api<Account>('/auth/me'),
  // ---- devices + account deletion (ch.43) ----
  sessions: () => api<{ items: AccountSession[] }>('/auth/sessions'),
  revokeSession: (id: string) => api<void>(`/auth/sessions/${id}`, { method: 'DELETE' }),
  revokeOtherSessions: () => api<{ revoked: number }>('/auth/sessions/revoke-others', { method: 'POST' }),
  /**
   * The account and every session are gone (the cookie was cleared); the
   * caller calls setSession(null) after storing its notice (see flash.ts).
   */
  deleteAccount: (currentPassword: string) =>
    api<void>('/auth/delete-account', { method: 'POST', body: { currentPassword } }),
  /**
   * Step-up (ch.46): re-check the password; the new access token (same
   * session, no new refresh token) is accepted by admin changes for 5 minutes.
   */
  async stepUp(currentPassword: string): Promise<StepUpResponse> {
    const result = await api<StepUpResponse>('/auth/step-up', { method: 'POST', body: { currentPassword } });
    setSession(result);
    return result;
  },
};

export interface StepUpResponse extends TokenResponse {
  stepUpExpiresAt: string;
}

// ---- guest ----
export const guestApi = {
  async start(): Promise<{ guestToken: string; expiresAt: string }> {
    const created = await api<{ guestToken: string; expiresAt: string }>('/guest/sessions', { method: 'POST' });
    guestToken.set(created.guestToken);
    return created;
  },
  summary: () => api<GuestSummary>('/guest/session', { guest: true }),
  /**
   * The token is the only way back to the trial, so it is kept when the call
   * fails (for example no network). An invalid token is of no more use.
   */
  async end(): Promise<void> {
    try {
      await api<void>('/guest/session', { method: 'DELETE', guest: true });
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'invalid_guest_token')) throw error;
    }
    guestToken.clear();
  },
};

// ---- profile / nutrition ----
export const profileApi = {
  get: () => api<UserProfile>('/me/profile'),
  put: (input: Preferences & { displayName?: string | null }) =>
    api<UserProfile>('/me/profile', { method: 'PUT', body: input }),
  getHealth: () => api<HealthProfile>('/me/health-profile'),
  putHealth: (input: HealthInput) => api<HealthProfile>('/me/health-profile', { method: 'PUT', body: input }),
  calculate: (input: HealthInput) => api<HealthMetrics>('/nutrition/calculate', { method: 'POST', body: input }),
};

// ---- recipes / recommendations ----
export const recipeApi = {
  search: (q: string, offset = 0, limit = 20) =>
    api<RecipeSearchPage>('/recipes', { query: { q, limit, offset } }),
  /** Ch.126: recipes by what is at hand; ingredient names in English. */
  byIngredients: (ingredients: string[], offset = 0, limit = 20) =>
    api<PantryPage>('/recipes/by-ingredients', { query: { ingredients: ingredients.join(','), limit, offset } }),
  get: (id: number) => api<RecipeDetail>(`/recipes/${id}`),
  /** Ch.117: Vietnamese text of a recipe (translated on first request). */
  translation: (id: number) => api<RecipeTranslation>(`/recipes/${id}/translation`, { query: { lang: 'vi' } }),
  /** Ch.117: Vietnamese text of several recipes; missing ones are translated in the background. */
  translations: (ids: number[]) =>
    api<{ items: RecipeTranslation[] }>('/recipe-translations', { query: { ids: ids.join(','), lang: 'vi' } }),
  similar: (id: number, limit = 6) => api<{ items: RecipeSummary[] }>(`/recipes/${id}/similar`, { query: { limit } }),
  rate: (id: number, rating: number) => api<RecipeRating>(`/recipes/${id}/rating`, { method: 'PUT', body: { rating } }),
  unrate: (id: number) => api<void>(`/recipes/${id}/rating`, { method: 'DELETE' }),
  myRatings: (page: number) =>
    api<{ items: RecipeRating[]; page: number; limit: number; total: number }>('/me/ratings', { query: { page } }),
  /** One recipe's rating by key; `/me/ratings` is split into pages. */
  myRating: (id: number) => api<MyRecipeRating>(`/recipes/${id}/rating`),
};

export interface MyRecipeRating {
  recipeId: number;
  rating: number | null;
  updatedAt: string | null;
}

// ---- my recipes (ch.124, accounts) ----
export type RecipeMark = 'favourite' | 'blocked';

export interface MyRecipe {
  recipeId: number;
  mark: RecipeMark | null;
  note: string | null;
}

export interface MyRecipeItem {
  recipeId: number;
  recipeName: string | null;
  category: string | null;
  calories: number | null;
  minutes: number | null;
  imageUrl: string | null;
  illustration: RecipeIllustration | null;
  since: string;
  /** False: in the list only because of a 1-2 star rating. */
  marked: boolean;
  rating: number | null;
  note: string | null;
}

export const myRecipesApi = {
  list: (kind: RecipeMark, page: number) =>
    api<{ items: MyRecipeItem[]; page: number; limit: number; total: number }>('/me/recipes', { query: { kind, page } }),
  one: (id: number) => api<MyRecipe>(`/me/recipes/${id}`),
  mark: (id: number, kind: RecipeMark) => api<MyRecipe>(`/me/recipes/${id}/mark`, { method: 'PUT', body: { kind } }),
  unmark: (id: number) => api<void>(`/me/recipes/${id}/mark`, { method: 'DELETE' }),
  setNote: (id: number, note: string) =>
    api<{ recipeId: number; note: string }>(`/me/recipes/${id}/note`, { method: 'PUT', body: { note } }),
  removeNote: (id: number) => api<void>(`/me/recipes/${id}/note`, { method: 'DELETE' }),
};

// ---- home page of an account (ch.126) ----
export interface Overview {
  date: string;
  /** The newest plan that covers today. */
  today: {
    planId: string; planName: string | null; days: number; day: MealPlanDay;
    /** The targets the plan was made for. */
    nutritionTargets: MealPlan['nutritionTargets'];
  } | null;
  latestPlan: { id: string; name: string | null; startDate: string; days: number } | null;
  checklist: { healthProfile: boolean; preferences: boolean; mealPlan: boolean; taste: boolean };
}

/** About the planned food only, never about the person's body. */
export interface OverviewNutrients {
  plans: number;
  days: number;
  nutrients: Array<{ nutrient: string; shortDays: number; days: number }>;
}

export const overviewApi = {
  get: () => api<Overview>('/me/overview', { query: { timeZone: browserTimeZone() } }),
  nutrients: () => api<OverviewNutrients>('/me/overview/nutrients'),
};

export interface RecommendationList {
  strategy: string;
  items: RecipeSummary[];
  /** Per-meal calorie target the ranking used; null when none applied (e.g. no health profile). */
  targetCaloriesPerMeal: number | null;
}

export const recommendationApi = {
  forUser: (query: { limit?: number; category?: string; calorieAware?: boolean }) =>
    api<RecommendationList>('/recommendations', { query }),
  forGuest: (input: Preferences & { limit?: number; category?: string; targetCaloriesPerMeal?: number }) =>
    api<RecommendationList>('/recommendations/guest', { method: 'POST', body: input, guest: true }),
};

/** Ch.127: foods in a dish that the sources of a chosen condition say to limit. */
export interface LimitedFoods { recipeId: number; condition: string; foods: string[] }

// ---- meal plans (guest or user) ----
/** Must match PLAN_FEEDBACK_REASONS in the Backend (ch.134). */
export const PLAN_FEEDBACK_REASONS = ['hard_to_cook', 'hard_to_buy', 'repeated', 'taste', 'portions', 'other'] as const;
export type PlanFeedbackReason = (typeof PLAN_FEEDBACK_REASONS)[number];
export interface PlanFeedback {
  satisfied: boolean;
  reasons: PlanFeedbackReason[];
  updatedAt: string;
}

export interface PlanShare {
  shared: boolean;
  token: string | null;
  createdAt: string | null;
  expiresAt: string | null;
}

/** Ch.150 (U20): a plan someone shared; no sign-in. */
export const sharedPlanApi = {
  get: (token: string) => api<MealPlan>(`/shared-plans/${encodeURIComponent(token)}`),
  photos: (token: string) =>
    api<Awaited<ReturnType<typeof mealPlanApi.photos>>>(`/shared-plans/${encodeURIComponent(token)}/photos`),
};

export const mealPlanApi = {
  list: (page: number) =>
    api<{ items: MealPlanSummary[]; page: number; limit: number; total: number }>(
      '/meal-plans', { query: { page }, guest: true },
    ),
  get: (id: string) => api<MealPlan>(`/meal-plans/${id}`, { guest: true }),
  photos: (id: string) => api<{
    items: DishPhoto[];
    cuisineMatches?: CuisineMatches | null;
    /** Ch.122: null when the plan was made without a blood type; absent from an older Backend. */
    bloodTypeFoods?: BloodTypeFoods | null;
    /** Ch.127: null without gout or fatty liver; absent from an older Backend. */
    limitedFoods?: LimitedFoods[] | null;
    /** Ch.102; optional: absent from an older Backend. */
    micronutrients?: PlanDayMicronutrients[];
    /** Ch.112: null for older plans and plans without side foods; absent from an older Backend. */
    micronutrientNeeds?: MicronutrientNeed[] | null;
  }>(`/meal-plans/${id}/photos`, { guest: true }),
  create: (input: CreateMealPlanInput) =>
    api<MealPlan>('/meal-plans', { method: 'POST', body: { timeZone: browserTimeZone(), ...input }, guest: true }),
  remove: (id: string) => api<void>(`/meal-plans/${id}`, { method: 'DELETE', guest: true }),
  // ---- accounts only (ch.124, ch.125): never sent with a Guest token ----
  describe: (id: string, input: { name?: string | null; note?: string | null }) =>
    api<MealPlan>(`/meal-plans/${id}`, { method: 'PATCH', body: input }),
  // Ch.134 (accounts): whether the plan suited its owner; only counted for the administrators.
  feedback: (id: string) => api<{ feedback: PlanFeedback | null }>(`/meal-plans/${id}/feedback`),
  setFeedback: (id: string, input: { satisfied: boolean; reasons: PlanFeedbackReason[] }) =>
    api<PlanFeedback>(`/meal-plans/${id}/feedback`, { method: 'PUT', body: input }),
  removeFeedback: (id: string) => api<void>(`/meal-plans/${id}/feedback`, { method: 'DELETE' }),
  /** Ch.150 (U20): read-only link; `token` only in the answer to `createShare`. */
  share: (id: string) => api<PlanShare>(`/meal-plans/${id}/share`),
  createShare: (id: string) => api<PlanShare>(`/meal-plans/${id}/share`, { method: 'POST' }),
  stopShare: (id: string) => api<void>(`/meal-plans/${id}/share`, { method: 'DELETE' }),
  rebuild: (id: string, keepItemIds: string[], dayIndex?: number) =>
    api<RebuiltMealPlan>(`/meal-plans/${id}/rebuild`, {
      method: 'POST', body: dayIndex === undefined ? { keepItemIds } : { keepItemIds, dayIndex },
    }),
  reuse: (id: string, startDate: string) =>
    api<ReusedMealPlan>(`/meal-plans/${id}/reuse`, { method: 'POST', body: { startDate, timeZone: browserTimeZone() } }),
  places: (id: string, recipeId: number) => api<RecipePlaces>(`/meal-plans/${id}/places`, { query: { recipeId } }),
  /** `recipeId` is the dish the meal has on screen. */
  place: (id: string, itemId: string, recipeId: number, newRecipeId: number) =>
    api<MealPlan>(`/meal-plans/${id}/items/${itemId}/place`, { method: 'POST', body: { recipeId, newRecipeId } }),
  /** `recipeId` is the dish on screen (409 meal_plan_changed if it was already replaced). */
  /** Ch.121: chosenRecipeId = a dish picked from itemChoices; without it the best dish is chosen. */
  replaceItem: (id: string, itemId: string, recipeId: number, chosenRecipeId?: number) =>
    api<MealPlan>(`/meal-plans/${id}/items/${itemId}/replace`, {
      method: 'POST', body: chosenRecipeId === undefined ? { recipeId } : { recipeId, chosenRecipeId }, guest: true,
    }),
  /** Ch.121: dishes that keep the day on target, for "Choose own dish". */
  itemChoices: (id: string, itemId: string, recipeId: number) =>
    api<MealPlanItemChoices>(`/meal-plans/${id}/items/${itemId}/choices?recipeId=${recipeId}`, { guest: true }),
  /** Ch.114: swap one side food of a day; `key` is the food on screen (409 meal_plan_changed if it is gone). */
  replaceSideFood: (id: string, dayIndex: number, key: string) =>
    api<MealPlan>(`/meal-plans/${id}/side-foods/replace`, { method: 'POST', body: { dayIndex, key }, guest: true }),
  /** `recipeId` is the dish the servings were chosen for (409 meal_plan_changed if it was replaced). */
  /** `adjustOthers`: the other dishes of the day get new portions to keep the day on target (ch.94). */
  setServings: (id: string, itemId: string, servings: number, recipeId: number, adjustOthers = false) =>
    api<MealPlan>(`/meal-plans/${id}/items/${itemId}`, {
      method: 'PATCH', body: { servings, recipeId, adjustOthers }, guest: true,
    }),
};

// ---- privacy (ch.130) ----
export interface HealthSharing { sharing: boolean; since: string | null; textVersion: string }
export interface HealthViewList {
  items: Array<{ id: string; viewedAt: string; viewerEmail: string | null; reason: string }>;
  page: number; limit: number; total: number;
}
export const privacyApi = {
  sharing: () => api<HealthSharing>('/me/health-sharing'),
  grant: (textVersion: string) => api<HealthSharing>('/me/health-sharing', { method: 'PUT', body: { textVersion } }),
  withdraw: () => api<void>('/me/health-sharing', { method: 'DELETE' }),
  views: (page: number) => api<HealthViewList>('/me/health-sharing/views', { query: { page, limit: 10 } }),
  exportData: () => api<Record<string, unknown>>('/me/data-export'),
};

/** Null = hidden because the group is small. */
export interface GroupCount { key: string; count: number | null }
/** Ch.134 (A9): counts of plans, shown only when they come from at least minGroup accounts. */
export interface PlanFeedbackOverview {
  minGroup: number;
  accountPlans: number;
  accounts: number | null;
  plans: number | null;
  satisfied: number | null;
  notSatisfied: number | null;
  reasons: Array<{ key: PlanFeedbackReason; count: number | null }>;
}

/** Ch.135 (A6): counts per day, oldest first; days in timeZone (APP_TIME_ZONE). */
export interface ActivityDay {
  day: string;
  registrations: number;
  returningAccounts: number;
  accountPlans: number;
  guestSessions: number;
  guestPlans: number;
}
export interface ActivityOverview {
  timeZone: string;
  from: string;
  to: string;
  guestCountsSince: string | null;
  loginHistoryDays: number;
  series: ActivityDay[];
}

export interface HealthOverview {
  minGroup: number;
  profiles: number | null;
  bmi: GroupCount[];
  withCondition: number | null;
  withoutCondition: number | null;
  conditions: GroupCount[];
}
export interface PlanNutrientsOverview {
  minGroup: number;
  accounts: number | null;
  nutrients: Array<{ nutrient: string; accounts: number; oftenShort: number }>;
}
export interface AdminHealthView {
  viewedAt: string;
  health: {
    gender: string; age: number; heightCm: number; weightKg: number; bmi: number; bmiCategory: string;
    activityLevel: string; goal: string; targetDailyCalories: number; conditions: string[];
    potassiumLimitMg: number | null; updatedAt: string;
  } | null;
  excludedIngredients: string[];
  plans: Array<{ startDate: string; days: number; targetDailyCalories: number; daysOnTarget: number }>;
  shortNutrients: Array<{ nutrient: string; shortDays: number; days: number }> | null;
}

// ---- admin ----
/** Ch.131: what a recipe report is about. */
export const REPORT_CATEGORIES = ['ingredients', 'nutrition', 'photo', 'translation', 'other'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
export type ReportStatus = 'open' | 'resolved' | 'dismissed';

export interface RecipeReport {
  id: string;
  recipeId: number;
  recipeName: string;
  category: ReportCategory;
  message: string;
  status: ReportStatus;
  /** The recipe was hidden when the report was resolved. */
  recipeHidden: boolean;
  /** The administrator's answer. */
  reply: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AdminRecipeReport extends RecipeReport {
  reporter: 'account' | 'guest';
  openForRecipe: number;
  hiddenNow: boolean;
}

export interface HiddenRecipe { recipeId: number; recipeName: string; reason: string; hiddenAt: string }

/** Ch.131 (U2, G2): accounts and guests. */
export const recipeReportApi = {
  create: (recipeId: number, input: { category: ReportCategory; message?: string }) =>
    api<RecipeReport>(`/recipes/${recipeId}/reports`, { method: 'POST', body: input, guest: true }),
  openFor: (recipeId: number) =>
    api<{ report: RecipeReport | null }>(`/recipes/${recipeId}/reports/mine`, { guest: true }),
  mine: (page = 1) =>
    api<{ items: RecipeReport[]; page: number; limit: number; total: number }>('/me/recipe-reports', {
      query: { page }, guest: true,
    }),
};

/** Ch.132: what a support question is about. */
export const SUPPORT_CATEGORIES = ['account', 'meal_plans', 'recipes', 'other'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
/** open = waits for an administrator; answered = waits for the person. */
export type SupportStatus = 'open' | 'answered' | 'closed';

export interface SupportTicketSummary {
  id: string;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  closedBy: 'person' | 'admin' | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface SupportTicket extends SupportTicketSummary {
  messages: Array<{ author: 'person' | 'admin'; body: string; createdAt: string }>;
  /** A guest's question: the answer goes to the e-mail address given. */
  answerByEmail: boolean;
}
/** priority (ch.145): asked from an account with Premium in force now; such questions come first in the open queue. */
export interface AdminSupportSummary extends SupportTicketSummary { asker: 'account' | 'guest'; language: 'en' | 'vi'; priority: boolean }
export interface AdminSupportTicket extends SupportTicket { asker: 'account' | 'guest'; language: 'en' | 'vi'; priority: boolean }

/** Ch.132 (U3, G4): accounts and guests; a guest gives an e-mail address. */
export const supportApi = {
  create: (input: { subject: string; category: SupportCategory; message: string; email?: string }) =>
    // language: a guest's answer e-mail is written in the language of the page.
    api<SupportTicket>('/support', { method: 'POST', body: { ...input, language: getLang() }, guest: true }),
  list: (page = 1) =>
    api<{ items: SupportTicketSummary[]; page: number; limit: number; total: number; open: number; maxOpen: number }>('/support', {
      query: { page }, guest: true,
    }),
  get: (id: string) => api<SupportTicket>(`/support/${id}`, { guest: true }),
  addMessage: (id: string, message: string) =>
    api<SupportTicket>(`/support/${id}/messages`, { method: 'POST', body: { message }, guest: true }),
  close: (id: string) => api<SupportTicket>(`/support/${id}/close`, { method: 'POST', guest: true }),
};

/** Ch.133 (U4): in-web notices; accounts only. */
export type NotificationKind = 'report_closed' | 'support_answered' | 'support_closed' | 'premium_ending';
export interface AppNotification {
  id: string;
  kind: NotificationKind;
  refId: string;
  createdAt: string;
  read: boolean;
  recipeId: number | null;
  /** The recipe name (report_closed) or the question subject (support). */
  title: string | null;
  outcome: 'resolved' | 'dismissed' | null;
  recipeHidden: boolean;
  /** Ch.144, premium_ending: when Premium ends. */
  endsAt: string | null;
}
export interface Announcement {
  id: string;
  titleEn: string;
  bodyEn: string;
  titleVi: string;
  bodyVi: string;
  createdAt: string;
  expiresAt: string;
  read: boolean;
}
export interface AdminAnnouncement extends Announcement { withdrawnAt: string | null; state: 'active' | 'expired' | 'withdrawn' }
export interface NotificationList {
  announcements: Announcement[];
  items: AppNotification[];
  page: number;
  limit: number;
  total: number;
  unread: number;
}
/** Ch.151 (U9): e-mails an account chose besides sign-in e-mails. */
export interface EmailPreferences { planReminder: boolean; language: 'en' | 'vi' }
export const emailPreferencesApi = {
  get: () => api<EmailPreferences>('/notifications/email-preferences'),
  set: (input: EmailPreferences) => api<EmailPreferences>('/notifications/email-preferences', { method: 'PUT', body: input }),
};

/** Kept in step with Backend MAX_ANNOUNCEMENT_DAYS (src/notifications/notifications.ts). */
export const MAX_ANNOUNCEMENT_DAYS = 30;

export const notificationApi = {
  list: (page = 1) => api<NotificationList>('/notifications', { query: { page } }),
  unread: () => api<{ unread: number }>('/notifications/unread'),
  markRead: (input: { notificationIds?: string[]; announcementIds?: string[] }) =>
    api<{ unread: number }>('/notifications/read', { method: 'POST', body: input }),
  markAllRead: () => api<{ unread: number }>('/notifications/read-all', { method: 'POST' }),
};

export const adminApi = {
  stats: () => api<AdminStats>('/admin/stats'),
  mlStatus: () => api<AdminMlStatus>('/admin/ml-status'),
  healthOverview: () => api<HealthOverview>('/admin/health-overview'),
  planNutrients: () => api<PlanNutrientsOverview>('/admin/health-overview/nutrients'),
  planFeedback: () => api<PlanFeedbackOverview>('/admin/plan-feedback'),
  activity: (days: number) => api<ActivityOverview>(`/admin/activity?days=${days}`),
  viewHealth: (id: string, reason: string) =>
    api<AdminHealthView>(`/admin/users/${id}/health-view`, { method: 'POST', body: { reason } }),
  users: (query: {
    page?: number; limit?: number; q?: string; role?: string; status?: string; sharesHealth?: 'true'; tier?: 'free' | 'premium';
  }) =>
    api<{ items: AdminUser[]; page: number; limit: number; total: number }>('/admin/users', { query }),
  user: (id: string) => api<AdminUser>(`/admin/users/${id}`),
  setStatus: (id: string, isActive: boolean, reason: string) =>
    api<AdminUser>(`/admin/users/${id}/status`, { method: 'PATCH', body: { isActive, reason } }),
  setRole: (id: string, role: string, reason: string) =>
    api<AdminUser>(`/admin/users/${id}/role`, { method: 'PATCH', body: { role, reason } }),
  unlock: (id: string, reason: string) =>
    api<AdminUser>(`/admin/users/${id}/unlock`, { method: 'POST', body: { reason } }),
  revokeSessions: (id: string, reason: string) =>
    api<unknown>(`/admin/users/${id}/revoke-sessions`, { method: 'POST', body: { reason } }),
  audit: (query: { userId?: string; type?: string; page?: number; limit?: number }) =>
    api<{ items: AuditEvent[]; page: number; limit: number; total: number }>('/admin/audit-events', { query }),
  emailSummary: () => api<EmailOutboxSummary>('/admin/email-outbox/summary'),
  emailOutbox: (query: { status?: string; type?: string; userId?: string; page?: number; limit?: number }) =>
    api<{ items: EmailOutboxItem[]; page: number; limit: number; total: number }>('/admin/email-outbox', { query }),
  recipeReports: (query: { status?: ReportStatus; page?: number }) =>
    api<{ items: AdminRecipeReport[]; page: number; limit: number; total: number; open: number }>(
      '/admin/recipe-reports', { query },
    ),
  resolveReport: (id: string, input: { status: 'resolved' | 'dismissed'; hideRecipe?: boolean; reply?: string; reason: string }) =>
    api<AdminRecipeReport>(`/admin/recipe-reports/${id}/resolve`, { method: 'POST', body: input }),
  hiddenRecipes: (page = 1) =>
    api<{ items: HiddenRecipe[]; page: number; limit: number; total: number; max: number }>('/admin/hidden-recipes', {
      query: { page },
    }),
  hideRecipe: (recipeId: number, reason: string) =>
    api<void>(`/admin/hidden-recipes/${recipeId}`, { method: 'POST', body: { reason } }),
  unhideRecipe: (recipeId: number, reason: string) =>
    api<void>(`/admin/hidden-recipes/${recipeId}/unhide`, { method: 'POST', body: { reason } }),
  support: (query: { status?: SupportStatus; page?: number }) =>
    api<{ items: AdminSupportSummary[]; page: number; limit: number; total: number; open: number }>('/admin/support', { query }),
  supportTicket: (id: string) => api<AdminSupportTicket>(`/admin/support/${id}`),
  supportReply: (id: string, message: string) =>
    api<AdminSupportTicket>(`/admin/support/${id}/reply`, { method: 'POST', body: { message } }),
  supportClose: (id: string, reason: string) =>
    api<AdminSupportTicket>(`/admin/support/${id}/close`, { method: 'POST', body: { reason } }),
  announcements: (page = 1) =>
    api<{ items: AdminAnnouncement[]; page: number; limit: number; total: number; active: number; maxActive: number }>(
      '/admin/announcements', { query: { page } }),
  publishAnnouncement: (input: { titleEn: string; bodyEn: string; titleVi: string; bodyVi: string; days: number; reason: string }) =>
    api<AdminAnnouncement>('/admin/announcements', { method: 'POST', body: input }),
  withdrawAnnouncement: (id: string, reason: string) =>
    api<AdminAnnouncement>(`/admin/announcements/${id}/withdraw`, { method: 'POST', body: { reason } }),
  // ch.136: Premium plans and discount codes (A8 part 1)
  servicePlans: () => api<AdminServicePlanList>('/admin/service-plans'),
  updateServicePlan: (code: ServicePlanCode, input: { priceVnd?: number; active?: boolean; reason: string }) =>
    api<AdminServicePlanList>(`/admin/service-plans/${code}`, { method: 'PATCH', body: input }),
  discountCodes: (page = 1) =>
    api<{ items: DiscountCode[]; page: number; limit: number; total: number }>('/admin/discount-codes', { query: { page } }),
  createDiscountCode: (input: { code: string; percent: number; maxUses?: number; days?: number; reason: string }) =>
    api<DiscountCode>('/admin/discount-codes', { method: 'POST', body: input }),
  disableDiscountCode: (id: string, reason: string) =>
    api<DiscountCode>(`/admin/discount-codes/${id}/disable`, { method: 'POST', body: { reason } }),
  // ch.137: payments, refunds and revenue (A8 part 2)
  payments: (page = 1, status?: string) =>
    api<AdminPaymentList>('/admin/payments', { query: { page, ...(status ? { status } : {}) } }),
  /** Ch.170: `amountVnd` is what goes back (default on the server: the unused part of the period). */
  refundPayment: (id: string, reason: string, amountVnd: number) =>
    api<AdminPayment>(`/admin/payments/${id}/refund`, { method: 'POST', body: { reason, amountVnd } }),
  /** Ch.159: a payment left "refunding" is settled by hand after checking it in the VNPay portal. */
  settleRefund: (id: string, outcome: 'refunded' | 'not_refunded', reason: string, refundTxnNo?: string) =>
    api<AdminPayment>(`/admin/payments/${id}/settle-refund`, {
      method: 'POST', body: { outcome, reason, ...(refundTxnNo ? { refundTxnNo } : {}) },
    }),
  revenue: (days: number) => api<Revenue>('/admin/revenue', { query: { days } }),
  // ch.143: the revenue page
  revenueOverview: (days: number) => api<RevenueOverview>('/admin/revenue/overview', { query: { days } }),
  resendEmail: (id: string, reason: string) =>
    api<{ previousOutboxId: string; outbox: EmailOutboxItem }>(`/admin/email-outbox/${id}/resend`, {
      method: 'POST', body: { reason },
    }),
};

// ---------------------------------------------------------------------------
// Chapter 136 (U11, A8 part 1): Free and Premium. Payment: chapter 137 below.
export type ServicePlanCode = 'premium_month' | 'premium_year';
export interface ServicePlan { code: ServicePlanCode; months: number; priceVnd: number }
/** Ch.145: days and avoided plans per tier come from the Backend (subscriptions.ts), never from numbers of the web. */
export interface PlansOverview {
  freeMonthlyPlans: number;
  freeMaxPlanDays: number;
  premiumMaxPlanDays: number;
  /** Ch.166: the 12-month plan makes longer plans. */
  yearMaxPlanDays: number;
  freePlansAvoided: number;
  premiumPlansAvoided: number;
  /** Ch.164: highest percent off sponsors give each plan now; null when none. */
  monthOfferPercent?: number | null;
  yearOfferPercent?: number | null;
  plans: ServicePlan[];
  paymentsOpen: boolean;
}
export interface SubscriptionPeriod {
  id: string; planCode: ServicePlanCode; priceVnd: number; startsAt: string; endsAt: string;
  cancelledAt: string | null; refundedAt: string | null;
}
export interface MySubscription extends PlansOverview {
  /** Ch.164: the same for this account; null on Free. */
  myOfferPercent?: number | null;
  /** Ch.166: most days of one new meal plan of this account now. */
  maxPlanDays: number;
  tier: 'free' | 'premium';
  current: SubscriptionPeriod | null;
  usedThisMonth: number;
  /** null on Premium: no monthly limit. */
  remaining: number | null;
  resetsOn: string;
  history: SubscriptionPeriod[];
}
export interface AdminServicePlan extends ServicePlan { active: boolean; updatedAt: string; activeSubscribers: number }
export interface AdminServicePlanList { items: AdminServicePlan[]; freeMonthlyPlans: number; paymentsOpen: boolean }
export interface DiscountCode {
  id: string; code: string; percent: number; maxUses: number | null; usedCount: number;
  expiresAt: string | null; disabledAt: string | null; createdAt: string;
  state: 'active' | 'expired' | 'used_up' | 'disabled';
}
/** Same bounds as the Backend (subscriptions.ts). */
export const MIN_PRICE_VND = 1000;
export const MAX_PRICE_VND = 10_000_000;
export const MAX_DISCOUNT_PERCENT = 90;
export const MAX_DISCOUNT_DAYS = 365;

export const subscriptionApi = {
  plans: () => api<PlansOverview>('/service-plans'),
  mine: () => api<MySubscription>('/subscription'),
};

// ---------------------------------------------------------------------------
// Chapter 137 (A8 part 2): paying for Premium through VNPay (sandbox), refunds, revenue.
export type PaymentStatus = 'pending' | 'expired' | 'paid' | 'failed' | 'refunding' | 'refunded';
export interface Payment {
  id: string; planCode: ServicePlanCode; months: number; listPriceVnd: number; discountPercent: number; amountVnd: number;
  status: PaymentStatus; txnRef: string; bankCode: string | null; createdAt: string; expiresAt: string;
  paidAt: string | null; refundedAt: string | null; premiumUntil: string | null;
  /** Ch.170: what is refunded or being refunded; null otherwise. */
  refundAmountVnd: number | null;
}
export interface CreatedPayment extends Payment { paymentUrl: string }
export interface PaymentQuote {
  planCode: ServicePlanCode; months: number; listPriceVnd: number; discountCode: string | null; discountPercent: number; amountVnd: number;
}
/** Ch.170: whole days of the period bought, days used (a started day counts), and the unused part of the amount. */
export interface RefundQuote { periodDays: number; usedDays: number; suggestedVnd: number }
export interface AdminPayment extends Payment {
  email: string | null; discountCode: string | null; gatewayTxnNo: string | null; responseCode: string | null;
  refundQuote: RefundQuote | null;
}
export interface AdminPaymentList { items: AdminPayment[]; page: number; limit: number; total: number; paymentsOpen: boolean }
export interface Revenue {
  from: string; to: string; paidVnd: number; refundedVnd: number; netVnd: number; discountVnd: number;
  paidCount: number; refundedCount: number; failedCount: number; pendingCount: number;
  byPlan: Array<{ planCode: ServicePlanCode; payments: number; paidVnd: number }>;
  days: Array<{ day: string; paidVnd: number; refundedVnd: number; payments: number }>;
  sandbox: boolean;
}

// Chapter 143: the revenue page (Premium net + estimated sponsor commission).
export interface RevenueOverviewDay {
  day: string; premiumPaidVnd: number; premiumRefundedVnd: number; premiumNetVnd: number; payments: number;
  sponsorClicks: number; commissionVnd: number; totalVnd: number;
}
export interface RevenueCampaign {
  campaignId: string; campaignName: string; sponsorName: string; clickRateVnd: number; views: number; clicks: number; commissionVnd: number;
}
export interface RevenueTransaction {
  txnRef: string; planCode: ServicePlanCode; status: string; listPriceVnd: number; discountPercent: number;
  discountCode: string | null; amountVnd: number; paidAt: string | null; refundedAt: string | null;
  refundAmountVnd: number | null;
}
export interface RevenueOverview {
  from: string; to: string; timeZone: string; premium: Revenue;
  sponsorViews: number; sponsorClicks: number; commissionVnd: number; totalVnd: number;
  days: RevenueOverviewDay[]; campaigns: RevenueCampaign[]; transactions: RevenueTransaction[]; transactionCount: number;
}

export const paymentApi = {
  mine: () => api<{ items: Payment[] }>('/payments'),
  quote: (input: { planCode: ServicePlanCode; discountCode?: string }) =>
    api<PaymentQuote>('/payments/quote', { method: 'POST', body: input }),
  create: (input: { planCode: ServicePlanCode; discountCode?: string; language: 'en' | 'vi' }) =>
    api<CreatedPayment>('/payments/vnpay', { method: 'POST', body: input }),
  confirmReturn: (params: Record<string, string>) =>
    api<Payment>('/payments/vnpay/return', { method: 'POST', body: { params } }),
  check: (id: string) => api<Payment>(`/payments/${id}/check`, { method: 'POST' }),
};

// ---------------------------------------------------------------------------
// Chapter 138 (U10, A7): sponsored products (sample data). Free: a block under every meal plan, no switch (ch.163);
// Premium: the Offers page only; guests: none.
export type SponsoredTier = 'free' | 'premium';
export type SponsoredKind = 'food' | 'supplement';
export interface SponsoredSettings { tier: SponsoredTier }
export interface SponsoredReason {
  nutrient: string; amount: number; unit: 'mg' | 'µg'; percentOfNeed: number; planBelowNeed: boolean; forCondition: boolean;
}
export interface SponsoredItem {
  productId: string; campaignId: string; sponsorName: string; name: string; kind: SponsoredKind; portion: string;
  calories: number; description: string | null; sample: boolean; reasons: SponsoredReason[];
  /** Ch.142: the advert. imageId: the product's picture, else the campaign's. The coupon is valid until endsOn. */
  sponsorUrl: string | null; sponsorDescription: string | null; sponsorLogoId: string | null; imageId: string | null;
  productUrl: string | null; priceVnd: number | null; headline: string | null; body: string | null;
  couponCode: string | null; couponText: string | null; endsOn: string;
  /** Ch.164: the coupon this account gets; the 12-month one is never sent to others, only that it exists (monthly). */
  couponPercent: number | null; couponForYear: boolean; yearCouponExists: boolean; priceWithCouponVnd: number | null;
}
export interface SponsoredPlan { status: 'shown' | 'premium' | 'none' | 'unavailable'; items: SponsoredItem[] }
export interface SponsoredOffers { status: 'shown' | 'free' | 'no_health_profile'; items: SponsoredItem[]; leftOut: number }
export interface SponsoredEvent { productId: string; campaignId: string; placement: 'plan' | 'offers'; kind: 'view' | 'click' }

export const sponsoredApi = {
  settings: () => api<SponsoredSettings>('/sponsored/settings'),
  forPlan: (planId: string) => api<SponsoredPlan>(`/sponsored/meal-plans/${planId}`),
  offers: () => api<SponsoredOffers>('/sponsored/offers'),
  event: (input: SponsoredEvent) => api<void>('/sponsored/events', { method: 'POST', body: input }),
};

export interface AdminSponsor {
  id: string; name: string; websiteUrl: string | null; description: string | null; logoImageId: string | null;
  /** Administrators only. */
  contactName: string | null; contactEmail: string | null; contactPhone: string | null; notes: string | null;
  sample: boolean; active: boolean; products: number; createdAt: string;
}
/** Ch.142: text fields of a sponsor; an empty string clears one, a field left out keeps its value. */
export interface SponsorFields {
  websiteUrl?: string; description?: string; contactName?: string; contactEmail?: string; contactPhone?: string; notes?: string;
}
export interface ProductFields { name?: string; description?: string; productUrl?: string; priceVnd?: number | null }
/** Ch.164: percent off, and the deeper coupon of the 12-month plan. */
export interface CouponExtras {
  couponPercent?: number | null; yearCouponCode?: string; yearCouponText?: string; yearCouponPercent?: number | null;
}
export type CampaignAdvert = { name?: string; headline?: string; body?: string; couponCode?: string; couponText?: string } & CouponExtras
export interface AdminSponsoredProduct {
  id: string; sponsorId: string; sponsorName: string; name: string; kind: SponsoredKind; sideFoodKey: string | null;
  portion: string; amounts: Record<string, number>; dietary: string[]; description: string | null; sample: boolean; active: boolean;
  imageId: string | null; productUrl: string | null; priceVnd: number | null;
}
export interface AdminSponsoredProductList {
  items: AdminSponsoredProduct[]; sideFoods: Array<{ key: string; name: string; portion: string }>; supplementNutrients: string[];
  createdId?: string;
}
export interface AdminCampaign {
  id: string; sponsorId: string; sponsorName: string; name: string; startsOn: string; endsOn: string; clickRateVnd: number;
  productIds: string[]; disabledAt: string | null; state: 'scheduled' | 'running' | 'ended' | 'disabled'; imageId: string | null;
  headline: string | null; body: string | null; couponCode: string | null; couponText: string | null;
  couponPercent: number | null; yearCouponCode: string | null; yearCouponText: string | null; yearCouponPercent: number | null;
}
export interface AdminCampaignList { items: AdminCampaign[]; createdId?: string }
export interface ViewsClicks { views: number; clicks: number }
export interface CampaignStats extends ViewsClicks {
  campaignId: string; campaignName: string; sponsorName: string; clickRateVnd: number; estimatedCommissionVnd: number;
  free: ViewsClicks; premium: ViewsClicks; products: Array<{ productId: string; name: string } & ViewsClicks>;
}
export interface SponsorStats extends ViewsClicks {
  days: number; from: string; to: string; timeZone: string; estimatedCommissionVnd: number; campaigns: CampaignStats[];
}
export interface NewSponsoredProduct {
  sponsorId: string; name: string; kind: SponsoredKind; sideFoodKey?: string; portion?: string;
  amounts?: Record<string, number>; dietary?: string[]; words?: string[]; description?: string; reason: string;
  productUrl?: string; priceVnd?: number;
}
export interface NewCampaign extends CouponExtras {
  sponsorId: string; name: string; startsOn: string; endsOn: string; clickRateVnd: number; productIds: string[]; reason: string;
  headline?: string; body?: string; couponCode?: string; couponText?: string;
}

function imageForm(file: File, reason: string): FormData {
  const form = new FormData();
  form.append('reason', reason);
  form.append('file', file);
  return form;
}

/** Ch.142: pictures are public and never change (an <img> sends no token). */
export function sponsorImageUrl(id: string): string {
  return `${API_BASE}/sponsored/images/${id}`;
}

export const adminSponsoredApi = {
  sponsors: () => api<{ items: AdminSponsor[] }>('/admin/sponsors'),
  createSponsor: (input: SponsorFields & { name: string; reason: string }) =>
    api<{ items: AdminSponsor[]; createdId?: string }>('/admin/sponsors', { method: 'POST', body: input }),
  setSponsorLogo: (id: string, file: File, reason: string) =>
    api<{ items: AdminSponsor[] }>(`/admin/sponsors/${id}/logo`, { method: 'PUT', body: imageForm(file, reason) }),
  updateSponsor: (id: string, input: SponsorFields & { active?: boolean; name?: string; reason: string }) =>
    api<{ items: AdminSponsor[] }>(`/admin/sponsors/${id}`, { method: 'PATCH', body: input }),
  products: () => api<AdminSponsoredProductList>('/admin/sponsored-products'),
  createProduct: (input: NewSponsoredProduct) =>
    api<AdminSponsoredProductList>('/admin/sponsored-products', { method: 'POST', body: input }),
  updateProduct: (id: string, input: ProductFields & { active?: boolean; reason: string }) =>
    api<AdminSponsoredProductList>(`/admin/sponsored-products/${id}`, { method: 'PATCH', body: input }),
  setProductImage: (id: string, file: File, reason: string) =>
    api<AdminSponsoredProductList>(`/admin/sponsored-products/${id}/image`, { method: 'PUT', body: imageForm(file, reason) }),
  campaigns: () => api<AdminCampaignList>('/admin/sponsor-campaigns'),
  createCampaign: (input: NewCampaign) => api<AdminCampaignList>('/admin/sponsor-campaigns', { method: 'POST', body: input }),
  updateCampaign: (id: string, input: CampaignAdvert & { reason: string }) =>
    api<AdminCampaignList>(`/admin/sponsor-campaigns/${id}`, { method: 'PATCH', body: input }),
  setCampaignImage: (id: string, file: File, reason: string) =>
    api<AdminCampaignList>(`/admin/sponsor-campaigns/${id}/image`, { method: 'PUT', body: imageForm(file, reason) }),
  disableCampaign: (id: string, reason: string) =>
    api<{ items: AdminCampaign[] }>(`/admin/sponsor-campaigns/${id}/disable`, { method: 'POST', body: { reason } }),
  stats: (days: number) => api<SponsorStats>('/admin/sponsor-stats', { query: { days } }),
};
