import { flash } from '../flash';
import { api, ApiError, guestToken, setSession, TokenResponse, withoutRefresh } from './client';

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
}

export interface UserProfile extends Required<Omit<Preferences, 'maxCookMinutes'>> {
  displayName: string | null;
  maxCookMinutes: number | null;
  updatedAt: string | null;
}

export interface HealthInput {
  gender: string;
  age: number;
  heightCm: number;
  weightKg: number;
  activityLevel: string;
  goal: string;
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
  macroTargets: {
    proteinG: Range;
    proteinUpperLimitG: number;
    fatG: Range;
    carbohydrateG: Range;
    saturatedFatMaxG: number;
    sodiumMaxMg: number;
  };
  weightProjection: { eventualChangeKg: number; firstYearChangeKg: number; eventualBmi: number; warning: string | null };
}

export type HealthProfile = HealthInput & HealthMetrics & { updatedAt: string };

/** A stand-in photo for a recipe without its own. It shows something else: always label it. */
export interface RecipeIllustration {
  url: string;
  /** same_name = Food.com photo of another recipe with this name; dish_type = Commons photo of this kind of dish. */
  kind: 'same_name' | 'dish_type';
  title: string | null;
  author: string | null;
  license: string | null;
  licenseUrl: string | null;
  /** Where it comes from: /recipes/<id> for same_name, the Wikimedia Commons page for dish_type. */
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

export interface RecipeDetail extends RecipeSummary {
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
}

export interface RecipeSearchPage {
  items: RecipeSummary[];
  total: number;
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

export interface MealPlanItem {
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
  score: number | null;
}

export const SERVING_OPTIONS = [0.5, 1, 1.5, 2] as const;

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
  nutrient: 'protein' | 'fat' | 'carbohydrate' | 'saturatedFat' | 'sodium';
  direction: 'below' | 'above';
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
  items: MealPlanItem[];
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
  } | null;
  /** False: the plan's food restrictions were not saved, so its dishes cannot be swapped. */
  swapAvailable: boolean;
  createdAt: string;
  dayPlans: MealPlanDay[];
  notes: string[];
  /** Same notes as stable keys (ch.40); shown in Vietnamese via PLAN_NOTE_TEXT. */
  noteCodes?: string[];
}

/** Photo of one dish of a plan; neither field is set when it has no photo. */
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
  userId: string;
  email: string;
  messageType: 'verify_email' | 'password_reset';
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
  register: (email: string, password: string) =>
    api<{ message: string }>('/auth/register', { method: 'POST', body: { email, password }, noRefresh: true }),
  resendVerification: (email: string) =>
    api<{ message: string }>('/auth/resend-verification', { method: 'POST', body: { email }, noRefresh: true }),
  verifyEmail: (token: string, password: string) =>
    api<void>('/auth/verify-email', { method: 'POST', body: { token, password }, noRefresh: true }),
  forgotPassword: (email: string) =>
    api<{ message: string }>('/auth/forgot-password', { method: 'POST', body: { email }, noRefresh: true }),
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
  get: (id: number) => api<RecipeDetail>(`/recipes/${id}`),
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

// ---- meal plans (guest or user) ----
export const mealPlanApi = {
  list: (page: number) =>
    api<{ items: MealPlanSummary[]; page: number; limit: number; total: number }>(
      '/meal-plans', { query: { page }, guest: true },
    ),
  get: (id: string) => api<MealPlan>(`/meal-plans/${id}`, { guest: true }),
  photos: (id: string) => api<{ items: DishPhoto[]; cuisineMatches?: CuisineMatches | null }>(`/meal-plans/${id}/photos`, { guest: true }),
  create: (input: CreateMealPlanInput) =>
    api<MealPlan>('/meal-plans', { method: 'POST', body: { timeZone: browserTimeZone(), ...input }, guest: true }),
  remove: (id: string) => api<void>(`/meal-plans/${id}`, { method: 'DELETE', guest: true }),
  /** `recipeId` is the dish on screen (409 meal_plan_changed if it was already replaced). */
  replaceItem: (id: string, itemId: string, recipeId: number) =>
    api<MealPlan>(`/meal-plans/${id}/items/${itemId}/replace`, { method: 'POST', body: { recipeId }, guest: true }),
  /** `recipeId` is the dish the servings were chosen for (409 meal_plan_changed if it was replaced). */
  setServings: (id: string, itemId: string, servings: number, recipeId: number) =>
    api<MealPlan>(`/meal-plans/${id}/items/${itemId}`, { method: 'PATCH', body: { servings, recipeId }, guest: true }),
};

// ---- admin ----
export const adminApi = {
  stats: () => api<AdminStats>('/admin/stats'),
  mlStatus: () => api<AdminMlStatus>('/admin/ml-status'),
  users: (query: { page?: number; limit?: number; q?: string; role?: string; status?: string }) =>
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
  resendEmail: (id: string, reason: string) =>
    api<{ previousOutboxId: string; outbox: EmailOutboxItem }>(`/admin/email-outbox/${id}/resend`, {
      method: 'POST', body: { reason },
    }),
};
