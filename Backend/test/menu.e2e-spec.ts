import {
  INestApplication,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { JwtTokenService } from '../src/auth/jwt-token.service';
import { KeyedQueue } from '../src/common/keyed-queue';
import { MlClientService } from '../src/ml/ml-client.service';
import {
  HybridRecommendationRequest,
  ProfileRecommendationRequest,
  RecipeDetail,
  RecipeSummary,
} from '../src/ml/ml.types';
import { PrismaService } from '../src/prisma/prisma.service';

const TEST_JWT_SECRET = 'menu-e2e-jwt-secret-with-at-least-32-bytes';
const CATEGORIES = ['breakfast', 'main_dish', 'soup', 'salad', 'appetizer', 'dessert'];

// ---------------------------------------------------------------------------
// Fake recipe catalogue / ML service
// ---------------------------------------------------------------------------
const catalogue: RecipeSummary[] = Array.from({ length: 360 }, (_, i) => ({
  id: 1000 + i,
  name: `Recipe ${1000 + i}`,
  minutes: 10 + (i % 50),
  category: CATEGORIES[i % CATEGORIES.length],
  calories: 150 + ((i * 37) % 900),
  nutritionPdv: { protein_pdv: 10 + (i % 30) },
  dietary: { vegetarian: i % 2 === 0 },
  ingredients: i % 10 === 0 ? ['peanut', 'rice'] : ['rice', 'beans'],
  tags: [],
  ratingsCount: i % 17,
}));

const mlMock = {
  available: true,
  getRecipe: jest.fn(async (id: number): Promise<RecipeDetail> => {
    mlMock.assertAvailable();
    const recipe = catalogue.find((item) => item.id === id);
    if (!recipe) throw new NotFoundException('Recipe not found.');
    return { ...recipe, description: '', steps: [] as string[] };
  }),
  searchRecipes: jest.fn(async (_q: string, limit: number, offset = 0) => ({
    items: catalogue.slice(offset, offset + limit),
    total: catalogue.length,
  })),
  recipesByIds: jest.fn(async (ids: number[]) => {
    mlMock.assertAvailable();
    return ids.map((id) => catalogue.find((r) => r.id === id)).filter((r): r is RecipeSummary => !!r);
  }),
  similarRecipes: jest.fn(async (ids: number[], limit: number) =>
    catalogue.filter((r) => !ids.includes(r.id)).slice(0, limit),
  ),
  profileRecommendations: jest.fn(async (payload: ProfileRecommendationRequest) => {
    mlMock.assertAvailable();
    const excluded = new Set(payload.excludeRecipeIds ?? []);
    const target = payload.targetCaloriesPerMeal;
    return catalogue
      .filter((r) => !excluded.has(r.id))
      .filter((r) => !payload.categories || payload.categories.includes(r.category ?? ''))
      .filter((r) => !(payload.dietary ?? []).includes('vegetarian') || r.dietary.vegetarian)
      .filter((r) => !(payload.excludedIngredients ?? []).some((x) => r.ingredients.includes(x)))
      .sort((a, b) =>
        target === undefined
          ? b.ratingsCount - a.ratingsCount
          : Math.abs((a.calories ?? 0) - target) - Math.abs((b.calories ?? 0) - target),
      )
      .slice(0, payload.limit);
  }),
  hybridRecommendations: jest.fn(async (payload: HybridRecommendationRequest) => {
    mlMock.assertAvailable();
    const excluded = new Set([...(payload.ratedRecipeIds ?? []), ...payload.seedRecipeIds]);
    return catalogue.filter((r) => !excluded.has(r.id)).slice(0, payload.limit);
  }),
  assertAvailable() {
    if (!mlMock.available) throw new ServiceUnavailableException();
  },
};

// ---------------------------------------------------------------------------
// In-memory Prisma replacement for the app schema
// ---------------------------------------------------------------------------
type Row = Record<string, any>;
const db = {
  profiles: new Map<string, Row>(),
  health: new Map<string, Row>(),
  ratings: [] as Row[],
  plans: [] as Row[],
  items: [] as Row[],
};

function stamp<T extends Row>(row: T, existing?: Row): T {
  const now = new Date();
  return { createdAt: existing?.createdAt ?? now, ...row, updatedAt: now };
}

function defined(data: Row): Row {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
}

/** One active session per test user (AccessGuard checks it in the database). */
const testSessions = new Map<string, { userId: string }>();
/** app.guest_sessions */
const guestRows = new Map<string, Row>();

/** Plans belong to an account (userId) or a guest session (guestSessionId). */
const owns = (p: Row, where: Row) =>
  where.userId !== undefined ? p.userId === where.userId : p.guestSessionId === where.guestSessionId;

/** Tail of the queue of interactive transactions (see $transaction below). */
let transactionQueue: Promise<unknown> = Promise.resolve();

const prismaMock = {
  isDatabaseReady: jest.fn(async () => true),
  /**
   * Batch form: the queries of one page are read together. Interactive form:
   * one transaction at a time, standing in for the row lock that PostgreSQL
   * takes on the plan (no rollback: the code under test throws before it
   * changes an item).
   */
  $transaction: jest.fn((work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)): Promise<unknown> => {
    if (Array.isArray(work)) return Promise.all(work);
    const result = transactionQueue.then(() => work(prismaMock));
    transactionQueue = result.catch(() => undefined);
    return result;
  }),
  guestSession: {
    create: jest.fn(async ({ data }: Row) => {
      guestRows.set(data.id, { ...data, preferences: {} });
      return data;
    }),
    findUnique: jest.fn(async ({ where }: Row) => guestRows.get(where.id) ?? null),
    findUniqueOrThrow: jest.fn(async ({ where }: Row) => {
      const row = guestRows.get(where.id)!;
      return { ...row, _count: { mealPlans: db.plans.filter((p) => p.guestSessionId === where.id).length } };
    }),
    update: jest.fn(async ({ where, data }: Row) => Object.assign(guestRows.get(where.id)!, data)),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const existed = guestRows.delete(where.id);
      db.plans = db.plans.filter((p) => p.guestSessionId !== where.id);
      return { count: existed ? 1 : 0 };
    }),
  },
  session: {
    findUnique: jest.fn(async ({ where }: Row) => {
      const s = testSessions.get(where.id);
      return s
        ? {
            userId: s.userId,
            revokedAt: null,
            absoluteExpiresAt: new Date(Date.now() + 3_600_000),
            user: { isActive: true, authVersion: 1, role: 'user' },
          }
        : null;
    }),
  },
  userProfile: {
    findUnique: jest.fn(async ({ where }: Row) => db.profiles.get(where.userId) ?? null),
    upsert: jest.fn(async ({ where, create, update }: Row) => {
      const existing = db.profiles.get(where.userId);
      const base = existing ?? {
        displayName: null,
        dietaryFlags: [],
        cuisines: [],
        favoriteIngredients: [],
        excludedIngredients: [],
        maxCookMinutes: null,
      };
      const row = stamp({ ...base, ...defined(existing ? update : create) }, existing);
      db.profiles.set(where.userId, row);
      return row;
    }),
  },
  healthProfile: {
    findUnique: jest.fn(async ({ where }: Row) => db.health.get(where.userId) ?? null),
    upsert: jest.fn(async ({ where, create, update }: Row) => {
      const existing = db.health.get(where.userId);
      const row = stamp({ ...(existing ?? {}), ...(existing ? update : create) }, existing);
      db.health.set(where.userId, row);
      return row;
    }),
  },
  recipeRating: {
    upsert: jest.fn(async ({ where, create, update }: Row) => {
      const key = where.userId_recipeId;
      const existing = db.ratings.find(
        (r) => r.userId === key.userId && r.recipeId === key.recipeId,
      );
      if (existing) {
        Object.assign(existing, update, { updatedAt: new Date() });
        return existing;
      }
      const row = stamp(create);
      db.ratings.push(row);
      return row;
    }),
    findUnique: jest.fn(async ({ where }: Row) => {
      const key = where.userId_recipeId;
      return db.ratings.find((r) => r.userId === key.userId && r.recipeId === key.recipeId) ?? null;
    }),
    count: jest.fn(async ({ where }: Row) => db.ratings.filter((r) => r.userId === where.userId).length),
    /** Sorts by the requested columns (all descending in the code under test), then applies skip/take. */
    findMany: jest.fn(async ({ where, orderBy, skip = 0, take }: Row) => {
      const columns = [orderBy].flat().map((o) => Object.keys(o)[0]);
      const rows = db.ratings
        .filter((r) => r.userId === where.userId)
        .sort((a, b) => {
          const column = columns.find((c) => +(a[c] > b[c]) - +(a[c] < b[c]) !== 0);
          return column ? (a[column] < b[column] ? 1 : -1) : 0;
        });
      return rows.slice(skip, take === undefined ? undefined : skip + take);
    }),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const before = db.ratings.length;
      db.ratings = db.ratings.filter(
        (r) => !(r.userId === where.userId && r.recipeId === where.recipeId),
      );
      return { count: before - db.ratings.length };
    }),
  },
  mealPlan: {
    create: jest.fn(async ({ data }: Row) => {
      const { items, ...plan } = data;
      // Like PostgreSQL + Prisma: a JSON null written as Prisma.JsonNull reads back as null.
      for (const key of ['nutritionTargets', 'preferenceFilters']) {
        if (plan[key] === Prisma.JsonNull) plan[key] = null;
      }
      const row = stamp(plan);
      db.plans.push(row);
      const created = items.create.map((item: Row) => ({ ...item, mealPlanId: row.id }));
      db.items.push(...created);
      return { ...row, items: created };
    }),
    // Newest first, ties by id, then skip/take (what the list asks PostgreSQL for).
    findMany: jest.fn(async ({ where, skip = 0, take }: Row) =>
      db.plans
        .filter((p) => owns(p, where))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
        .slice(skip, take === undefined ? undefined : skip + take),
    ),
    count: jest.fn(async ({ where }: Row) => db.plans.filter((p) => owns(p, where)).length),
    updateMany: jest.fn(async ({ where, data }: Row) => {
      const rows = db.plans.filter((p) => p.id === where.id && owns(p, where));
      rows.forEach((row) => Object.assign(row, data));
      return { count: rows.length };
    }),
    findFirst: jest.fn(async ({ where }: Row) => {
      const plan = db.plans.find((p) => p.id === where.id && owns(p, where));
      // Copies, like rows read from a database: later updates must not show in them.
      return plan
        ? { ...plan, items: db.items.filter((i) => i.mealPlanId === plan.id).map((i) => ({ ...i })) }
        : null;
    }),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const before = db.plans.length;
      db.plans = db.plans.filter((p) => !(p.id === where.id && owns(p, where)));
      db.items = db.items.filter((i) => db.plans.some((p) => p.id === i.mealPlanId));
      return { count: before - db.plans.length };
    }),
  },
  mealPlanItem: {
    update: jest.fn(async ({ where, data }: Row) => {
      const item = db.items.find((i) => i.id === where.id);
      Object.assign(item!, data);
      return item;
    }),
  },
};

