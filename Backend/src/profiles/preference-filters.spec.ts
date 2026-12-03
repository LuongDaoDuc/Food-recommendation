import {
  parsePlanPreferences,
  planPreferenceSnapshot,
  swapPreferenceFilters,
} from './preference-filters';

describe('meal plan preference filters (swap safety)', () => {
  const plan = planPreferenceSnapshot({
    dietary: ['vegetarian'],
    cuisines: ['italian'],
    favoriteIngredients: ['tomato'],
    excludedIngredients: ['egg'],
    maxCookMinutes: 45,
    excludeRecipeIds: [1, 2],
    categories: ['dessert'],
  });

  it('stores only the preference fields, not per-request ids or categories', () => {
    expect(plan).toEqual({
      dietary: ['vegetarian'],
      cuisines: ['italian'],
      favoriteIngredients: ['tomato'],
      excludedIngredients: ['egg'],
      maxCookMinutes: 45,
    });
  });

  it('reads the stored JSON back and rejects missing or malformed values', () => {
    expect(parsePlanPreferences(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    expect(parsePlanPreferences(null)).toBeNull();
    expect(parsePlanPreferences([])).toBeNull();
    expect(parsePlanPreferences({ excludedIngredients: ['nut', 3], maxCookMinutes: 'x' })).toEqual({
      dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients: ['nut'], maxCookMinutes: null,
    });
  });

  it('guests swap with the plan filters only', () => {
    expect(swapPreferenceFilters(plan, null)).toEqual(plan);
  });

  it('accounts keep the plan restrictions and add new ones from the profile', () => {
    const current = {
      dietary: ['gluten_free'],
      cuisines: ['mexican'],
      favoriteIngredients: [],
      excludedIngredients: ['peanut'],
      maxCookMinutes: 60,
    };
    expect(swapPreferenceFilters(plan, current)).toEqual({
      dietary: ['vegetarian', 'gluten_free'],
      excludedIngredients: ['egg', 'peanut'],
      maxCookMinutes: 45,
      cuisines: ['italian'],
      favoriteIngredients: ['tomato'],
    });
  });

  it('keeps every excluded ingredient of a full plan and a full profile (30 + 30)', () => {
    const list = (prefix: string) => Array.from({ length: 30 }, (_, i) => `${prefix}${i}`);
    const full = { ...plan, excludedIngredients: list('plan') };
    const merged = swapPreferenceFilters(full, { excludedIngredients: list('profile') }).excludedIngredients;
    expect(merged).toEqual([...list('plan'), ...list('profile')]); // ML accepts 60 (MAX_EXCLUDED_INGREDIENTS)
  });

  it('a profile without limits does not loosen the plan; a stricter time limit applies', () => {
    const open = { dietary: [], excludedIngredients: [], maxCookMinutes: null };
    expect(swapPreferenceFilters(plan, open)).toMatchObject({
      dietary: ['vegetarian'], excludedIngredients: ['egg'], maxCookMinutes: 45,
    });
    expect(swapPreferenceFilters({ ...plan, maxCookMinutes: null }, { maxCookMinutes: 20 }).maxCookMinutes).toBe(20);
    expect(swapPreferenceFilters({ ...plan, maxCookMinutes: null }, open).maxCookMinutes).toBeNull();
  });
});
