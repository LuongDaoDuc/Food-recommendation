import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { HEALTH_CONDITIONS } from '../nutrition/health-conditions';
import { AdminHealthService, COUNTED_CONDITIONS } from './admin-health.service';

const ADMIN = 'a0000000-0000-4000-8000-000000000001';
const USER = 'b0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-19T08:00:00.000Z');

const HEALTH = {
  gender: 'female', age: 30, heightCm: 160, weightKg: 60, bmi: 23.44, bmiCategory: 'Normal', activityLevel: 'light',
  goal: 'maintain', targetDailyCalories: 1800, conditions: ['gout'], potassiumLimitMg: null, updatedAt: NOW.toISOString(),
  bmrKcal: 1300, macroTargets: {},
};

function setup(user: { healthSharing: Array<{ id: string }> } | null = { healthSharing: [{ id: 'c' }] }) {
  const order: string[] = [];
  const tx = {
    user: { findUnique: jest.fn(async () => user) },
    auditEvent: { create: jest.fn(async (_args: { data: Record<string, unknown> }) => { order.push('audit'); }) },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
    healthProfile: { findMany: jest.fn(async () => [] as unknown[]) },
    mealPlan: { findMany: jest.fn(async () => [] as unknown[]) },
  };
  const ml = { recipesByIds: jest.fn(async () => [] as unknown[]) };
  const profiles = {
    findHealthProfile: jest.fn(async () => { order.push('read'); return {} as unknown; }),
    getHealthProfile: jest.fn(async () => HEALTH),
    getProfile: jest.fn(async () => ({ excludedIngredients: ['shrimp'], displayName: 'Secret name', favoriteIngredients: ['egg'] })),
  };
  const overviews = { nutrients: jest.fn(async () => ({ plans: 1, days: 2, nutrients: [{ nutrient: 'vitaminD', shortDays: 2, days: 2 }] })) };
  const plans = {
    get: jest.fn(async () => ({
      startDate: '2026-12-18', days: 3, targetDailyCalories: 1800, name: 'Secret plan', note: 'Secret note',
      dayPlans: [
        { withinTolerance: true, nutrition: { withinTargets: true }, items: [{ recipeName: 'Secret dish' }] },
        { withinTolerance: true, nutrition: { withinTargets: false }, items: [] },
        { withinTolerance: false, nutrition: { withinTargets: true }, items: [] },
      ],
    })),
  };
  const service = new AdminHealthService(prisma as never, ml as never, profiles as never, overviews as never, plans as never);
  return { service, prisma, tx, ml, profiles, overviews, plans, order };
}

describe('chapter 130: one person (A2)', () => {
  it('without consent: 403, no health data read, no view recorded', async () => {
    const { service, tx, profiles } = setup({ healthSharing: [] });
    const error = await service.view(ADMIN, USER, 'plan check', NOW).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse()).toMatchObject({ code: 'health_not_shared' });
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
    expect(profiles.findHealthProfile).not.toHaveBeenCalled();
    expect(profiles.getProfile).not.toHaveBeenCalled();
  });

  it('asks only for a consent that is in force and to the current text', async () => {
    const { service, tx } = setup();
    await service.view(ADMIN, USER, 'plan check', NOW);
    const { select } = (tx.user.findUnique.mock.calls as unknown as Array<[{ select: { healthSharing: { where: unknown } } }]>)[0][0];
    expect(select.healthSharing.where).toEqual({ withdrawnAt: null, textVersion: expect.any(String) });
  });

  it('unknown account: 404', async () => {
    await expect(setup(null).service.view(ADMIN, USER, 'plan check')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('records who, whom and why before it reads anything', async () => {
    const { service, tx, order } = setup();
    await service.view(ADMIN, USER, 'plan check', NOW);
    expect(order).toEqual(['audit', 'read']);
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      actorUserId: ADMIN, targetUserId: USER, eventType: 'admin.health_viewed', metadata: { reason: 'plan check' },
    });
  });

  it('a record that cannot be written stops the view', async () => {
    const { service, tx, profiles } = setup();
    tx.auditEvent.create.mockRejectedValueOnce(new Error('disk full'));
    await expect(service.view(ADMIN, USER, 'plan check')).rejects.toThrow('disk full');
    expect(profiles.findHealthProfile).not.toHaveBeenCalled();
  });

  it('gives the agreed parts only: no names, notes, dishes or favourites', async () => {
    const view = await setup().service.view(ADMIN, USER, 'plan check', NOW);
    expect(view).toEqual({
      viewedAt: NOW.toISOString(),
      health: {
        gender: 'female', age: 30, heightCm: 160, weightKg: 60, bmi: 23.44, bmiCategory: 'Normal', activityLevel: 'light',
        goal: 'maintain', targetDailyCalories: 1800, conditions: ['gout'], potassiumLimitMg: null, updatedAt: NOW.toISOString(),
      },
      excludedIngredients: ['shrimp'],
      plans: [],
      shortNutrients: [{ nutrient: 'vitaminD', shortDays: 2, days: 2 }],
    });
    const withPlan = setup();
    withPlan.prisma.mealPlan.findMany.mockResolvedValueOnce([{ id: 'p' }]);
    const second = await withPlan.service.view(ADMIN, USER, 'plan check', NOW);
    expect(second.plans).toEqual([{ startDate: '2026-12-18', days: 3, targetDailyCalories: 1800, daysOnTarget: 1 }]);
    expect(JSON.stringify(second)).not.toContain('Secret');
  });

  it('works while the recommendation service is down, without the nutrients', async () => {
    const { service, overviews } = setup();
    overviews.nutrients.mockRejectedValueOnce(new ServiceUnavailableException());
    await expect(service.view(ADMIN, USER, 'plan check')).resolves.toMatchObject({ shortNutrients: null, excludedIngredients: ['shrimp'] });
  });
});