describe('Menu recommendation API (e2e)', () => {
  let app: INestApplication;
  const tokens = new JwtTokenService({
    get: () => TEST_JWT_SECRET,
  } as unknown as ConfigService);
  const alice = randomUUID();
  const bob = randomUUID();
  /** BMR = 580 + 1012.5 - 140 - 161 = 1291.5; target = 1291.5 * 1.55 = 2002 kcal/day. */
  const HEALTH = {
    gender: 'female', age: 28, heightCm: 162, weightKg: 58, activityLevel: 'moderate', goal: 'maintain',
  };
  const saveHealth = async (userId: string) => {
    await request(app.getHttpServer()).put('/api/v1/me/health-profile').set(auth(userId)).send(HEALTH).expect(200);
  };
  const sessionOf = new Map<string, string>();
  const auth = (userId: string) => {
    let sid = sessionOf.get(userId);
    if (!sid) {
      sid = randomUUID();
      sessionOf.set(userId, sid);
      testSessions.set(sid, { userId });
    }
    return {
      Authorization: `Bearer ${tokens.createAccessToken(userId, new Date(), { sid, av: 1 }).token}`,
    };
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(MlClientService)
      .useValue(mlMock)
      .overrideProvider(ConfigService)
      .useValue({
        get: jest.fn((key: string, defaultValue?: unknown) =>
          key === 'JWT_SECRET' ? TEST_JWT_SECRET : defaultValue,
        ),
      })
      .compile();
    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires a valid bearer token for personal endpoints', async () => {
    await request(app.getHttpServer()).get('/api/v1/me/profile').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/meal-plans')
      .set('Authorization', 'Bearer invalid.token.value')
      .expect(401);
  });

  it('calculates health metrics without authentication', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/nutrition/calculate')
      .send({
        gender: 'male', age: 30, heightCm: 180, weightKg: 80,
        activityLevel: 'moderate', goal: 'lose_weight_mild',
      })
      .expect(200);
    expect(response.body).toMatchObject({
      bmrKcal: 1780,
      targetDailyCalories: 2509,
      // Loss goal: protein at least 25 % of 2509 kcal = 157 g (above 1.2-1.6 g/kg).
      macroTargets: {
        proteinG: { min: 157, max: 157 },
        proteinUpperLimitG: 220,
        fatG: { min: 56, max: 84 },
        carbohydrateG: { min: 282, max: 345 },
      },
    });
  });

  it('gives obese users losing weight protein from adjusted body weight (ch.87)', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/nutrition/calculate')
      .send({
        gender: 'female', age: 30, heightCm: 160, weightKg: 150,
        activityLevel: 'sedentary', goal: 'lose_weight',
      })
      .expect(200);
    // Adjusted = 64 + 0.33 * 86 = 92.4 kg; 1.0-1.5 g/kg -> 92-139 g (was 180-224 g before ch.87).
    // Upper limit = 2 g/kg adjusted = 185 g (ch.88; 35 % of energy = 224 g before).
    expect(response.body.macroTargets).toMatchObject({
      proteinG: { min: 92, max: 139 },
      proteinUpperLimitG: 185,
      proteinBasis: 'adjusted_body_weight',
      adjustedBodyWeightKg: 92.4,
    });
    const maintain = await request(app.getHttpServer())
      .post('/api/v1/nutrition/calculate')
      .send({
        gender: 'female', age: 30, heightCm: 160, weightKg: 150,
        activityLevel: 'sedentary', goal: 'maintain',
      })
      .expect(200);
    expect(maintain.body.macroTargets).toMatchObject({ proteinBasis: 'body_weight', adjustedBodyWeightKg: null });
    expect(maintain.body.macroTargets.proteinUpperLimitG).toBe(Math.round((0.35 * maintain.body.targetDailyCalories) / 4));
    const goals = await request(app.getHttpServer()).get('/api/v1/nutrition/goals').expect(200);
    expect(goals.body.obeseWeightLossProtein).toMatchObject({
      minBmi: 30, referenceBmi: 25, excessShare: 0.33, gPerAdjustedKg: { min: 1, max: 1.5 }, minimumG: 60,
      adviseAgainstAboveGPerAdjustedKg: 2,
    });
  });

  it('rejects goals outside the BMI category and ages outside 18-45', async () => {
    const base = {
      gender: 'male', age: 30, heightCm: 180, weightKg: 80, activityLevel: 'moderate',
    };
    // BMI 24.7 (normal): the -500 kcal goal is reserved for overweight/obesity.
    await request(app.getHttpServer())
      .post('/api/v1/nutrition/calculate')
      .send({ ...base, goal: 'lose_weight' })
      .expect(422);
    const goals = await request(app.getHttpServer()).get('/api/v1/nutrition/goals').expect(200);
    expect(goals.body.allowedGoalsByBmiCategory.Normal).toEqual([
      'lose_weight_mild', 'maintain', 'gain_weight_mild', 'gain_weight',
    ]);
    expect(goals.body.ageRange).toEqual({ min: 18, max: 45 });
    expect(goals.body.proteinMinEnergyShareByGoal).toMatchObject({
      lose_weight: 0.25, maintain: 0.1, gain_weight: 0.15,
    });
    await request(app.getHttpServer())
      .post('/api/v1/nutrition/calculate')
      .send({ ...base, age: 50, goal: 'maintain' })
      .expect(400);
  });

  it('stores and validates food preferences', async () => {
    await request(app.getHttpServer())
      .put('/api/v1/me/profile')
      .set(auth(alice))
      .send({ dietaryFlags: ['keto'] })
      .expect(400);

    const response = await request(app.getHttpServer())
      .put('/api/v1/me/profile')
      .set(auth(alice))
      .send({
        dietaryFlags: ['Vegetarian'],
        excludedIngredients: [' Peanut '],
        cuisines: ['middle_eastern'],
        maxCookMinutes: 60,
      })
      .expect(200);
    expect(response.body).toMatchObject({
      dietaryFlags: ['vegetarian'],
      excludedIngredients: ['peanut'],
      maxCookMinutes: 60,
    });
  });

  it('requires a calorie target before generating a meal plan', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(auth(alice))
      .send({})
      .expect(422);
    expect(response.body.statusCode).toBe(422);
  });

  let planId: string;

  it('generates a 7-day plan that honours preferences and calorie targets', async () => {
    const health = await request(app.getHttpServer())
      .put('/api/v1/me/health-profile')
      .set(auth(alice))
      .send({
        gender: 'female', age: 28, heightCm: 162, weightKg: 58,
        activityLevel: 'moderate', goal: 'maintain',
      })
      .expect(200);
    const target = health.body.targetDailyCalories;

    const response = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(auth(alice))
      .send({ days: 7, mealsPerDay: 3, startDate: '2026-12-01' })
      .expect(201);

    planId = response.body.id;
    expect(response.body).toMatchObject({ days: 7, mealsPerDay: 3, targetDailyCalories: target });
    expect(response.body.dayPlans).toHaveLength(7);
    expect(response.body.dayPlans[6].date).toBe('2026-12-07');
    const recipeIds = response.body.dayPlans.flatMap((d: any) =>
      d.items.map((i: any) => i.recipeId),
    );
    expect(new Set(recipeIds).size).toBe(21);
    for (const day of response.body.dayPlans) {
      expect(day.items.map((i: any) => i.slot)).toEqual(['breakfast', 'lunch', 'dinner']);
      expect(day.withinTolerance).toBe(true);
    }
    const chosen = catalogue.filter((r) => recipeIds.includes(r.id));
    expect(chosen.every((r) => r.dietary.vegetarian && !r.ingredients.includes('peanut'))).toBe(true);

    const breakfastCall = mlMock.profileRecommendations.mock.calls.find(([p]) =>
      p.categories?.includes('breakfast'),
    )![0];
    expect(breakfastCall).toMatchObject({
      dietary: ['vegetarian'],
      cuisines: ['middle-eastern'],
      excludedIngredients: ['peanut'],
      maxCookMinutes: 60,
      targetCaloriesPerMeal: Math.round(target * 0.25),
    });
  });

  it('lists, reads and isolates meal plans per user', async () => {
    const list = await request(app.getHttpServer())
      .get('/api/v1/meal-plans')
      .set(auth(alice))
      .expect(200);
    expect(list.body.items).toHaveLength(1);

    await request(app.getHttpServer())
      .get(`/api/v1/meal-plans/${planId}`)
      .set(auth(bob))
      .expect(404);
    await request(app.getHttpServer())
      .get('/api/v1/meal-plans/not-a-uuid')
      .set(auth(alice))
      .expect(400);
  });

  it('replaces one meal with a recipe not already in the plan', async () => {
    const before = await request(app.getHttpServer())
      .get(`/api/v1/meal-plans/${planId}`)
      .set(auth(alice))
      .expect(200);
    const item = before.body.dayPlans[0].items[1];
    const existingIds = before.body.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId));

    const after = await request(app.getHttpServer())
      .post(`/api/v1/meal-plans/${planId}/items/${item.id}/replace`)
      .set(auth(alice))
      .expect(200);
    const replaced = after.body.dayPlans[0].items[1];
    expect(replaced.id).toBe(item.id);
    expect(existingIds).not.toContain(replaced.recipeId);
  });

  it('sets the portions of one meal and scales the day totals (ch.52)', async () => {
    const before = await request(app.getHttpServer())
      .get(`/api/v1/meal-plans/${planId}`)
      .set(auth(alice))
      .expect(200);
    const day = before.body.dayPlans[1];
    const item = day.items[0];
    expect(item.calories).toBeCloseTo(item.caloriesPerServing * item.servings, 1);
    const next = item.servings === 2 ? 1 : 2;
    const after = await request(app.getHttpServer())
      .patch(`/api/v1/meal-plans/${planId}/items/${item.id}`)
      .set(auth(alice))
      .send({ servings: next })
      .expect(200);
    const changed = after.body.dayPlans[1];
    expect(changed.items[0]).toMatchObject({ id: item.id, recipeId: item.recipeId, servings: next });
    expect(changed.items[0].calories).toBeCloseTo(item.caloriesPerServing * next, 1);
    const expectedTotal = day.totalCalories + item.caloriesPerServing * (next - item.servings);
    expect(Math.abs(changed.totalCalories - expectedTotal)).toBeLessThanOrEqual(1);
    for (const bad of [3, 0, 'x', 1.25]) {
      await request(app.getHttpServer())
        .patch(`/api/v1/meal-plans/${planId}/items/${item.id}`)
        .set(auth(alice))
        .send({ servings: bad })
        .expect(400);
    }
    await request(app.getHttpServer())
      .patch(`/api/v1/meal-plans/${planId}/items/${item.id}`)
      .set(auth(bob))
      .send({ servings: 1 })
      .expect(404);
  });

  it('switches from profile to hybrid recommendations after a liked rating', async () => {
    const coldStart = await request(app.getHttpServer())
      .get('/api/v1/recommendations?limit=5')
      .set(auth(bob))
      .expect(200);
    expect(coldStart.body.strategy).toBe('profile');
    expect(coldStart.body.items).toHaveLength(5);

    await request(app.getHttpServer())
      .put('/api/v1/recipes/1004/rating')
      .set(auth(bob))
      .send({ rating: 5 })
      .expect(200);
    await request(app.getHttpServer())
      .put('/api/v1/recipes/99/rating')
      .set(auth(bob))
      .send({ rating: 5 })
      .expect(404);
    await request(app.getHttpServer())
      .put('/api/v1/recipes/-1/rating')
      .set(auth(bob))
      .send({ rating: 5 })
      .expect(400);
    await request(app.getHttpServer())
      .put('/api/v1/recipes/1004/rating')
      .set(auth(bob))
      .send({ rating: 6 })
      .expect(400);

    const personalized = await request(app.getHttpServer())
      .get('/api/v1/recommendations?limit=5')
      .set(auth(bob))
      .expect(200);
    expect(personalized.body.strategy).toBe('hybrid');
    expect(personalized.body.items.map((i: any) => i.id)).not.toContain(1004);
    expect(mlMock.hybridRecommendations).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: bob, seedRecipeIds: [1004], ratedRecipeIds: [1004] }),
    );

    const ratings = await request(app.getHttpServer())
      .get('/api/v1/me/ratings')
      .set(auth(bob))
      .expect(200);
    expect(ratings.body.items).toEqual([
      expect.objectContaining({ recipeId: 1004, rating: 5, recipeName: 'Recipe 1004' }),
    ]);

    // Names come from one batch call; the list still works when the ML service is down.
    mlMock.available = false;
    try {
      const degraded = await request(app.getHttpServer()).get('/api/v1/me/ratings').set(auth(bob)).expect(200);
      expect(degraded.body.items).toEqual([
        expect.objectContaining({ recipeId: 1004, rating: 5, recipeName: null }),
      ]);
    } finally {
      mlMock.available = true;
    }
  });

  it('reads the rating of one recipe by key, not from the latest-200 list (#3)', async () => {
    const before = await request(app.getHttpServer())
      .get('/api/v1/recipes/1005/rating').set(auth(bob)).expect(200);
    expect(before.body).toEqual({ recipeId: 1005, rating: null, updatedAt: null });

    await request(app.getHttpServer())
      .put('/api/v1/recipes/1005/rating').set(auth(bob)).send({ rating: 3 }).expect(200);
    const rated = await request(app.getHttpServer())
      .get('/api/v1/recipes/1005/rating').set(auth(bob)).expect(200);
    expect(rated.body).toEqual(expect.objectContaining({ recipeId: 1005, rating: 3 }));
    expect(typeof rated.body.updatedAt).toBe('string');
    // No catalogue call: the rating still shows while the ML service is down.
    mlMock.available = false;
    try {
      await request(app.getHttpServer())
        .get('/api/v1/recipes/1005/rating').set(auth(bob)).expect(200, rated.body);
    } finally {
      mlMock.available = true;
    }

    await request(app.getHttpServer()).get('/api/v1/recipes/1005/rating').expect(401);
    await request(app.getHttpServer()).get('/api/v1/recipes/-1/rating').set(auth(bob)).expect(400);
    await request(app.getHttpServer())
      .delete('/api/v1/recipes/1005/rating').set(auth(bob)).expect(204);
    await request(app.getHttpServer())
      .get('/api/v1/recipes/1005/rating').set(auth(bob)).expect(200, { recipeId: 1005, rating: null, updatedAt: null });
  });

  it('starts a plan on today of the requested time zone and rejects unknown zones', async () => {
    await saveHealth(bob);
    const expected = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const created = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(auth(bob))
      .send({ days: 1, timeZone: 'Pacific/Kiritimati' })
      .expect(201);
    expect(created.body.startDate).toBe(expected);
    const bad = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(auth(bob))
      .send({ days: 1, timeZone: 'Mars/Base' })
      .expect(400);
    expect(bad.body.error.details[0].field).toBe('timeZone');
  });

  it('takes the calorie target only from body metrics (ch.84)', async () => {
    const guest = asGuest(await newGuest());
    const send = (headers: Record<string, string>, body: object) =>
      request(app.getHttpServer()).post('/api/v1/meal-plans').set(headers).send(body);
    for (const headers of [guest, auth(randomUUID())]) {
      expect((await send(headers, { days: 1 }).expect(422)).body.error.code).toBe('calorie_target_required');
    }
    for (const response of [
      await send(guest, { days: 1, health: HEALTH, targetDailyCalories: 1000 }).expect(400),
      await send(auth(bob), { days: 1, targetDailyCalories: 1000 }).expect(400),
    ]) {
      expect(response.body.error.details).toMatchObject([{ field: 'targetDailyCalories', rules: ['whitelistValidation'] }]);
    }
    const plan = (await send(guest, { days: 1, health: HEALTH }).expect(201)).body;
    expect(plan).toMatchObject({ goal: 'maintain', targetDailyCalories: 2002 });
    expect(plan.nutritionTargets).toMatchObject({ sodiumMaxMg: 2000 });
  });

  const newGuest = async () =>
    (await request(app.getHttpServer()).post('/api/v1/guest/sessions').expect(201)).body.guestToken as string;
  const asGuest = (token: string) => ({ 'X-Guest-Token': token });
  const GUEST_HEALTH = { gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'gain_weight' };

  it('serves stateless recommendations to a guest session (not to anonymous callers)', async () => {
    await request(app.getHttpServer()).post('/api/v1/recommendations/guest').send({}).expect(401);
    const token = await newGuest();
    const response = await request(app.getHttpServer())
      .post('/api/v1/recommendations/guest')
      .set(asGuest(token))
      .send({ dietaryFlags: ['vegetarian'], limit: 4, targetCaloriesPerMeal: 500 })
      .expect(200);
    expect(response.body.strategy).toBe('profile');
    expect(response.body.items).toHaveLength(4);
  });

  it('lets a guest plan, list, read and swap only their own meal plans', async () => {
    const token = await newGuest();
    const other = await newGuest();
    const summary = await request(app.getHttpServer()).get('/api/v1/guest/session').set(asGuest(token)).expect(200);
    expect(summary.body.remainingSeconds).toBeGreaterThan(7 * 24 * 3600 - 60);

    const created = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(asGuest(token))
      .send({ days: 2, health: GUEST_HEALTH, preferences: { excludedIngredients: ['peanut'] } })
      .expect(201);
    expect(created.body.goal).toBe('gain_weight');
    expect(created.body.nutritionTargets).not.toBeNull();
    const plan = db.plans.find((p) => p.id === created.body.id)!;
    expect(plan.userId).toBeUndefined();
    expect(guestRows.get(plan.guestSessionId)!.preferences).toEqual({ excludedIngredients: ['peanut'] });
    // Body metrics are not stored anywhere.
    expect(JSON.stringify([...guestRows.values()])).not.toMatch(/weightKg|heightCm|gender|activityLevel/);
    expect(JSON.stringify(plan)).not.toMatch(/weightKg|heightCm|gender|activityLevel/);

    const list = await request(app.getHttpServer()).get('/api/v1/meal-plans').set(asGuest(token)).expect(200);
    expect(list.body.items.map((p: Row) => p.id)).toEqual([created.body.id]);
    await request(app.getHttpServer()).get(`/api/v1/meal-plans/${created.body.id}`).set(asGuest(other)).expect(404);
    await request(app.getHttpServer()).get(`/api/v1/meal-plans/${created.body.id}`).set(auth(alice)).expect(404);

    const itemId = created.body.dayPlans[0].items[0].id;
    const swapped = await request(app.getHttpServer())
      .post(`/api/v1/meal-plans/${created.body.id}/items/${itemId}/replace`)
      .set(asGuest(token))
      .expect(200);
    const newItem = swapped.body.dayPlans[0].items[0];
    expect(catalogue.find((r) => r.id === newItem.recipeId)!.ingredients).not.toContain('peanut');
  });

  it('swaps a dish with the filters of its own plan, not of the guest\'s latest plan', async () => {
    const token = await newGuest();
    const strict = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(asGuest(token))
      .send({ days: 1, health: GUEST_HEALTH, preferences: { excludedIngredients: ['peanut'], dietaryFlags: ['vegetarian'] } })
      .expect(201);
    expect(db.plans.find((p) => p.id === strict.body.id)!.preferenceFilters).toMatchObject({
      excludedIngredients: ['peanut'], dietary: ['vegetarian'],
    });
    // A second plan without restrictions overwrites the session preferences.
    await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(asGuest(token))
      .send({ days: 1, health: GUEST_HEALTH })
      .expect(201);
    expect(guestRows.get(token.split('.')[0])!.preferences).toEqual({});

    mlMock.profileRecommendations.mockClear();
    const itemId = strict.body.dayPlans[0].items[0].id;
    await request(app.getHttpServer())
      .post(`/api/v1/meal-plans/${strict.body.id}/items/${itemId}/replace`)
      .set(asGuest(token))
      .expect(200);
    for (const [payload] of mlMock.profileRecommendations.mock.calls) {
      expect(payload).toMatchObject({ excludedIngredients: ['peanut'], dietary: ['vegetarian'] });
    }
    expect(mlMock.profileRecommendations).toHaveBeenCalled();
  });

  it('account swaps keep the plan restrictions and add ones added to the profile later', async () => {
    const carol = randomUUID();
    await saveHealth(carol);
    await request(app.getHttpServer())
      .put('/api/v1/me/profile').set(auth(carol))
      .send({ excludedIngredients: ['peanut'], maxCookMinutes: 30 })
      .expect(200);
    const created = await request(app.getHttpServer())
      .post('/api/v1/meal-plans').set(auth(carol))
      .send({ days: 1 })
      .expect(201);
    // The allergy is removed and another one added after the plan was made.
    await request(app.getHttpServer())
      .put('/api/v1/me/profile').set(auth(carol))
      .send({ excludedIngredients: ['shrimp'], maxCookMinutes: null })
      .expect(200);

    mlMock.profileRecommendations.mockClear();
    const itemId = created.body.dayPlans[0].items[0].id;
    await request(app.getHttpServer())
      .post(`/api/v1/meal-plans/${created.body.id}/items/${itemId}/replace`)
      .set(auth(carol))
      .expect(200);
    expect(mlMock.profileRecommendations).toHaveBeenCalled();
    for (const [payload] of mlMock.profileRecommendations.mock.calls) {
      expect(payload).toMatchObject({ excludedIngredients: ['peanut', 'shrimp'], maxCookMinutes: 30 });
    }
  });

  describe('plans stored without preference_filters (ch.70)', () => {
    const dave = randomUUID();
    const accountHeaders = () => auth(dave);

    beforeAll(() => saveHealth(dave));

    it.each(['account', 'guest'])('%s: cannot swap dishes, but can read, change servings and delete', async (kind) => {
      const headers = kind === 'account' ? accountHeaders() : asGuest(await newGuest());
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(headers)
        .send(kind === 'account' ? { days: 1 } : { days: 1, health: HEALTH }).expect(201);
      db.plans.find((p) => p.id === created.body.id)!.preferenceFilters = null;
      const url = `/api/v1/meal-plans/${created.body.id}`;
      const item = created.body.dayPlans[0].items[0];

      mlMock.profileRecommendations.mockClear();
      const refused = await request(app.getHttpServer())
        .post(`${url}/items/${item.id}/replace`).set(headers).send({ recipeId: item.recipeId }).expect(409);
      expect(refused.body.error).toMatchObject({ code: 'meal_plan_filters_missing' });
      expect(mlMock.profileRecommendations).not.toHaveBeenCalled();
      expect(db.items.find((i) => i.id === item.id)!.recipeId).toBe(item.recipeId);

      const servings = item.servings === 2 ? 1 : 2;
      const changed = await request(app.getHttpServer())
        .patch(`${url}/items/${item.id}`).set(headers).send({ servings }).expect(200);
      expect(changed.body.swapAvailable).toBe(false);
      const read = await request(app.getHttpServer()).get(url).set(headers).expect(200);
      expect(read.body.swapAvailable).toBe(false);
      await request(app.getHttpServer()).delete(url).set(headers).expect(204);
    });

    it('a plan made without any restriction stores empty filters and can be swapped', async () => {
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(asGuest(await newGuest()))
        .send({ days: 1, health: HEALTH }).expect(201);
      expect(db.plans.find((p) => p.id === created.body.id)!.preferenceFilters).toMatchObject({ dietary: [] });
      expect(created.body.swapAvailable).toBe(true);
    });
  });

  describe('rules for health input (ch.84)', () => {
    const heidi = randomUUID();
    // Energy use 1196 kcal/day (sedentary 1.40, ch.86), below the 1200 kcal minimum.
    const small = {
      gender: 'female', age: 45, heightCm: 140, weightKg: 36.5,
      activityLevel: 'sedentary', goal: 'lose_weight_mild',
    };

    it('refuses the input of users, previews and guests and saves nothing', async () => {
      const server = app.getHttpServer();
      const guest = asGuest(await newGuest());
      for (const [health, code] of [
        [small, 'weight_loss_not_possible'],
        [{ ...small, goal: 'maintain', heightCm: 230, weightKg: 30 }, 'unlikely_measurements'],
      ] as const) {
        const responses = [
          await request(server).put('/api/v1/me/health-profile').set(auth(heidi)).send(health),
          await request(server).post('/api/v1/nutrition/calculate').send(health),
          await request(server).post('/api/v1/meal-plans').set(guest).send({ days: 1, health }),
        ];
        expect(responses.map((r) => [r.status, r.body.error?.code])).toEqual(Array(3).fill([422, code]));
      }
      expect(db.health.has(heidi)).toBe(false);
    });

    it('keeps a profile saved under the old rules readable, but does not plan with its goal', async () => {
      const server = app.getHttpServer();
      const saved = await request(server).put('/api/v1/me/health-profile').set(auth(heidi))
        .send({ ...small, goal: 'maintain' }).expect(200);
      expect(saved.body.bodyFatPercentage).toEqual(expect.any(Number));
      Object.assign(db.health.get(heidi)!, { goal: 'lose_weight_mild' }); // as stored before this rule

      const read = await request(server).get('/api/v1/me/health-profile').set(auth(heidi)).expect(200);
      expect(read.body).toMatchObject({ goal: 'lose_weight_mild', weightKg: 36.5 });
      const refused = await request(server).post('/api/v1/meal-plans').set(auth(heidi)).send({ days: 1 }).expect(422);
      expect(refused.body.error).toMatchObject({
        code: 'weight_loss_not_possible', details: { tdeeKcal: 1196, minimumCalories: 1200 },
      });
      await request(server).put('/api/v1/me/health-profile').set(auth(heidi))
        .send({ ...small, goal: 'maintain' }).expect(200);
      await request(server).post('/api/v1/meal-plans').set(auth(heidi)).send({ days: 1 }).expect(201);
    });

    it('returns null for an impossible body fat estimate of a saved profile', async () => {
      const row = db.health.get(heidi)!;
      const before = { ...row };
      Object.assign(row, { gender: 'male', age: 20, heightCm: 230, weightKg: 30 });
      const read = await request(app.getHttpServer()).get('/api/v1/me/health-profile').set(auth(heidi)).expect(200);
      expect(read.body).toMatchObject({ bodyFatPercentage: null, bodyFatCategory: null });
      Object.assign(row, before);
    });
  });

  describe('activity multipliers (ch.86)', () => {
    const ivan = randomUUID();
    // Sedentary: BMR = 600 + 1031.25 - 150 - 161 = 1320.25; TDEE 1.40 -> 1848, before ch.86 1.2 -> 1584.
    const body = { gender: 'female', age: 30, heightCm: 165, weightKg: 60, activityLevel: 'sedentary', goal: 'maintain' };

    it('reads a profile saved with the old multipliers with the new target, without writing to it', async () => {
      const server = app.getHttpServer();
      await request(server).put('/api/v1/me/health-profile').set(auth(ivan)).send(body).expect(200);
      const row = db.health.get(ivan)!;
      Object.assign(row, { tdeeKcal: 1584, targetDailyCalories: 1584 }); // as saved before ch.86
      const stored = { ...row };

      const read = await request(server).get('/api/v1/me/health-profile').set(auth(ivan)).expect(200);
      expect(read.body).toMatchObject({ tdeeKcal: 1848, targetDailyCalories: 1848 });
      const plan = await request(server).post('/api/v1/meal-plans').set(auth(ivan)).send({ days: 1 }).expect(201);
      expect(plan.body.targetDailyCalories).toBe(1848);
      const recs = await request(server).get('/api/v1/recommendations?calorieAware=true').set(auth(ivan)).expect(200);
      expect(recs.body.targetCaloriesPerMeal).toBe(616);
      expect(db.health.get(ivan)).toEqual(stored);
    });
  });

  describe('photos of a meal plan (ch.75)', () => {
    const illustration = {
      url: '/dish-photos/stew.jpg', kind: 'dish_type', title: 'Stew.jpg', author: 'A', license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0', pageUrl: 'https://commons.wikimedia.org/wiki/File:Stew.jpg',
    } as const;

    async function newPlan() {
      const headers = asGuest(await newGuest());
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(headers).send({ days: 1, health: HEALTH }).expect(201);
      return {
        headers,
        url: `/api/v1/meal-plans/${created.body.id}`,
        ids: created.body.dayPlans[0].items.map((i: { recipeId: number }) => i.recipeId) as number[],
      };
    }

    it('asks for each dish once and never returns an illustration next to an own photo', async () => {
      const { headers, url, ids } = await newPlan();
      // Two meals with the same dish: still one request id and one photo.
      const stored = db.items.find((i) => i.recipeId === ids[2] && url.endsWith(i.mealPlanId))!;
      stored.recipeId = ids[0];
      const known = (id: number) => catalogue.find((r) => r.id === id)!;
      mlMock.recipesByIds.mockClear();
      mlMock.recipesByIds.mockResolvedValueOnce([
        { ...known(ids[0]), imageUrl: 'https://img.sndimg.com/x.jpg', illustration },
        { ...known(ids[1]), imageUrl: null, illustration },
      ]);
      const res = await request(app.getHttpServer()).get(`${url}/photos`).set(headers).expect(200);
      expect(mlMock.recipesByIds.mock.calls).toEqual([[[ids[0], ids[1]]]]);
      expect(res.body).toEqual({ cuisineMatches: null, items: [
        { recipeId: ids[0], imageUrl: 'https://img.sndimg.com/x.jpg', illustration: null },
        { recipeId: ids[1], imageUrl: null, illustration },
      ] });
    });

    it('plans, counts and swaps by favourite cuisine (ch.83)', async () => {
      // One dish in five is Middle Eastern, one in five Korean.
      catalogue.forEach((r, i) => { r.cuisines = i % 5 === 0 ? ['middle-eastern'] : i % 5 === 1 ? ['korean'] : []; });
      try {
        const headers = asGuest(await newGuest());
        mlMock.profileRecommendations.mockClear();
        const created = await request(app.getHttpServer()).post('/api/v1/meal-plans').set(headers)
          .send({ days: 2, health: HEALTH, preferences: { cuisines: ['middle_eastern', 'korean'] } })
          .expect(201);
        for (const [payload] of mlMock.profileRecommendations.mock.calls) {
          expect(payload).toMatchObject({ cuisines: ['middle-eastern', 'korean'], perCuisineLimit: 100 });
        }
        const url = `/api/v1/meal-plans/${created.body.id}`;
        const matches = async () =>
          (await request(app.getHttpServer()).get(`${url}/photos`).set(headers).expect(200)).body.cuisineMatches;
        const before = await matches();
        expect(before.cuisines).toEqual([
          { cuisine: 'middle_eastern', dishes: 3 }, { cuisine: 'korean', dishes: 3 },
        ]);
        expect(before.slots).toEqual(['breakfast', 'lunch', 'dinner'].map((slot) => ({ slot, dishes: 2, matching: 2 })));

        const item = created.body.dayPlans[0].items[0];
        const swapped = await request(app.getHttpServer())
          .post(`${url}/items/${item.id}/replace`).set(headers).send({ recipeId: item.recipeId });
        expect(swapped.status).toBeLessThan(300);
        expect(swapped.body.dayPlans[0].items[0].recipeId).not.toBe(item.recipeId);
        expect((await matches()).cuisines).toEqual(before.cuisines);

        // Without cuisines nothing extra is asked for.
        mlMock.profileRecommendations.mockClear();
        await request(app.getHttpServer()).post('/api/v1/meal-plans').set(headers)
          .send({ days: 1, health: HEALTH }).expect(201);
        expect(mlMock.profileRecommendations.mock.calls[0][0].perCuisineLimit).toBeUndefined();
      } finally {
        catalogue.forEach((r) => { delete r.cuisines; });
      }
    });

    it('is only for the owner of the plan', async () => {
      const { url } = await newPlan();
      mlMock.recipesByIds.mockClear();
      await request(app.getHttpServer()).get(`${url}/photos`).expect(401);
      await request(app.getHttpServer()).get(`${url}/photos`).set(asGuest(await newGuest())).expect(404);
      await request(app.getHttpServer()).get(`${url}/photos`).set(auth(randomUUID())).expect(404);
      expect(mlMock.recipesByIds).not.toHaveBeenCalled();
    });

    it('answers 503 while the ML service is down, but the plan itself can be read', async () => {
      const { headers, url } = await newPlan();
      mlMock.available = false;
      try {
        await request(app.getHttpServer()).get(`${url}/photos`).set(headers).expect(503);
        await request(app.getHttpServer()).get(url).set(headers).expect(200);
      } finally {
        mlMock.available = true;
      }
    });
  });
  describe('meal plan list pages (#5)', () => {
    const erin = randomUUID();
    const list = (query = '') =>
      request(app.getHttpServer()).get(`/api/v1/meal-plans${query}`).set(auth(erin));
    /** Newest first: ids[0] is the latest plan. */
    const ids: string[] = [];

    beforeAll(() => {
      for (let i = 0; i < 23; i += 1) {
        const id = randomUUID();
        ids.push(id);
        db.plans.push({
          id, userId: erin, startDate: new Date('2026-12-01T00:00:00.000Z'), days: 1, mealsPerDay: 3,
          targetDailyCalories: 2000, goal: 'custom', strategy: 'slot-greedy', nutritionTargets: null,
          preferenceFilters: null, createdAt: new Date(Date.UTC(2026, 10, 30) - i * 60_000),
        });
      }
    });

    it('reaches every plan, 20 per page by default, and reports the total', async () => {
      const first = await list().expect(200);
      expect(first.body).toMatchObject({ page: 1, limit: 20, total: 23 });
      expect(first.body.items.map((p: Row) => p.id)).toEqual(ids.slice(0, 20));
      const second = await list('?page=2').expect(200);
      expect(second.body).toMatchObject({ page: 2, limit: 20, total: 23 });
      expect(second.body.items.map((p: Row) => p.id)).toEqual(ids.slice(20));
      // A page past the end is empty but still says how many plans there are.
      const past = await list('?page=3').expect(200);
      expect(past.body).toMatchObject({ items: [], page: 3, total: 23 });
    });

    it('accepts a page size, counts only the caller\'s plans and has a stable order', async () => {
      const page = await list('?page=2&limit=5').expect(200);
      expect(page.body).toMatchObject({ page: 2, limit: 5, total: 23 });
      expect(page.body.items.map((p: Row) => p.id)).toEqual(ids.slice(5, 10));
      expect(prismaMock.mealPlan.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { userId: erin }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 5, take: 5,
      }));
      const guest = await request(app.getHttpServer())
        .get('/api/v1/meal-plans').set(asGuest(await newGuest())).expect(200);
      expect(guest.body).toEqual({ items: [], page: 1, limit: 20, total: 0 });
    });

    it.each(['page=0', 'page=1.5', 'page=abc', 'page=10001', 'limit=0', 'limit=101'])(
      'rejects %s', async (query) => {
        await list(`?${query}`).expect(400);
      },
    );
  });

  describe('rating list pages (ch.68)', () => {
    const grace = randomUUID();
    const list = (query = '') =>
      request(app.getHttpServer()).get(`/api/v1/me/ratings${query}`).set(auth(grace));
    const recipeIds = (body: Row) => body.items.map((r: Row) => r.recipeId);
    /** Newest first: 205 ratings, so the last five are past the old 200 limit. */
    const expected = Array.from({ length: 205 }, (_, i) => 5000 + i);

    beforeAll(() => {
      expected.forEach((recipeId, i) => {
        const updatedAt = new Date(Date.UTC(2026, 10, 30) - i * 60_000);
        db.ratings.push({ id: randomUUID(), userId: grace, recipeId, rating: 3, createdAt: updatedAt, updatedAt });
      });
    });

    it('reaches every rating, 20 per page by default, and reports the total', async () => {
      const first = await list().expect(200);
      expect(first.body).toMatchObject({ page: 1, limit: 20, total: 205 });
      expect(recipeIds(first.body)).toEqual(expected.slice(0, 20));
      const last = await list('?page=11').expect(200);
      expect(last.body).toMatchObject({ page: 11, limit: 20, total: 205 });
      expect(recipeIds(last.body)).toEqual(expected.slice(200));
      const past = await list('?page=12').expect(200);
      expect(past.body).toMatchObject({ items: [], page: 12, total: 205 });
    });

    it('accepts a page size, counts only the caller\'s ratings and has a stable order', async () => {
      const page = await list('?page=3&limit=100').expect(200);
      expect(page.body).toMatchObject({ page: 3, limit: 100, total: 205 });
      expect(recipeIds(page.body)).toEqual(expected.slice(200));
      expect(prismaMock.recipeRating.findMany).toHaveBeenLastCalledWith({
        where: { userId: grace }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: 200, take: 100,
      });
      const other = await request(app.getHttpServer())
        .get('/api/v1/me/ratings').set(auth(randomUUID())).expect(200);
      expect(other.body).toEqual({ items: [], page: 1, limit: 20, total: 0 });
    });

    it('still pages when the recommendation service is down', async () => {
      mlMock.available = false;
      try {
        const last = await list('?page=11').expect(200);
        expect(recipeIds(last.body)).toEqual(expected.slice(200));
        expect(last.body.total).toBe(205);
      } finally {
        mlMock.available = true;
      }
    });

    it.each(['page=0', 'page=1.5', 'page=abc', 'page=10001', 'limit=0', 'limit=101'])(
      'rejects %s', async (query) => {
        await list(`?${query}`).expect(400);
      },
    );
  });

  describe('concurrent changes of one meal plan (#6)', () => {
    const frank = randomUUID();
    let plan: Row;
    const itemsOf = (id: string = plan.id) => db.items
      .filter((i) => i.mealPlanId === id)
      .sort((a, b) => a.dayIndex - b.dayIndex || a.position - b.position);
    const swap = (itemId: string, id: string = plan.id) => request(app.getHttpServer())
      .post(`/api/v1/meal-plans/${id}/items/${itemId}/replace`).set(auth(frank));
    const setServings = (itemId: string, body: object, id: string = plan.id) => request(app.getHttpServer())
      .patch(`/api/v1/meal-plans/${id}/items/${itemId}`).set(auth(frank)).send(body);
    let noQueue: jest.SpyInstance | undefined;
    const defaultCandidates = mlMock.profileRecommendations.getMockImplementation()!;
    /** A main dish that the plan does not contain. */
    const freshDish = () => catalogue.find(
      (r) => r.category === 'main_dish' && !itemsOf().some((i) => i.recipeId === r.id))!;
    /**
     * The next two candidate requests are answered together, so both swaps read the same plan.
     * Skips the queue of one process: this is what two Backend processes would do.
     */
    const answerTwoTogether = (candidates?: RecipeSummary[]) => {
      noQueue = jest.spyOn(KeyedQueue.prototype, 'run').mockImplementation((_key, task) => task());
      let release!: () => void;
      const both = new Promise<void>((resolve) => { release = resolve; });
      let waiting = 0;
      for (let i = 0; i < 2; i += 1) {
        mlMock.profileRecommendations.mockImplementationOnce(async (payload) => {
          waiting += 1;
          if (waiting === 2) release();
          await both;
          return candidates ?? defaultCandidates(payload);
        });
      }
    };

    beforeEach(async () => {
      await saveHealth(frank);
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(frank))
        .send({ days: 2 })
        .expect(201);
      plan = created.body;
      mlMock.profileRecommendations.mockClear();
    });

    afterEach(() => {
      // Drops one-time answers that a failed test did not use.
      mlMock.profileRecommendations.mockReset();
      mlMock.profileRecommendations.mockImplementation(defaultCandidates);
      noQueue?.mockRestore();
    });

    it('swaps every dish of a plan when all are requested at once (ch.69)', async () => {
      const before = itemsOf().map((i) => ({ ...i }));
      let running = 0;
      let mostAtOnce = 0;
      mlMock.profileRecommendations.mockImplementation(async (payload) => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return defaultCandidates(payload);
      });
      const responses = await Promise.all(before.map((i) => swap(i.id).send({ recipeId: i.recipeId })));
      expect(responses.map((r) => r.status)).toEqual(before.map(() => 200));
      const after = itemsOf();
      after.forEach((item, i) => expect(item.recipeId).not.toBe(before[i].recipeId));
      expect(new Set(after.map((i) => i.recipeId)).size).toBe(after.length);
      expect(mostAtOnce).toBe(1);
    });

    it('a swap waiting for another one still means the dish the caller asked about (ch.69)', async () => {
      const item = itemsOf()[1];
      mlMock.profileRecommendations.mockImplementation(async (payload) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return defaultCandidates(payload);
      });
      // No recipeId in either request; the second must not swap the result of the first.
      const responses = await Promise.all([swap(item.id), swap(item.id)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('never puts one recipe twice in a plan when two dishes are swapped at once', async () => {
      const [first, second] = [itemsOf()[1], itemsOf()[4]];
      const dish = freshDish();
      answerTwoTogether([dish]);
      const responses = await Promise.all([swap(first.id), swap(second.id)]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      const recipeIds = itemsOf().map((i) => i.recipeId);
      expect(recipeIds).toContain(dish.id);
      expect(new Set(recipeIds).size).toBe(recipeIds.length);
    });

    it('chooses again when another dish of the day changes during the swap', async () => {
      // The same plan under another id, changed one step after the other.
      const controlId = randomUUID();
      db.plans.push({ ...db.plans.find((p) => p.id === plan.id)!, id: controlId });
      const control = itemsOf().map((i) => ({ ...i, id: randomUUID(), mealPlanId: controlId }));
      db.items.push(...control);
      const [other, item] = itemsOf();
      const servings = other.servings === 2 ? 0.5 : 2;
      await setServings(control[0].id, { servings }, controlId).expect(200);
      await swap(control[1].id, controlId).expect(200);

      mlMock.profileRecommendations.mockImplementationOnce(async (payload) => {
        await setServings(other.id, { servings }).expect(200);
        return defaultCandidates(payload);
      });
      await swap(item.id).expect(200);
      const pick = (i: Row) => ({ recipeId: i.recipeId, servings: i.servings });
      expect(itemsOf().map(pick)).toEqual(itemsOf(controlId).map(pick));
    });

    it('swaps a dish once when the same dish is swapped twice at once', async () => {
      const item = itemsOf()[1];
      answerTwoTogether();
      const responses = await Promise.all([swap(item.id), swap(item.id)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(responses.find((r) => r.status === 409)!.body.error).toMatchObject({ code: 'meal_plan_changed' });
      const done = responses.find((r) => r.status === 200)!.body;
      expect(itemsOf()[1].recipeId).toBe(done.dayPlans[0].items[1].recipeId);
    });

    it('does not put servings chosen for one dish on the dish that replaced it', async () => {
      const before = { ...itemsOf()[1] };
      await setServings(before.id, { servings: 0.5, recipeId: before.recipeId }).expect(200);
      await swap(before.id).expect(200);
      const swapped = { ...itemsOf()[1] };
      const servings = swapped.servings === 2 ? 0.5 : 2;
      const stale = await setServings(before.id, { servings, recipeId: before.recipeId }).expect(409);
      expect(stale.body.error).toMatchObject({ code: 'meal_plan_changed' });
      expect(itemsOf()[1]).toMatchObject({ recipeId: swapped.recipeId, servings: swapped.servings });
      await setServings(before.id, { servings, recipeId: 'x' }).expect(400);
    });

    it('does not swap the dish that replaced the one the caller saw (stale tab)', async () => {
      const seen = { ...itemsOf()[1] };
      await swap(seen.id).send({ recipeId: seen.recipeId }).expect(200);
      const swapped = { ...itemsOf()[1] };
      expect(swapped.recipeId).not.toBe(seen.recipeId);
      mlMock.profileRecommendations.mockClear();
      const stale = await swap(seen.id).send({ recipeId: seen.recipeId }).expect(409);
      expect(stale.body.error).toMatchObject({ code: 'meal_plan_changed' });
      expect(itemsOf()[1]).toMatchObject({ recipeId: swapped.recipeId, servings: swapped.servings });
      // Refused before any candidates are fetched.
      expect(mlMock.profileRecommendations).not.toHaveBeenCalled();
      // After reloading, the new dish can be swapped.
      await swap(seen.id).send({ recipeId: swapped.recipeId }).expect(200);
      expect(itemsOf()[1].recipeId).not.toBe(swapped.recipeId);
    });

    it('rejects a swap with an invalid recipeId', async () => {
      const item = { ...itemsOf()[1] };
      await swap(item.id).send({ recipeId: 'x' }).expect(400);
      expect(itemsOf()[1].recipeId).toBe(item.recipeId);
    });

    it('still swaps without recipeId (no body or an empty one)', async () => {
      const first = itemsOf()[1].recipeId;
      await swap(itemsOf()[1].id).expect(200);
      const second = itemsOf()[1].recipeId;
      expect(second).not.toBe(first);
      await swap(itemsOf()[1].id).send({}).expect(200);
      expect(itemsOf()[1].recipeId).not.toBe(second);
    });

    it('answers 404 when the plan is deleted during a swap', async () => {
      mlMock.profileRecommendations.mockImplementationOnce(async (payload) => {
        await request(app.getHttpServer()).delete(`/api/v1/meal-plans/${plan.id}`).set(auth(frank)).expect(204);
        return defaultCandidates(payload);
      });
      const response = await swap(itemsOf()[1].id).expect(404);
      expect(response.body.error).toMatchObject({ code: 'meal_plan_not_found' });
    });

    it('gives up with 409 and leaves the dish alone when the plan keeps changing', async () => {
      const [other, item] = itemsOf().map((i) => ({ ...i }));
      mlMock.profileRecommendations.mockImplementation(async (payload) => {
        const now = itemsOf()[0].servings;
        await setServings(other.id, { servings: now === 2 ? 1 : 2 }).expect(200);
        return defaultCandidates(payload);
      });
      const response = await swap(item.id).expect(409);
      expect(response.body.error).toMatchObject({ code: 'meal_plan_changed' });
      expect(mlMock.profileRecommendations).toHaveBeenCalledTimes(3);
      expect(itemsOf()[1].recipeId).toBe(item.recipeId);
    });
  });

  it('enforces the role boundaries of guests and accounts', async () => {
    const token = await newGuest();
    const denied = await request(app.getHttpServer()).get('/api/v1/me/profile').set(asGuest(token)).expect(403);
    expect(denied.body.error.code).toBe('account_required');
    await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(auth(alice))
      .send({ days: 1, health: GUEST_HEALTH })
      .expect(400);
    await request(app.getHttpServer()).get('/api/v1/guest/session').set(auth(alice)).expect(403);
    await request(app.getHttpServer()).get('/api/v1/meal-plans').set(asGuest('not-a-token')).expect(401);
  });

  it('locks a guest after the 7-day trial (403 guest_expired), but public routes still work', async () => {
    const token = await newGuest();
    const id = token.split('.')[0];
    guestRows.get(id)!.expiresAt = new Date(Date.now() - 1000);
    const locked = await request(app.getHttpServer()).get('/api/v1/meal-plans').set(asGuest(token)).expect(403);
    expect(locked.body.error).toEqual({
      code: 'guest_expired',
      message: 'The 7-day guest trial has ended; register an account to continue.',
    });
    await request(app.getHttpServer()).get('/api/v1/nutrition/goals').set(asGuest(token)).expect(200);
  });

  it('ends a guest session on request and deletes its plans', async () => {
    const token = await newGuest();
    await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(asGuest(token))
      .send({ days: 1, health: GUEST_HEALTH })
      .expect(201);
    await request(app.getHttpServer()).delete('/api/v1/guest/session').set(asGuest(token)).expect(204);
    expect(db.plans.some((p) => p.guestSessionId === token.split('.')[0])).toBe(false);
    await request(app.getHttpServer()).get('/api/v1/meal-plans').set(asGuest(token)).expect(401);
  });

  it('returns 503 when the recommendation service is unavailable', async () => {
    mlMock.available = false;
    try {
      await request(app.getHttpServer())
        .post('/api/v1/recommendations/guest')
        .set(auth(alice))
        .send({})
        .expect(503);
    } finally {
      mlMock.available = true;
    }
  });

  it('deletes meal plans', async () => {
    await request(app.getHttpServer())
      .delete(`/api/v1/meal-plans/${planId}`)
      .set(auth(alice))
      .expect(204);
    await request(app.getHttpServer())
      .delete(`/api/v1/meal-plans/${planId}`)
      .set(auth(alice))
      .expect(404);
  });

  it('pages recipe search and adds grams to recipe details (ch.47)', async () => {
    const page = await request(app.getHttpServer())
      .get('/api/v1/recipes?q=recipe&limit=2&offset=4')
      .expect(200);
    expect(mlMock.searchRecipes).toHaveBeenLastCalledWith('recipe', 2, 4);
    expect(page.body).toMatchObject({ total: 360, offset: 4, limit: 2 });
    expect(page.body.items.map((r: RecipeSummary) => r.id)).toEqual([1004, 1005]);
    await request(app.getHttpServer()).get('/api/v1/recipes?q=recipe&offset=10001').expect(400);

    // Catalogue rows carry only protein_pdv: grams are not guessed.
    const partial = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(partial.body.nutrition).toBeNull();

    mlMock.getRecipe.mockResolvedValueOnce({
      ...catalogue[0],
      nutritionPdv: { protein_pdv: 91, total_fat_pdv: 53, carbohydrates_pdv: 16, saturated_fat_pdv: 75, sodium_pdv: 38, sugar_pdv: 39 },
      description: '',
      steps: ['boil', 'serve'],
    });
    const full = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(full.body.steps).toEqual(['boil', 'serve']);
    expect(full.body.nutrition).toEqual({
      source: 'pdv_estimate',
      proteinG: 45.5, fatG: 34.5, carbohydrateG: 48, saturatedFatG: 15, sodiumMg: 912,
      fiberG: null, sugarG: null, cholesterolMg: null,
    });
    expect(full.body).toMatchObject({ servings: null, imageUrl: null, yieldText: null });

    // Published grams (ML enrichment) win over the %DV estimate.
    mlMock.getRecipe.mockResolvedValueOnce({
      ...catalogue[0],
      nutritionPdv: { protein_pdv: 91, total_fat_pdv: 53, carbohydrates_pdv: 16, saturated_fat_pdv: 75, sodium_pdv: 38 },
      nutrition: {
        calories: 512.3, proteinG: 46.04, fatG: 34.21, carbohydrateG: 47.66, saturatedFatG: 15.1,
        fiberG: 3.25, sugarG: 9.0, sodiumMg: 903.4, cholesterolMg: 120.0, source: 'foodcom_grams',
      },
      servings: 4,
      imageUrl: 'https://img.sndimg.com/x.jpg',
      yieldText: '4 bowls',
      description: '',
      steps: [],
    });
    const grams = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(grams.body.nutrition).toEqual({
      source: 'foodcom_grams',
      proteinG: 46, fatG: 34.2, carbohydrateG: 47.7, saturatedFatG: 15.1, sodiumMg: 903,
      fiberG: 3.3, sugarG: 9, cholesterolMg: 120,
    });
    expect(grams.body).toMatchObject({ servings: 4, imageUrl: 'https://img.sndimg.com/x.jpg', yieldText: '4 bowls' });
  });

  it('passes on ingredient lines and stand-in photos, with defaults when ML sends none (ch.72, ch.74)', async () => {
    const plain = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(plain.body).toMatchObject({
      illustration: null, ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
    });

    const illustration = {
      url: '/dish-photos/soup.jpg', kind: 'dish_type' as const, title: 'Soup bowl', author: 'A. Author',
      license: 'CC BY 4.0', licenseUrl: 'https://example.org/by', pageUrl: 'https://example.org/soup',
    };
    mlMock.getRecipe.mockResolvedValueOnce({
      ...catalogue[0], description: '', steps: [], illustration,
      ingredientLines: ['1 tablespoon margarine or 1 tablespoon vegetable oil'],
      ingredientLinesMayOmitChoices: true, otherIngredientNames: ['butter'],
    });
    const full = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(full.body).toMatchObject({
      imageUrl: null, illustration,
      ingredientLines: ['1 tablespoon margarine or 1 tablespoon vegetable oil'],
      ingredientLinesMayOmitChoices: true, otherIngredientNames: ['butter'],
    });

    mlMock.searchRecipes.mockResolvedValueOnce({ items: [{ ...catalogue[0], illustration }], total: 1 });
    const found = await request(app.getHttpServer()).get('/api/v1/recipes?q=soup').expect(200);
    expect(found.body.items[0].illustration).toEqual(illustration);
  });

  it('documents the new endpoints in OpenAPI', async () => {
    const response = await request(app.getHttpServer()).get('/docs-json').expect(200);
    for (const path of [
      '/api/v1/me/profile',
      '/api/v1/me/health-profile',
      '/api/v1/recommendations',
      '/api/v1/meal-plans',
      '/api/v1/meal-plans/{id}/items/{itemId}/replace',
      '/api/v1/recipes/{id}/rating',
    ]) {
      expect(response.body.paths).toHaveProperty([path]);
    }
    expect(response.body.paths['/api/v1/meal-plans/{id}/items/{itemId}']).toHaveProperty('patch');
  });
});
