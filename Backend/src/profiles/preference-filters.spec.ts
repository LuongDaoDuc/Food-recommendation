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
      bloodType: null,
      conditions: [],
      potassiumLimitMg: null,
    });
  });

  it('keeps the blood type of the plan but never hands it to the ML service (ch.122)', () => {
    const typed = planPreferenceSnapshot({}, 'AB');
    expect(parsePlanPreferences(JSON.parse(JSON.stringify(typed)))?.bloodType).toBe('AB');
    expect(parsePlanPreferences({ bloodType: 'C' })?.bloodType).toBeNull();
    expect(swapPreferenceFilters(typed, null)).not.toHaveProperty('bloodType');
    expect(swapPreferenceFilters(typed, {})).not.toHaveProperty('bloodType');
  });

  it('keeps the potassium limit of the plan but never hands it to the ML service (ch.129)', () => {
    const told = planPreferenceSnapshot({}, null, ['chronic_kidney_disease', 'ckd_limit_potassium'], 2000);
    expect(parsePlanPreferences(JSON.parse(JSON.stringify(told)))?.potassiumLimitMg).toBe(2000);
    expect(parsePlanPreferences({ potassiumLimitMg: '2000' })?.potassiumLimitMg).toBeNull();
    expect(swapPreferenceFilters(told, {})).not.toHaveProperty('potassiumLimitMg');
  });

  it('reads the stored JSON back and rejects missing or malformed values', () => {
    expect(parsePlanPreferences(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    expect(parsePlanPreferences(null)).toBeNull();
    expect(parsePlanPreferences([])).toBeNull();
    expect(parsePlanPreferences({ excludedIngredients: ['nut', 3], maxCookMinutes: 'x' })).toEqual({
      dietary: [], cuisines: [], favoriteIngredients: [], excludedIngredients: ['nut'], maxCookMinutes: null, bloodType: null, conditions: [], potassiumLimitMg: null,
    });
  });

  it('guests swap with the plan filters only', () => {
    const { bloodType: _bloodType, conditions: _conditions, potassiumLimitMg: _potassium, ...filters } = plan;
    expect(swapPreferenceFilters(plan, null)).toEqual(filters);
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