describe('chapter 130: all accounts (A1)', () => {
  const people = (n: number, bmiCategory: string, conditions: string[] = []) => Array.from({ length: n }, () => ({ bmiCategory, conditions }));

  it('counts BMI groups and conditions and hides small groups', async () => {
    const { service, prisma } = setup();
    prisma.healthProfile.findMany.mockResolvedValueOnce([
      ...people(12, 'Normal'), ...people(8, 'Overweight', ['hypertension', 'gout']), ...people(5, 'Obese', ['hypertension']),
      ...people(2, 'Underweight', ['iron_deficiency']),
    ]);
    const overview = await service.overview();
    expect(prisma.healthProfile.findMany).toHaveBeenCalledWith({ select: { bmiCategory: true, conditions: true } });
    expect(overview).toMatchObject({ minGroup: 5, profiles: 27, withCondition: 15, withoutCondition: 12 });
    // 2 underweight people are hidden, and so is the next smallest group.
    expect(Object.fromEntries(overview.bmi.map((g) => [g.key, g.count])))
      .toEqual({ Underweight: null, Normal: 12, Overweight: 8, Obese: null });
    const conditions = Object.fromEntries(overview.conditions.map((g) => [g.key, g.count]));
    expect(conditions).toMatchObject({ hypertension: 13, gout: 8, iron_deficiency: null, osteoporosis: null });
  });

  it('with few profiles nothing at all is shown', async () => {
    const { service, prisma } = setup();
    prisma.healthProfile.findMany.mockResolvedValueOnce(people(4, 'Normal', ['gout']));
    const overview = await service.overview();
    expect([overview.profiles, overview.withCondition, overview.withoutCondition]).toEqual([null, null, null]);
    expect([...overview.bmi, ...overview.conditions].every((g) => g.count === null)).toBe(true);
  });

  it('counts the 12 conditions, not the types and stages sent with them', () => {
    expect(COUNTED_CONDITIONS).toHaveLength(12);
    expect(HEALTH_CONDITIONS.filter((c) => !COUNTED_CONDITIONS.includes(c))).toEqual(expect.arrayContaining(['ckd_dialysis', 'uric_acid_stones']));
  });

  const plan = (recipeId: number) => ({
    days: 1, sideFoods: { version: 1, share: 0.1, goals: { iron: 18, calcium: 1000 }, upperLimits: {}, days: [] },
    items: [{ dayIndex: 0, recipeId, servings: 1 }],
  });
  const recipe = (id: number, iron: number | null, calcium: number | null) => ({
    id, nutritionPdv: {}, estimatedMicronutrients: { source: 'usda_fdc_estimate', perServing: { iron, calcium } },
  });

  it('nutrients: counts accounts, and leaves out nutrients checked for fewer than MIN_GROUP', async () => {
    const { service, prisma, ml } = setup();
    prisma.mealPlan.findMany.mockResolvedValueOnce([1, 1, 1, 2, 2, 2].map(plan));
    ml.recipesByIds.mockResolvedValueOnce([recipe(1, 5, null), recipe(2, 20, 100)]);
    const result = await service.planNutrients();
    expect(result.accounts).toBe(6);
    expect(result.nutrients).toEqual([{ nutrient: 'iron', accounts: 6, oftenShort: 3 }]);
    expect(prisma.mealPlan.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: { not: null } }, distinct: ['userId'] }));
  });

  it('nutrients: fewer than MIN_GROUP plans give nothing and do not ask the ML service', async () => {
    const { service, prisma, ml } = setup();
    prisma.mealPlan.findMany.mockResolvedValueOnce([1, 1].map(plan));
    await expect(service.planNutrients()).resolves.toEqual({ minGroup: 5, accounts: null, nutrients: [] });
    expect(ml.recipesByIds).not.toHaveBeenCalled();
  });

  it('nutrients: asks the ML service for at most 200 recipes at a time', async () => {
    const { service, prisma, ml } = setup();
    prisma.mealPlan.findMany.mockResolvedValueOnce(Array.from({ length: 250 }, (_, i) => plan(i + 1)));
    await service.planNutrients();
    expect((ml.recipesByIds.mock.calls as unknown as Array<[number[]]>).map(([ids]) => ids.length)).toEqual([200, 50]);
  });
});
