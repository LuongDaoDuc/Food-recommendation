import { UserProfile } from '@prisma/client';
import { PreferenceFilters } from '../ml/ml.types';
import { BloodType, isBloodType } from '../meal-plans/blood-type-foods';
import { HealthCondition, healthConditions } from '../nutrition/health-conditions';
import { PreferencesDto } from './dto/user-profile.dto';

/** Convert stored/guest preferences to the ML service request format. */
export function toPreferenceFilters(
  preferences: Partial<Pick<UserProfile, 'maxCookMinutes'>> &
    Omit<PreferencesDto, 'maxCookMinutes'>,
): PreferenceFilters {
  return {
    dietary: preferences.dietaryFlags ?? [],
    // Food.com tags use hyphens (e.g. "middle-eastern").
    cuisines: (preferences.cuisines ?? []).map((c) => c.replace(/_/g, '-')),
    favoriteIngredients: preferences.favoriteIngredients ?? [],
    excludedIngredients: preferences.excludedIngredients ?? [],
    maxCookMinutes: preferences.maxCookMinutes ?? null,
  };
}

/** The filters a meal plan is built with, as stored in meal_plans.preference_filters. */
export type PlanPreferenceFilters = Required<
  Pick<PreferenceFilters, 'dietary' | 'cuisines' | 'favoriteIngredients' | 'excludedIngredients'>
> & {
  maxCookMinutes: number | null;
  /** Blood type whose food list the plan prefers (ch.122); null = off. Never sent to the ML service. */
  bloodType: BloodType | null;
  /** Health conditions the plan was made for (ch.122). Never sent to the ML service. */
  conditions: HealthCondition[];
  /** The daily potassium limit a doctor gave, mg (ch.129); null = none. Never sent to the ML service. */
  potassiumLimitMg: number | null;
};

export function planPreferenceSnapshot(
  filters: PreferenceFilters,
  bloodType: BloodType | null = null,
  conditions: readonly HealthCondition[] = [],
  potassiumLimitMg: number | null = null,
): PlanPreferenceFilters {
  return {
    dietary: [...(filters.dietary ?? [])],
    cuisines: [...(filters.cuisines ?? [])],
    favoriteIngredients: [...(filters.favoriteIngredients ?? [])],
    excludedIngredients: [...(filters.excludedIngredients ?? [])],
    maxCookMinutes: filters.maxCookMinutes ?? null,
    bloodType,
    conditions: [...conditions],
    potassiumLimitMg,
  };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** Read the JSON column back; null for plans stored before it existed (or a malformed value). */
export function parsePlanPreferences(value: unknown): PlanPreferenceFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const minutes = row.maxCookMinutes;
  return {
    dietary: strings(row.dietary),
    cuisines: strings(row.cuisines),
    favoriteIngredients: strings(row.favoriteIngredients),
    excludedIngredients: strings(row.excludedIngredients),
    maxCookMinutes: typeof minutes === 'number' && Number.isFinite(minutes) ? minutes : null,
    bloodType: isBloodType(row.bloodType) ? row.bloodType : null,
    conditions: healthConditions(row.conditions),
    potassiumLimitMg: typeof row.potassiumLimitMg === 'number' && row.potassiumLimitMg > 0 ? row.potassiumLimitMg : null,
  };
}

const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];

/**
 * Filters for swapping a dish in a stored plan. The plan's own filters always
 * apply; for an account the restrictions in the current profile are added on
 * top (a newly added allergy is respected, a removed one does not loosen an
 * existing plan). Taste preferences (cuisines, favourite ingredients) stay the
 * plan's. `current` is null for guests: their session only holds the
 * preferences of their latest plan, which may belong to a different plan.
 */
export function swapPreferenceFilters(
  plan: PlanPreferenceFilters,
  current: PreferenceFilters | null,
): PreferenceFilters {
  const { bloodType: _bloodType, conditions: _conditions, potassiumLimitMg: _potassium, ...own } = plan;
  if (!current) return own;
  const limits = [plan.maxCookMinutes, current.maxCookMinutes ?? null].filter(
    (m): m is number => m !== null,
  );
  return {
    dietary: union(plan.dietary, current.dietary),
    excludedIngredients: union(plan.excludedIngredients, current.excludedIngredients),
    maxCookMinutes: limits.length > 0 ? Math.min(...limits) : null,
    cuisines: [...plan.cuisines],
    favoriteIngredients: [...plan.favoriteIngredients],
  };
}
