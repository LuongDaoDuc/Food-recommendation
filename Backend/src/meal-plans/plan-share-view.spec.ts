import { MealPlansService } from './meal-plans.service';

/** Ch.150: what a share link shows of a plan built for someone with health conditions. */
const PLAN = '22222222-2222-4222-8222-222222222222';
const row = {
  id: PLAN, userId: 'u', guestSessionId: null, startDate: new Date('2026-12-21'), days: 1, mealsPerDay: 1,
  targetDailyCalories: 2000, goal: 'lose_weight', strategy: 'hybrid', sideFoods: null,
  nutritionTargets: { proteinMinG: 96, proteinMaxG: 128, sodiumMaxMg: 1500 },
  name: 'Week one', note: 'after my check-up', createdAt: new Date('2026-12-21T00:00:00Z'), updatedAt: new Date(),
  preferenceFilters: {
    cuisines: [], dietary: [], bloodType: 'A', conditions: ['hypertension'], potassiumLimitMg: 2000,
  },
  items: [{
    id: 'i1', mealPlanId: PLAN, dayIndex: 0, position: 0, slot: 'lunch', targetCalories: 2000, recipeId: 7,
    recipeName: 'Bean soup', category: null, calories: 500, servings: 1, suggestedServings: 1, fiberG: 4, sugarG: 2,
    proteinPdv: 20, totalFatPdv: 10, sugarPdv: 5, sodiumPdv: 10, saturatedFatPdv: 5, carbohydratesPdv: 10, score: 1,
  }],
};

function service() {
  const prisma = { mealPlan: { findUnique: jest.fn(async () => row), findFirst: jest.fn(async () => row) } };
  const ml = {
    recipesByIds: jest.fn(async () => [{ id: 7, ingredients: ['salt', 'banana', 'beans'], imageUrl: null, illustration: null }]),
  };
  const config = { get: (_key: string, fallback?: string) => fallback };
  return new MealPlansService(prisma as never, ml as never, {} as never, {} as never, {} as never, config as never);
}

describe('shared plan view (ch.150)', () => {
  it('leaves out the note, health conditions and potassium limit, and cannot be changed', async () => {
    const shared = await service().sharedPlan(PLAN);
    expect(shared.note).toBeNull();
    expect(shared.healthConditions).toEqual([]);
    expect(shared.potassiumLimitMg).toBeNull();
    expect(shared.swapAvailable).toBe(false);
    expect(shared.dayPlans[0].items[0].recipeName).toBe('Bean soup');
    expect(JSON.stringify(shared)).not.toMatch(/hypertension|check-up/);
  });

  it('ch.158: leaves out the goal and the nutrient targets (body weight and conditions can be worked back from them)', async () => {
    const shared = await service().sharedPlan(PLAN);
    expect(shared.goal).toBe('');
    expect(shared.nutritionTargets).toBeNull();
    expect(JSON.stringify(shared)).not.toMatch(/lose_weight|proteinMinG|sodiumMaxMg/);
    expect(shared.targetDailyCalories).toBe(2000);
  });

  it('photos part has no blood type or condition foods; the owner still sees them', async () => {
    const shared = await service().sharedPhotos(PLAN);
    expect(shared.bloodTypeFoods).toBeNull();
    expect(shared.limitedFoods).toBeNull();
    const own = await service().photos({ kind: 'user', userId: 'u' } as never, PLAN);
    expect(own.bloodTypeFoods?.bloodType).toBe('A');
    expect(own.limitedFoods).not.toBeNull();
  });
});
