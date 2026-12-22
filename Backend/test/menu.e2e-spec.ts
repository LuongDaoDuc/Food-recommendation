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
import { HiddenRecipesService } from '../src/ml/hidden-recipes.service';
import {
  ESTIMATED_MICRONUTRIENTS,
  EstimatedMicronutrient,
  HybridRecommendationRequest,
  ProfileRecommendationRequest,
  RecipeDetail,
  RecipeSummary,
} from '../src/ml/ml.types';
import { PrismaService } from '../src/prisma/prisma.service';
import { TRANSLATION_DEPS } from '../src/translation/translation.service';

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
      .filter((r) => !payload.onlyRecipeIds || payload.onlyRecipeIds.includes(r.id))
      .filter((r) => !payload.categories || payload.categories.includes(r.category ?? ''))
      .filter((r) => !(payload.dietary ?? []).includes('vegetarian') || r.dietary.vegetarian)
      .filter((r) => !(payload.excludedIngredients ?? []).some((x) => r.ingredients.includes(x)))
      .filter((r) => !payload.maxPotassiumMgPer1000Kcal
        || ((r.estimatedMicronutrients?.perServing.potassium ?? Infinity) * 1000) / r.calories! <= payload.maxPotassiumMgPer1000Kcal)
      .filter((r) => !payload.minFiberGPer1000Kcal || ((r.nutrition?.fiberG ?? 0) * 1000) / r.calories! >= payload.minFiberGPer1000Kcal)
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
  recipesByIngredients: jest.fn(async (_ingredients: string[], _limit: number, _offset: number) => ({
    items: [{ ...catalogue[0], matchedTerms: 1, atHand: ['egg'], toBuy: ['flour'], unlistedIngredients: 0 }],
    total: 1, withAll: 0, unknown: ['rice'],
  })),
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
  marks: [] as Row[],
  notes: [] as Row[],
};

/** A table whose key is (userId, recipeId): saved/blocked recipes and notes (ch.124). */
const perRecipeTable = (table: 'marks' | 'notes') => {
  const matches = (row: Row, where: Row) => row.userId === where.userId
    && (where.recipeId === undefined || (where.recipeId.in ? where.recipeId.in.includes(row.recipeId) : row.recipeId === where.recipeId))
    && (where.kind === undefined || row.kind === where.kind);
  return {
    findUnique: jest.fn(async ({ where }: Row) => db[table].find((row) => matches(row, where.userId_recipeId)) ?? null),
    findMany: jest.fn(async ({ where }: Row) => db[table].filter((row) => matches(row, where))),
    count: jest.fn(async ({ where }: Row) => db[table].filter((row) => matches(row, where)).length),
    upsert: jest.fn(async ({ where, create, update }: Row) => {
      const existing = db[table].find((row) => matches(row, where.userId_recipeId));
      if (existing) return Object.assign(existing, update);
      const row = { createdAt: new Date(), ...create };
      db[table].push(row);
      return row;
    }),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const before = db[table].length;
      db[table] = db[table].filter((row) => !matches(row, where));
      return { count: before - db[table].length };
    }),
  };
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

/** Ch.117: stored recipe translations (key recipe:language:glossary). */
const translationRows = new Map<string, { recipeId: number; language: string; glossary: string; content: unknown; chars: number }>();
/** Ch.117: stands in for DeepL; keeps the number tags and writes "vi " before the text. */
const deeplMock = { translate: jest.fn(async (xml: string[]) => xml.map((x) => `vi ${x}`)), glossary: jest.fn(async () => 'g1') };

/** Ch.131: recipes an administrator hid. */
const hiddenRecipeIds: number[] = [];
/** Ch.134: feedback by plan id (removed with the plan, like ON DELETE CASCADE). */
const feedbackRows = new Map<string, Row>();
/** Ch.136: meal plans per "user:month", and accounts with Premium in force. */
const planUsage = new Map<string, number>();
const premiumUsers = new Set<string>();
/** Ch.166: of these, the ones with the 12-month plan. */
const yearUsers = new Set<string>();
const prismaMock = {
  /** Stands in for the conditional upsert of SubscriptionsService.reservePlan (one statement, so atomic here too). */
  $queryRaw: jest.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
    // Ch.158: GuestSessionService.reservePlan, the conditional update of guest_sessions.plans_made.
    if (sql.join('?').includes('guest_sessions')) {
      const [id, limit] = values as [string, number];
      const row = guestRows.get(id);
      if (!row || (row.plansMade ?? 0) >= limit) return [];
      row.plansMade = (row.plansMade ?? 0) + 1;
      return [{ plans_made: row.plansMade }];
    }
    if (!sql.join('?').includes('plan_usage')) return [];
    const [userId, month, limit] = values as [string, string, number];
    const used = planUsage.get(`${userId}:${month}`) ?? 0;
    if (used >= limit) return [];
    planUsage.set(`${userId}:${month}`, used + 1);
    return [{ used: used + 1 }];
  }),
  $executeRaw: jest.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
    if (sql.join('?').includes('guest_sessions')) {
      const row = guestRows.get(values[0] as string);
      if (!row || !(row.plansMade > 0)) return 0;
      row.plansMade -= 1;
      return 1;
    }
    if (!sql.join('?').includes('plan_usage')) return 0;
    const [userId, month] = values as [string, string];
    const used = planUsage.get(`${userId}:${month}`) ?? 0;
    if (used > 0) planUsage.set(`${userId}:${month}`, used - 1);
    return used > 0 ? 1 : 0;
  }),
  subscription: {
    count: jest.fn(async ({ where }: Row) => ((where.planCode === 'premium_year' ? yearUsers : premiumUsers).has(where.userId) ? 1 : 0)),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async ({ where }: Row) => (premiumUsers.has(where.userId) ? [{
      id: randomUUID(), userId: where.userId, planCode: yearUsers.has(where.userId) ? 'premium_year' : 'premium_month', priceVnd: 49000,
      startsAt: new Date(Date.now() - 86_400_000), endsAt: new Date(Date.now() + 86_400_000), cancelledAt: null, refundedAt: null,
    }] : [])),
  },
  servicePlan: {
    findMany: jest.fn(async () => [{ code: 'premium_month', months: 1, priceVnd: 49000 }, { code: 'premium_year', months: 12, priceVnd: 490000 }]),
  },
  payment: { findMany: jest.fn(async () => [] as unknown[]) },
  sponsorCampaign: { findMany: jest.fn(async () => [] as unknown[]) },
  planUsage: {
    findUnique: jest.fn(async ({ where }: Row) => {
      const { userId, month } = where.userId_month as { userId: string; month: Date };
      const used = planUsage.get(`${userId}:${month.toISOString().slice(0, 10)}`);
      return used === undefined ? null : { used };
    }),
  },
  isDatabaseReady: jest.fn(async () => true),
  hiddenRecipe: { findMany: jest.fn(async () => hiddenRecipeIds.map((recipeId) => ({ recipeId }))) },
  recipeTranslation: {
    findMany: jest.fn(async ({ where }: Row) => [...translationRows.values()].filter((r) =>
      (where.recipeId as { in: number[] }).in.includes(r.recipeId) && r.language === where.language && r.glossary === where.glossary)),
    aggregate: jest.fn(async () => ({ _sum: { chars: [...translationRows.values()].reduce((n, r) => n + r.chars, 0) || null } })),
    upsert: jest.fn(async ({ create }: Row) => {
      const row = create as { recipeId: number; language: string; glossary: string; content: unknown; chars: number };
      translationRows.set(`${row.recipeId}:${row.language}:${row.glossary}`, row);
      return row;
    }),
  },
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
        bloodType: null,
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
      const row = stamp({ conditions: [], ...(existing ?? {}), ...defined(existing ? update : create) }, existing);
      db.health.set(where.userId, row);
      return row;
    }),
  },
  planFeedback: {
    upsert: jest.fn(async ({ where, create, update }: Row) => {
      const existing = feedbackRows.get(where.mealPlanId);
      const row = { ...(existing ?? create), ...(existing ? update : {}), updatedAt: new Date() };
      feedbackRows.set(where.mealPlanId, row);
      return row;
    }),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const row = feedbackRows.get(where.mealPlanId);
      if (!row || row.userId !== where.userId) return { count: 0 };
      feedbackRows.delete(where.mealPlanId);
      return { count: 1 };
    }),
  },
  userRecipeMark: perRecipeTable('marks'),
  userRecipeNote: perRecipeTable('notes'),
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
    findMany: jest.fn(async ({ where, orderBy = [], skip = 0, take }: Row) => {
      const columns = [orderBy].flat().map((o) => Object.keys(o)[0]);
      const rows = db.ratings
        .filter((r) => r.userId === where.userId && (where.rating === undefined || r.rating <= where.rating.lte))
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
      const created = items.create.map((item: Row) => ({ replacedRecipeIds: [], ...item, mealPlanId: row.id }));
      db.items.push(...created);
      return { ...row, items: created };
    }),
    // Newest first, ties by id, then skip/take (what the list asks PostgreSQL for).
    findMany: jest.fn(async ({ where, skip = 0, take, select, include }: Row) =>
      db.plans
        .filter((p) => owns(p, where)
          && (where.startDate === undefined || (p.startDate >= where.startDate.gte && p.startDate <= where.startDate.lte)))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
        .slice(skip, take === undefined ? undefined : skip + take)
        // select.items (ch.107: dishes of the latest plans)
        .map((p) => (select?.items || include?.items ? { ...p, items: db.items.filter((i) => i.mealPlanId === p.id) } : p)),
    ),
    count: jest.fn(async ({ where }: Row) => db.plans.filter((p) => owns(p, where)).length),
    // ch.111: side foods of a day chosen again after a swap.
    update: jest.fn(async ({ where, data }: Row) => {
      const plan = db.plans.find((p) => p.id === where.id);
      Object.assign(plan!, data);
      return plan;
    }),
    updateMany: jest.fn(async ({ where, data }: Row) => {
      const rows = db.plans.filter((p) => p.id === where.id && owns(p, where));
      rows.forEach((row) => Object.assign(row, data));
      return { count: rows.length };
    }),
    // By id, or the owner's newest plan (ch.107: orderBy createdAt desc, id desc).
    findFirst: jest.fn(async ({ where }: Row) => {
      const plan = db.plans
        .filter((p) => (where.id === undefined || p.id === where.id) && owns(p, where))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))[0];
      // Copies, like rows read from a database: later updates must not show in them.
      return plan
        ? {
            ...plan,
            items: db.items.filter((i) => i.mealPlanId === plan.id).map((i) => ({ ...i })),
            feedback: feedbackRows.get(plan.id) ?? null,
          }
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

/**
 * Configuration read by the app. The tests written before ch.111 plan without
 * side foods (their dishes get every calorie); the ch.111 tests switch them on.
 */
const testConfig: Record<string, string> = { PLAN_SIDE_FOODS: '0' };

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
          key === 'JWT_SECRET' ? TEST_JWT_SECRET : (testConfig[key] ?? defaultValue),
        ),
      })
      .overrideProvider(TRANSLATION_DEPS)
      .useValue(deeplMock)
      .compile();
    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  // Ch.136: every test starts the month with no plans made, so the Free limit never depends on the order of tests.
  beforeEach(() => planUsage.clear());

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
        bloodType: 'O',
      })
      .expect(200);
    expect(response.body).toMatchObject({
      bloodType: 'O',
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

  it('shows fibre and sugar per dish and per day, as advice only (ch.98)', async () => {
    const user = randomUUID();
    await saveHealth(user);
    // Published grams for fibre and sugar only: the five planner nutrients stay unknown, so the choice of dishes
    // is the same as without them.
    const saved = catalogue.map((r) => r.nutrition);
    catalogue.forEach((r, i) => {
      (r as any).nutrition = { fiberG: 1 + (i % 4), sugarG: 5 + (i % 9) };
    });
    try {
      const plan = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(user)).send({ days: 2, mealsPerDay: 3, startDate: '2026-12-01' })
        .expect(201);
      const target = plan.body.targetDailyCalories;
      for (const day of plan.body.dayPlans) {
        const byId = (id: number) => catalogue.find((r) => r.id === id) as any;
        const fiber = day.items.reduce((sum: number, i: any) => sum + byId(i.recipeId).nutrition.fiberG * i.servings, 0);
        const sugar = day.items.reduce((sum: number, i: any) => sum + byId(i.recipeId).nutrition.sugarG * i.servings, 0);
        for (const item of day.items) {
          expect(item.fiberG).toBeCloseTo(byId(item.recipeId).nutrition.fiberG * item.servings, 1);
          expect(item.sugarG).toBeCloseTo(byId(item.recipeId).nutrition.sugarG * item.servings, 1);
        }
        expect(day.fiberSugar).toEqual({
          fiberG: Math.round(fiber),
          sugarG: Math.round(sugar),
          sugarPct: Math.round(((sugar * 4) / day.totalCalories) * 1000) / 10,
          fiberMinG: Math.round((14 * target) / 1000),
          sugarMaxG: Math.round((0.1 * target) / 4),
          advice: [
            // ch.99: the fibre advice uses the shown (rounded) minimum, as the plan target does.
            ...(fiber < Math.round((14 * target) / 1000) ? ['more_fiber'] : []),
            ...(sugar > (0.1 * target) / 4 ? ['less_sugar'] : []),
          ],
        });
        // Without the five planner nutrients there is no plan check (fibre alone does not make one).
        expect(day.nutrition).toBeNull();
      }
      // Stored, not looked up again: the plan reads the same after the catalogue loses the grams.
      catalogue.forEach((r, i) => { (r as any).nutrition = saved[i]; });
      const again = await request(app.getHttpServer()).get(`/api/v1/meal-plans/${plan.body.id}`).set(auth(user)).expect(200);
      expect(again.body.dayPlans.map((d: any) => d.fiberSugar)).toEqual(plan.body.dayPlans.map((d: any) => d.fiberSugar));
    } finally {
      catalogue.forEach((r, i) => { (r as any).nutrition = saved[i]; });
    }
  });

  it('checks the day on fibre as a target, sugar staying advice only (ch.99)', async () => {
    const user = randomUUID();
    await saveHealth(user);
    // Full published grams, very little fibre and a lot of sugar: every day is short of fibre.
    const saved = catalogue.map((r) => r.nutrition);
    catalogue.forEach((r) => {
      const kcal = (r.calories as number) ?? 400;
      (r as any).nutrition = {
        calories: kcal, proteinG: (kcal * 0.2) / 4, fatG: (kcal * 0.3) / 9, carbohydrateG: (kcal * 0.5) / 4,
        saturatedFatG: 1, sodiumMg: 100, fiberG: 0.5, sugarG: 60, cholesterolMg: 0,
      };
    });
    try {
      const plan = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(user)).send({ days: 1, mealsPerDay: 3, startDate: '2026-12-01' })
        .expect(201);
      const minimum = Math.round((14 * plan.body.targetDailyCalories) / 1000);
      expect(plan.body.nutritionTargets.fiberMinG).toBe(minimum);
      const [day] = plan.body.dayPlans;
      expect(day.fiberSugar.advice).toEqual(['more_fiber', 'less_sugar']);
      expect(day.nutrition.offTargets).toContainEqual({ nutrient: 'fiber', direction: 'below' });
      expect(day.nutrition.withinTargets).toBe(false);
      // Sugar is never a target.
      expect(day.nutrition.offTargets.map((o: any) => o.nutrient)).not.toContain('sugar');
    } finally {
      catalogue.forEach((r, i) => { (r as any).nutrition = saved[i]; });
    }
  });

  it('gives each dish its nutrition as eaten, adding up to the day (ch.108, for the export)', async () => {
    const user = randomUUID();
    await saveHealth(user);
    const saved = catalogue.map((r) => r.nutrition);
    catalogue.forEach((r) => {
      const kcal = (r.calories as number) ?? 400;
      (r as any).nutrition = {
        calories: kcal, proteinG: (kcal * 0.2) / 4, fatG: (kcal * 0.3) / 9, carbohydrateG: (kcal * 0.5) / 4,
        saturatedFatG: 3, sodiumMg: 400, fiberG: 5, sugarG: 10, cholesterolMg: 0,
      };
    });
    try {
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(user)).send({ days: 1, mealsPerDay: 3, startDate: '2026-12-01' })
        .expect(201);
      const first = created.body.dayPlans[0].items[0];
      const changed = await request(app.getHttpServer())
        .patch(`/api/v1/meal-plans/${created.body.id}/items/${first.id}`).set(auth(user))
        .send({ servings: 1.75, recipeId: first.recipeId }).expect(200);
      const [day] = changed.body.dayPlans;
      expect(day.nutrition).not.toBeNull();
      const sum = (key: string) => day.items.reduce((total: number, i: any) => total + i.nutrition[key], 0);
      for (const key of ['proteinG', 'fatG', 'saturatedFatG', 'carbohydrateG']) {
        expect(Math.abs(sum(key) - day.nutrition[key])).toBeLessThanOrEqual(0.1 * day.items.length + 0.5);
      }
      expect(Math.abs(sum('sodiumMg') - day.nutrition.sodiumMg)).toBeLessThanOrEqual(day.items.length + 1);
      // Servings included: 1.75 portions of the first dish.
      const eaten = day.items.find((i: any) => i.id === first.id);
      expect(eaten.nutrition.proteinG).toBeCloseTo((first.nutrition.proteinG / first.servings) * 1.75, 0);
    } finally {
      catalogue.forEach((r, i) => { (r as any).nutrition = saved[i]; });
    }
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

  it('lists dishes to choose for one meal and swaps in the one picked (ch.121)', async () => {
    const before = await request(app.getHttpServer())
      .get(`/api/v1/meal-plans/${planId}`)
      .set(auth(alice))
      .expect(200);
    const item = before.body.dayPlans[0].items[2];
    const existingIds = before.body.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId));
    const url = `/api/v1/meal-plans/${planId}/items/${item.id}`;

    const list = await request(app.getHttpServer())
      .get(`${url}/choices?recipeId=${item.recipeId}`)
      .set(auth(alice))
      .expect(200);
    expect(list.body).toMatchObject({ itemId: item.id, recipeId: item.recipeId });
    expect(typeof list.body.dayOnTarget).toBe('boolean');
    expect(list.body.choices.length).toBeGreaterThan(0);
    expect(list.body.choices.length).toBeLessThanOrEqual(10);
    for (const choice of list.body.choices) {
      expect(existingIds).not.toContain(choice.recipeId);
      expect(choice.calories).toBeCloseTo(choice.caloriesPerServing * choice.servings, 1);
    }
    // Another user's plan, a stale dish and a bad id.
    await request(app.getHttpServer()).get(`${url}/choices`).set(auth(bob)).expect(404);
    const stale = await request(app.getHttpServer())
      .get(`${url}/choices?recipeId=${item.recipeId + 999999}`)
      .set(auth(alice))
      .expect(409);
    expect(stale.body.error.code).toBe('meal_plan_changed');
    await request(app.getHttpServer()).get(`${url}/choices?recipeId=x`).set(auth(alice)).expect(400);

    // A dish that is not on the list is refused; nothing changes.
    const refused = await request(app.getHttpServer())
      .post(`${url}/replace`)
      .set(auth(alice))
      .send({ recipeId: item.recipeId, chosenRecipeId: existingIds[0] })
      .expect(409);
    expect(refused.body.error.code).toBe('dish_choice_unavailable');

    const pick = list.body.choices[list.body.choices.length - 1];
    const after = await request(app.getHttpServer())
      .post(`${url}/replace`)
      .set(auth(alice))
      .send({ recipeId: item.recipeId, chosenRecipeId: pick.recipeId })
      .expect(200);
    const replaced = after.body.dayPlans[0].items[2];
    expect(replaced).toMatchObject({ id: item.id, recipeId: pick.recipeId, servings: pick.servings });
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
    // 1.25 is allowed since ch.94 (quarter steps); 1.3 is not.
    for (const bad of [3, 0, 'x', 1.3]) {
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

  it('a guest asking for help must give an email; with no e-mail delivery the question is refused (ch.132)', async () => {
    const guest = asGuest(await newGuest());
    const ask = { subject: 'Question', category: 'recipes', message: 'Something to ask', language: 'vi' };
    const missing = await request(app.getHttpServer()).post('/api/v1/support').set(guest).send(ask).expect(400);
    expect(missing.body.error.code).toBe('guest_email_required');
    const bad = await request(app.getHttpServer()).post('/api/v1/support').set(guest).send({ ...ask, email: 'nope' }).expect(400);
    expect(bad.body.error.details.map((d: { field: string }) => d.field)).toEqual(['email']);
    // An answer could never reach the guest: 503 now instead of silence later.
    const off = await request(app.getHttpServer()).post('/api/v1/support').set(guest).send({ ...ask, email: 'g@example.com' }).expect(503);
    expect(off.body.error.code).toBe('email_delivery_unavailable');
  });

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

  it('a new account plan avoids the dishes of the two latest plans; guests plan as before (ch.107)', async () => {
    const send = (headers: Record<string, string>, body: Row) =>
      request(app.getHttpServer()).post('/api/v1/meal-plans').set(headers).send(body).expect(201);
    const ids = (plan: Row): number[] => plan.dayPlans.flatMap((d: Row) => d.items.map((i: Row) => i.recipeId));
    const excludedOf = () => mlMock.profileRecommendations.mock.calls.map(([p]) => p.excludeRecipeIds ?? []);
    const avoided = (plan: Row) => excludedOf().some((excluded) => ids(plan).every((id) => excluded.includes(id)));
    const shared = (a: Row, b: Row) => ids(a).filter((id) => ids(b).includes(id));
    const older = (planId: string, secondsAgo: number) => {
      db.plans.find((p) => p.id === planId)!.createdAt = new Date(Date.now() - secondsAgo * 1000);
    };

    const user = randomUUID();
    await saveHealth(user);
    const body = { days: 3, mealsPerDay: 3, startDate: '2026-12-01' };
    const next = async (secondsAgo: number[], plans: Row[]) => {
      plans.forEach((plan, k) => older(plan.id, secondsAgo[k]));
      mlMock.profileRecommendations.mockClear();
      return (await send(auth(user), body)).body;
    };
    const first = (await send(auth(user), body)).body;
    const second = await next([300], [first]);
    expect(shared(second, first)).toEqual([]);
    expect(avoided(first)).toBe(true);

    const third = await next([300, 200], [first, second]);
    expect(shared(third, first)).toEqual([]);
    expect(shared(third, second)).toEqual([]);
    expect(avoided(first) && avoided(second)).toBe(true);

    // Only the two latest plans count: the fourth plan may use the dishes of the first again.
    const fourth = await next([300, 200, 100], [first, second, third]);
    expect(shared(fourth, second)).toEqual([]);
    expect(shared(fourth, third)).toEqual([]);
    expect(avoided(first)).toBe(false);

    // A guest's second plan is planned as before (user choice): same candidates, same dishes.
    const guest = asGuest(await newGuest());
    const guestFirst = (await send(guest, { days: 1, health: GUEST_HEALTH })).body;
    older(guestFirst.id, 60);
    mlMock.profileRecommendations.mockClear();
    const guestSecond = (await send(guest, { days: 1, health: GUEST_HEALTH })).body;
    expect(excludedOf().every((excluded) => excluded.length === 0)).toBe(true);
    expect(ids(guestSecond)).toEqual(ids(guestFirst));
  });

  it('lets a guest plan, list, read and swap only their own meal plans', async () => {
    const token = await newGuest();
    const other = await newGuest();
    const summary = await request(app.getHttpServer()).get('/api/v1/guest/session').set(asGuest(token)).expect(200);
    // 3-day trial since ch.93 (7 before).
    expect(summary.body.remainingSeconds).toBeGreaterThan(3 * 24 * 3600 - 60);
    expect(summary.body.remainingSeconds).toBeLessThanOrEqual(3 * 24 * 3600);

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

  it('a new plan asks ML for micronutrient-rich candidates, a swap does not (ch.110)', async () => {
    const erin = randomUUID();
    await saveHealth(erin);
    mlMock.profileRecommendations.mockClear();
    const created = await request(app.getHttpServer())
      .post('/api/v1/meal-plans').set(auth(erin))
      .send({ days: 1 })
      .expect(201);
    expect(mlMock.profileRecommendations).toHaveBeenCalled();
    for (const [payload] of mlMock.profileRecommendations.mock.calls) {
      expect(payload.micronutrientRich?.limit).toBe(100);
      expect(Object.keys(payload.micronutrientRich?.needs ?? {}).sort()).toEqual(
        [...ESTIMATED_MICRONUTRIENTS].sort());
    }
    mlMock.profileRecommendations.mockClear();
    const itemId = created.body.dayPlans[0].items[0].id;
    await request(app.getHttpServer())
      .post(`/api/v1/meal-plans/${created.body.id}/items/${itemId}/replace`)
      .set(auth(erin))
      .expect(200);
    for (const [payload] of mlMock.profileRecommendations.mock.calls) {
      expect(payload.micronutrientRich).toBeUndefined();
    }
  });

  describe('side foods (ch.111)', () => {
    beforeAll(() => { testConfig.PLAN_SIDE_FOODS = '1'; });
    afterAll(() => { testConfig.PLAN_SIDE_FOODS = '0'; });

    it('plans the dishes for 90 % of the day and fills the rest with side foods', async () => {
      const fay = randomUUID();
      await saveHealth(fay);
      mlMock.profileRecommendations.mockClear();
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(fay))
        .send({ days: 7 })
        .expect(201);
      const plan = created.body;
      expect(plan.sideFoodShare).toBe(0.1);
      const target = plan.targetDailyCalories;
      // Candidates are asked for the dishes' share of the day.
      const breakfast = mlMock.profileRecommendations.mock.calls.find(([p]) => p.categories?.includes('breakfast'))![0];
      expect(breakfast.targetCaloriesPerMeal).toBe(Math.round(Math.round(target * 0.9) * 0.25));
      const days: Record<string, number> = {};
      for (const day of plan.dayPlans) {
        expect(day.sideFoods.length).toBeGreaterThanOrEqual(1);
        expect(day.sideFoods.length).toBeLessThanOrEqual(2);
        const dishes = day.items.reduce((sum: number, item: any) => sum + item.calories, 0);
        const sides = day.sideFoods.reduce((sum: number, side: any) => sum + side.calories, 0);
        expect(Math.abs(day.totalCalories - (dishes + sides))).toBeLessThanOrEqual(2);
        expect(day.withinTolerance).toBe(true);
        for (const side of day.sideFoods) {
          expect([0.5, 1, 1.5, 2]).toContain(side.portions);
          expect(side.alternatives.length).toBeLessThanOrEqual(2);
          for (const alt of side.alternatives) expect(alt.key).not.toBe(side.key);
          days[side.key] = (days[side.key] ?? 0) + 1;
        }
      }
      expect(Math.max(...Object.values(days))).toBeLessThanOrEqual(2);
      const photos = await request(app.getHttpServer())
        .get(`/api/v1/meal-plans/${plan.id}/photos`).set(auth(fay)).expect(200);
      expect(photos.body.micronutrients[0].sideFoods).toBe(plan.dayPlans[0].sideFoods.length);
    }, 20_000); // slow: the first plans of a run compile and warm the planner

    it('leaves out side foods the plan filters forbid', async () => {
      const gil = randomUUID();
      await request(app.getHttpServer())
        .put('/api/v1/me/profile').set(auth(gil))
        .send({ dietaryFlags: ['vegetarian'], excludedIngredients: ['nuts', 'milk'] })
        .expect(200);
      await saveHealth(gil);
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(gil))
        .send({ days: 7 })
        .expect(201);
      const keys = created.body.dayPlans.flatMap((d: any) => d.sideFoods.map((s: any) => s.key));
      expect(keys.length).toBeGreaterThan(0);
      const forbidden = ['salmon', 'sardines', 'almonds', 'walnuts', 'peanuts', 'cashews', 'hazelnuts',
        'milk_2', 'milk_skim', 'soymilk', 'yogurt_lowfat', 'greek_yogurt', 'mozzarella', 'cottage_cheese'];
      expect(keys.filter((k: string) => forbidden.includes(k))).toEqual([]);
    });

    it('chooses the side foods of the swapped day again and keeps the other days', async () => {
      const hal = randomUUID();
      await saveHealth(hal);
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(hal))
        .send({ days: 3 })
        .expect(201);
      const before = created.body;
      const swapped = await request(app.getHttpServer())
        .post(`/api/v1/meal-plans/${before.id}/items/${before.dayPlans[1].items[0].id}/replace`)
        .set(auth(hal))
        .expect(200);
      const after = swapped.body;
      expect(after.dayPlans[0].sideFoods).toEqual(before.dayPlans[0].sideFoods);
      expect(after.dayPlans[2].sideFoods).toEqual(before.dayPlans[2].sideFoods);
      expect(after.dayPlans[1].sideFoods.length).toBeGreaterThanOrEqual(1);
      expect(after.dayPlans[1].withinTolerance).toBe(true);
    });

    it('swaps one side food on request, keeping the day and the other days (ch.114)', async () => {
      const ivy = randomUUID();
      await saveHealth(ivy);
      const created = await request(app.getHttpServer())
        .post('/api/v1/meal-plans').set(auth(ivy))
        .send({ days: 3 })
        .expect(201);
      const before = created.body;
      const day = before.dayPlans[1];
      const first = day.sideFoods[0];
      const swap = (key: string) => request(app.getHttpServer())
        .post(`/api/v1/meal-plans/${before.id}/side-foods/replace`).set(auth(ivy))
        .send({ dayIndex: 1, key });
      const swapped = await swap(first.key).expect(200);
      const after = swapped.body;
      expect(after.dayPlans[0].sideFoods).toEqual(before.dayPlans[0].sideFoods);
      expect(after.dayPlans[2].sideFoods).toEqual(before.dayPlans[2].sideFoods);
      expect(after.dayPlans[1].items).toEqual(day.items);
      const keys = after.dayPlans[1].sideFoods.map((s: any) => s.key);
      expect(keys).not.toContain(first.key);
      expect(keys).toHaveLength(day.sideFoods.length);
      // the other side food of the day is kept
      for (const other of day.sideFoods.slice(1)) expect(keys).toContain(other.key);
      expect(after.dayPlans[1].withinTolerance).toBe(true);
      expect(after.dayPlans[1].nutrition?.offTargets?.length ?? 0).toBeLessThanOrEqual(day.nutrition?.offTargets?.length ?? 0);
      // A second swap does not bring the first food back.
      const again = await swap(after.dayPlans[1].sideFoods[0].key).expect(200);
      expect(again.body.dayPlans[1].sideFoods.map((s: any) => s.key)).not.toContain(first.key);
      // The food swapped away is no longer there: 409.
      const stale = await swap(first.key).expect(409);
      expect(stale.body.error).toMatchObject({ code: 'meal_plan_changed' });
      await swap('NOT A KEY').expect(400);
      // Someone else's plan: not found.
      await request(app.getHttpServer())
        .post(`/api/v1/meal-plans/${before.id}/side-foods/replace`).set(auth(randomUUID()))
        .send({ dayIndex: 1, key: keys[0] })
        .expect(404);
    });

    it('shows plans made before side foods as before', async () => {
      const list = await request(app.getHttpServer()).get(`/api/v1/meal-plans/${planId}`).set(auth(alice)).expect(200);
      expect(list.body.sideFoodShare).toBeNull();
      for (const day of list.body.dayPlans) expect(day.sideFoods).toEqual([]);
    });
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
      // ch.102: one dish has a trusted estimate; it is eaten twice in the day.
      const perServing = Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) => [key, 1.5])) as Record<
        EstimatedMicronutrient, number | null>;
      perServing.vitaminD = null;
      mlMock.recipesByIds.mockResolvedValueOnce([
        { ...known(ids[0]), imageUrl: 'https://img.sndimg.com/x.jpg', illustration,
          estimatedMicronutrients: { source: 'usda_fdc_estimate', perServing } },
        { ...known(ids[1]), imageUrl: null, illustration, estimatedMicronutrients: null },
      ]);
      const res = await request(app.getHttpServer()).get(`${url}/photos`).set(headers).expect(200);
      expect(mlMock.recipesByIds.mock.calls).toEqual([[[ids[0], ids[1]], { includeMicronutrients: true }]]);
      const servings = db.items.filter((i) => url.endsWith(i.mealPlanId) && i.recipeId === ids[0])
        .reduce((sum, i) => sum + i.servings, 0);
      expect(res.body).toEqual({
        cuisineMatches: null,
        bloodTypeFoods: null,
        limitedFoods: null,
        // ch.112: needs come from the goals stored with the side foods; this plan has none.
        micronutrientNeeds: null,
        items: [
          { recipeId: ids[0], imageUrl: 'https://img.sndimg.com/x.jpg', illustration: null },
          { recipeId: ids[1], imageUrl: null, illustration },
        ],
        micronutrients: [{
          dayIndex: 0,
          dishes: 3,
          dishesWithEstimate: 2,
          sideFoods: 0, potassium: null,
          estimatedFromDishesWithEstimate: Object.fromEntries(ESTIMATED_MICRONUTRIENTS.map((key) =>
            [key, key === 'vitaminD' ? 0 : Math.round(1.5 * servings * 100) / 100])),
        }],
      });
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

    it('prefers the foods of the chosen blood type list, off by default (ch.122)', async () => {
      const plain = catalogue.map((r) => r.ingredients);
      catalogue.forEach((r, i) => { r.ingredients = i % 2 === 0 ? ['potatoes'] : ['tofu', 'broccoli']; });
      try {
        const plan = async (preferences: object) => {
          const headers = asGuest(await newGuest());
          mlMock.profileRecommendations.mockClear();
          const created = await request(app.getHttpServer()).post('/api/v1/meal-plans').set(headers)
            .send({ days: 2, health: HEALTH, preferences }).expect(201);
          // The blood type stays in the Backend.
          expect(JSON.stringify(mlMock.profileRecommendations.mock.calls)).not.toContain('bloodType');
          const photos = await request(app.getHttpServer())
            .get(`/api/v1/meal-plans/${created.body.id}/photos`).set(headers).expect(200);
          return { body: created.body, foods: photos.body.bloodTypeFoods };
        };
        const off = await plan({});
        expect(off.foods).toBeNull();
        const on = await plan({ bloodType: 'A' });
        expect(on.foods.bloodType).toBe('A');
        const liked = (body: typeof on.body) => body.dayPlans.flatMap((d: { items: Array<{ recipeId: number }> }) => d.items)
          .filter((i: { recipeId: number }) => catalogue.find((r) => r.id === i.recipeId)!.ingredients.includes('tofu')).length;
        expect(liked(on.body)).toBeGreaterThan(liked(off.body));
        expect(on.foods.items).toContainEqual(expect.objectContaining({ recommended: ['Tofu', 'Broccoli'], avoid: [] }));
        // The test catalogue has no nutrient grams: calories are the target to compare.
        const onTarget = (body: typeof on.body) => body.dayPlans.map((d: { withinTolerance: boolean }) => d.withinTolerance);
        expect(onTarget(on.body)).toEqual(onTarget(off.body));
        await request(app.getHttpServer()).post('/api/v1/meal-plans').set(asGuest(await newGuest()))
          .send({ days: 1, health: HEALTH, preferences: { bloodType: 'C' } }).expect(400);
      } finally {
        catalogue.forEach((r, i) => { r.ingredients = plain[i]; });
      }
    });

    it('plans for the health conditions of a guest and of an account (ch.122)', async () => {
      const server = () => request(app.getHttpServer());
      const headers = asGuest(await newGuest());
      mlMock.profileRecommendations.mockClear();
      const conditions = ['lactose_intolerance', 'hypertension', 'high_blood_lipids'];
      const guest = await server().post('/api/v1/meal-plans').set(headers)
        .send({ days: 1, health: { ...HEALTH, conditions }, preferences: { excludedIngredients: ['egg'] } }).expect(201);
      expect(guest.body.healthConditions).toEqual(['hypertension', 'high_blood_lipids', 'lactose_intolerance']);
      expect(guest.body.nutritionTargets.sodiumMaxMg).toBe(1500);
      const sent = JSON.stringify(mlMock.profileRecommendations.mock.calls);
      expect(sent).toContain('["egg","dairy"]');
      // Health data stays in the Backend.
      expect(sent).not.toContain('hypertension');
      const again = await server().get(`/api/v1/meal-plans/${guest.body.id}`).set(headers).expect(200);
      expect(again.body.healthConditions).toEqual(guest.body.healthConditions);
      await server().post('/api/v1/nutrition/calculate').send({ ...HEALTH, conditions: ['flu'] }).expect(400);

      const user = auth('00000000-0000-4000-8000-0000000c0122');
      const put = (body: object) => server().put('/api/v1/me/health-profile').set(user).send(body).expect(200);
      expect((await put({ ...HEALTH, conditions: ['gout', 'hypertension'] })).body)
        .toMatchObject({ conditions: ['hypertension', 'gout'], macroTargets: { sodiumMaxMg: 1500 } });
      // An older client that does not send the list keeps it; an empty list clears it.
      expect((await put(HEALTH)).body.conditions).toEqual(['hypertension', 'gout']);
      const plan = await server().post('/api/v1/meal-plans').set(user).send({ days: 1 }).expect(201);
      expect(plan.body.healthConditions).toEqual(['hypertension', 'gout']);
      // Ch.127: what to limit is named under the dishes; without a condition that limits foods there is no list.
      const photos = await server().get(`/api/v1/meal-plans/${plan.body.id}/photos`).set(user).expect(200);
      expect(Array.isArray(photos.body.limitedFoods)).toBe(true);
      const bones = await server().post('/api/v1/meal-plans').set(headers)
        .send({ days: 1, health: { ...HEALTH, conditions: ['osteoporosis'] }, preferences: {} }).expect(201);
      const plain = await server().get(`/api/v1/meal-plans/${bones.body.id}/photos`).set(headers).expect(200);
      expect(plain.body.limitedFoods).toBeNull();
      mlMock.profileRecommendations.mockClear();
      // Ch.158: a guest session makes 2 plans, so the third case uses another one.
      const stones = await server().post('/api/v1/meal-plans').set(asGuest(await newGuest()))
        .send({ days: 1, health: { ...HEALTH, conditions: ['kidney_stones', 'calcium_oxalate_stones'] }, preferences: {} }).expect(201);
      expect(stones.body.healthConditions).toEqual(['kidney_stones', 'calcium_oxalate_stones']);
      expect(JSON.stringify(mlMock.profileRecommendations.mock.calls)).toContain('"spinach","rhubarb","sorrel","swiss chard","nuts","wheat bran"');
      expect((await put({ ...HEALTH, conditions: [] })).body).toMatchObject({ conditions: [], macroTargets: { sodiumMaxMg: 2000 } });
    });

    it('sets protein by the stage of kidney disease, and makes no plan with dialysis (ch.128)', async () => {
      const server = () => request(app.getHttpServer());
      const headers = asGuest(await newGuest());
      const protein = async (...conditions: string[]) => (await server().post('/api/v1/nutrition/calculate')
        .send({ ...HEALTH, conditions }).expect(200)).body.macroTargets.proteinG;
      expect(await protein('chronic_kidney_disease', 'ckd_stage_3_5')).toEqual({
        min: expect.closeTo(0.7 * HEALTH.weightKg, -0.5), max: expect.closeTo(0.8 * HEALTH.weightKg, -0.5),
      });
      expect((await protein('chronic_kidney_disease')).max).toBeLessThanOrEqual(Math.round(1.3 * HEALTH.weightKg));
      mlMock.profileRecommendations.mockClear();
      const told = await server().post('/api/v1/meal-plans').set(headers).send({
        days: 1, preferences: {},
        health: { ...HEALTH, conditions: ['chronic_kidney_disease', 'ckd_limit_potassium', 'ckd_limit_phosphorus'] },
      }).expect(201);
      expect(told.body.healthConditions).toEqual(['chronic_kidney_disease', 'ckd_limit_potassium', 'ckd_limit_phosphorus']);
      const calls = mlMock.profileRecommendations.mock.calls.map(([payload]: any[]) => payload);
      expect(calls[0].excludedIngredients).toEqual(['dairy', 'nuts']);
      expect(calls[0].micronutrientRich?.needs).not.toHaveProperty('potassium');
      mlMock.profileRecommendations.mockClear();
      const plans = db.plans.length;
      const refused = await server().post('/api/v1/meal-plans').set(headers)
        .send({ days: 1, health: { ...HEALTH, conditions: ['chronic_kidney_disease', 'ckd_dialysis'] }, preferences: {} }).expect(422);
      expect(refused.body.error.code).toBe('dialysis_needs_dietitian');
      expect(mlMock.profileRecommendations).not.toHaveBeenCalled();
      expect(db.plans).toHaveLength(plans);
    });

    it('keeps the days within the potassium a doctor allowed (ch.129)', async () => {
      const server = () => request(app.getHttpServer());
      const conditions = ['chronic_kidney_disease', 'ckd_limit_potassium'];
      // A third of the dishes has little potassium, a third a lot, a third no figure.
      catalogue.forEach((r, i) => {
        const block = Math.floor(i / 6) % 3;
        if (block < 2) {
          r.estimatedMicronutrients = { source: 'usda_fdc_estimate', perServing: { potassium: r.calories! * (block === 0 ? 0.7 : 4) } } as any;
        }
      });
      try {
        const headers = asGuest(await newGuest());
        const create = (health: object) => server().post('/api/v1/meal-plans').set(headers)
          .send({ days: 2, preferences: {}, health: { ...HEALTH, conditions, ...health } });
        await create({ potassiumLimitMg: 900 }).expect(400);
        await create({ potassiumLimitMg: 5001 }).expect(400);
        const plan = (await create({ potassiumLimitMg: 2000 }).expect(201)).body;
        expect(plan.potassiumLimitMg).toBe(2000);
        const days = async () => (await server().get(`/api/v1/meal-plans/${plan.id}/photos`).set(headers).expect(200))
          .body.micronutrients.map((day: any) => day.potassium);
        const made = await days();
        expect(made).toHaveLength(2);
        for (const day of made) expect(day).toMatchObject({ limitMg: 2000, dishesWithoutFigure: 0, status: 'within' });
        // A swapped dish keeps the limit.
        await server().post(`/api/v1/meal-plans/${plan.id}/items/${plan.dayPlans[0].items[1].id}/replace`).set(headers).send({}).expect(200);
        expect((await days())[0].status).toBe('within');
        // Without an amount nothing is compared.
        const told = (await create({}).expect(201)).body;
        expect(told.potassiumLimitMg).toBeNull();
        const photos = await server().get(`/api/v1/meal-plans/${told.id}/photos`).set(headers).expect(200);
        expect(photos.body.micronutrients[0].potassium).toBeNull();

        const user = auth('00000000-0000-4000-8000-0000000c0129');
        const put = async (body: object) => (await server().put('/api/v1/me/health-profile').set(user).send({ ...HEALTH, ...body }).expect(200)).body;
        expect((await put({ conditions, potassiumLimitMg: 2500 })).potassiumLimitMg).toBe(2500);
        // An older client that does not send it keeps it; null, or no advice to eat less, clears it.
        expect((await put({ conditions })).potassiumLimitMg).toBe(2500);
        expect((await put({ conditions, potassiumLimitMg: null })).potassiumLimitMg).toBeNull();
        await put({ conditions, potassiumLimitMg: 2500 });
        expect((await put({ conditions: ['chronic_kidney_disease'] })).potassiumLimitMg).toBeNull();
        expect((await put({ conditions })).potassiumLimitMg).toBeNull();
      } finally {
        catalogue.forEach((r) => { delete r.estimatedMicronutrients; });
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
      // Since ch.121b a swap that takes a day off target is not made: the dish offered to both
      // swaps has the calories of the first dish, so it keeps either day within ±5 %.
      const dish = catalogue
        .filter((r) => r.category === 'main_dish' && !itemsOf().some((i) => i.recipeId === r.id))
        .sort((a, b) => Math.abs((a.calories ?? 0) - (first.calories ?? 0) * first.servings)
          - Math.abs((b.calories ?? 0) - (first.calories ?? 0) * first.servings))[0];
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

    it('takes quarter servings and leaves other dishes alone without adjustOthers (ch.94)', async () => {
      const [first, ...rest] = itemsOf();
      const before = rest.map((i) => i.servings);
      await setServings(first.id, { servings: 1.75, recipeId: first.recipeId }).expect(200);
      expect(itemsOf()[0].servings).toBe(1.75);
      expect(itemsOf().slice(1).map((i) => i.servings)).toEqual(before);
      for (const servings of [0, 0.3, 2.25, '1']) {
        const refused = await setServings(first.id, { servings }).expect(400);
        expect(refused.body.error.code).toBe('validation_failed');
      }
      await setServings(first.id, { servings: 1, adjustOthers: 'yes' }).expect(400);
    });

    it('adjusts the other dishes of the same day only, with adjustOthers (ch.94)', async () => {
      const items = itemsOf().map((i) => ({ ...i }));
      const first = items[0];
      const dayOf = (dayIndex: number) => itemsOf().filter((i) => i.dayIndex === dayIndex);
      const otherDay = dayOf(1).map((i) => i.servings);
      const response = await setServings(first.id, { servings: 2, recipeId: first.recipeId, adjustOthers: true })
        .expect(200);
      expect(itemsOf()[0].servings).toBe(2);
      // Day 2 is untouched.
      expect(dayOf(1).map((i) => i.servings)).toEqual(otherDay);
      const day = response.body.dayPlans[0];
      const unadjusted = items.filter((i) => i.dayIndex === 0)
        .reduce((sum, i) => sum + (i.calories ?? 0) * (i.id === first.id ? 2 : i.servings), 0);
      // Closer to the target than doubling the dish alone would leave it, if that was off target.
      expect(Math.abs(day.totalCalories - day.targetCalories))
        .toBeLessThanOrEqual(Math.abs(unadjusted - day.targetCalories) + 1);
      for (const item of day.items) expect([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]).toContain(item.servings);
    });

    it('does not bring back a dish swapped away from the same meal (A -> B -> A, ch.108)', async () => {
      const a = { ...itemsOf()[1] };
      await swap(a.id).send({ recipeId: a.recipeId }).expect(200);
      const b = { ...itemsOf()[1] };
      expect(b.replacedRecipeIds).toEqual([a.recipeId]);
      mlMock.profileRecommendations.mockClear();
      // Even when the recommendation service offers A again, the swap leaves it out.
      mlMock.profileRecommendations.mockImplementation(async (payload) => [
        catalogue.find((r) => r.id === a.recipeId)!, ...await defaultCandidates(payload),
      ]);
      await swap(b.id).send({ recipeId: b.recipeId }).expect(200);
      const c = itemsOf()[1];
      expect([a.recipeId, b.recipeId]).not.toContain(c.recipeId);
      expect(c.replacedRecipeIds).toEqual([a.recipeId, b.recipeId]);
      expect(mlMock.profileRecommendations.mock.calls[0][0].excludeRecipeIds).toEqual(
        expect.arrayContaining([a.recipeId, b.recipeId]),
      );
    });

    it('brings a dish swapped away back only when nothing else fits, and starts the history over (ch.108)', async () => {
      const a = { ...itemsOf()[1] };
      await swap(a.id).send({ recipeId: a.recipeId }).expect(200);
      const b = { ...itemsOf()[1] };
      // Only A is offered.
      mlMock.profileRecommendations.mockImplementation(async () => [catalogue.find((r) => r.id === a.recipeId)!]);
      await swap(b.id).send({ recipeId: b.recipeId }).expect(200);
      expect(itemsOf()[1]).toMatchObject({ recipeId: a.recipeId, replacedRecipeIds: [b.recipeId] });
    });

    it('refuses a swap that would take a day on target off it when no dish keeps it (ch.121b)', async () => {
      const view = (await request(app.getHttpServer()).get(`/api/v1/meal-plans/${plan.id}`).set(auth(frank)).expect(200)).body;
      // On target as the page says it: within ±5 % and no target missed (these dishes lack nutrients).
      const day = view.dayPlans.find((d: Row) => d.withinTolerance && d.nutrition?.withinTargets !== false);
      expect(day).toBeDefined();
      const item = day.items[0];
      // Only a dish far too large for the day is offered.
      const huge = { ...catalogue.find((r) => r.category === item.category)!, id: 999001, name: 'Huge Feast', calories: 6000 };
      mlMock.profileRecommendations.mockImplementation(async () => [huge]);
      const refused = await swap(item.id).send({ recipeId: item.recipeId }).expect(422);
      expect(refused.body.error.code).toBe('no_dish_keeps_targets');
      const after = (await request(app.getHttpServer()).get(`/api/v1/meal-plans/${plan.id}`).set(auth(frank)).expect(200)).body;
      expect(after.dayPlans.find((d: Row) => d.dayIndex === day.dayIndex)).toEqual(day);
    });

    it('keeps the suggested servings through changes, resets them on a swap, and reads null as current (ch.108)', async () => {
      const get = () => request(app.getHttpServer()).get(`/api/v1/meal-plans/${plan.id}`).set(auth(frank)).expect(200);
      const apiItem = async (id: string) =>
        (await get()).body.dayPlans.flatMap((d: Row) => d.items).find((i: Row) => i.id === id);
      // A new plan suggests the servings it chose.
      for (const item of itemsOf()) expect(item.suggestedServings).toBe(item.servings);
      const first = { ...itemsOf()[0] };
      const suggested = first.servings;
      const other = suggested === 2 ? 1 : 2;
      await setServings(first.id, { servings: other, recipeId: first.recipeId, adjustOthers: true }).expect(200);
      expect(await apiItem(first.id)).toMatchObject({ servings: other, suggestedServings: suggested });
      // Back to the suggestion: nothing differs any more.
      await setServings(first.id, { servings: suggested, recipeId: first.recipeId }).expect(200);
      expect(await apiItem(first.id)).toMatchObject({ servings: suggested, suggestedServings: suggested });
      // A swapped dish gets the servings chosen for it as its suggestion.
      const second = { ...itemsOf()[1] };
      await setServings(second.id, { servings: 0.25, recipeId: second.recipeId }).expect(200);
      await swap(second.id).send({ recipeId: second.recipeId }).expect(200);
      const swapped = await apiItem(second.id);
      expect(swapped.recipeId).not.toBe(second.recipeId);
      expect(swapped.suggestedServings).toBe(swapped.servings);
      // Stored before ch.108 (null): the current servings count as suggested.
      itemsOf()[0].suggestedServings = null;
      itemsOf()[0].servings = 1.75;
      expect(await apiItem(first.id)).toMatchObject({ servings: 1.75, suggestedServings: 1.75 });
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

  it('locks a guest after the 3-day trial (403 guest_expired), but public routes still work', async () => {
    const token = await newGuest();
    const id = token.split('.')[0];
    guestRows.get(id)!.expiresAt = new Date(Date.now() - 1000);
    const locked = await request(app.getHttpServer()).get('/api/v1/meal-plans').set(asGuest(token)).expect(403);
    expect(locked.body.error).toEqual({
      code: 'guest_expired',
      message: 'The 3-day guest trial has ended; register an account to continue.',
    });
    await request(app.getHttpServer()).get('/api/v1/nutrition/goals').set(asGuest(token)).expect(200);
  });

  it('limits a guest meal plan to the 3-day trial; accounts keep 1-7 days (ch.93)', async () => {
    const token = await newGuest();
    const before = db.plans.length;
    const tooLong = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(asGuest(token))
      .send({ days: 4, health: GUEST_HEALTH, preferences: { excludedIngredients: ['peanut'] } })
      .expect(400);
    expect(tooLong.body.error).toMatchObject({ code: 'guest_plan_too_long', details: { maxDays: 3 } });
    expect(db.plans.length).toBe(before);
    // Rejected before anything is stored on the session.
    expect(guestRows.get(token.split('.')[0])!.preferences).toEqual({});

    const byDefault = await request(app.getHttpServer())
      .post('/api/v1/meal-plans')
      .set(asGuest(token))
      .send({ health: GUEST_HEALTH })
      .expect(201);
    expect(byDefault.body.days).toBe(3);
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
      estimatedMicronutrients: null,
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

  it('passes on estimated vitamins and minerals, keeping only known nutrients (ch.101)', async () => {
    const amounts = {
      vitaminA: 135, vitaminC: 0.0709, vitaminD: 1.1, vitaminE: 0.87, vitaminB6: 0.0951, folate: 33.4,
      vitaminB12: 0.537, calcium: 118, iron: 1.43, magnesium: 41.2, zinc: 0.949, potassium: 262,
    };
    mlMock.getRecipe.mockResolvedValueOnce({
      ...catalogue[0], description: '', steps: [],
      estimatedMicronutrients: {
        source: 'usda_fdc_estimate',
        perServing: { ...amounts, vitaminD: null, zinc: -1, sodium: 300, iodine: 5 } as never,
      },
    });
    const response = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(response.body.estimatedMicronutrients).toEqual({
      source: 'usda_fdc_estimate', perServing: { ...amounts, vitaminD: null, zinc: null },
    });
    mlMock.getRecipe.mockResolvedValueOnce({
      ...catalogue[0], description: '', steps: [],
      estimatedMicronutrients: { source: 'guess', perServing: amounts } as never,
    });
    const other = await request(app.getHttpServer()).get('/api/v1/recipes/1000').expect(200);
    expect(other.body.estimatedMicronutrients).toBeNull();
  });

  describe('recipe translations (ch.117)', () => {
    afterEach(() => {
      delete testConfig.DEEPL_AUTH_KEY;
      delete testConfig.TRANSLATION_DAILY_CHARS;
      translationRows.clear();
    });

    it('answers unavailable without a DeepL key and never translates', async () => {
      const one = await request(app.getHttpServer()).get('/api/v1/recipes/1000/translation?lang=vi').expect(200);
      expect(one.body).toEqual({ id: 1000, language: 'vi', status: 'unavailable', reason: 'not_configured', content: null });
      const many = await request(app.getHttpServer()).get('/api/v1/recipe-translations?ids=1000,1001').expect(200);
      expect(many.body.items.map((i: { status: string }) => i.status)).toEqual(['unavailable', 'unavailable']);
      expect(deeplMock.translate).not.toHaveBeenCalled();
    });

    it('translates a recipe once, keeps its English source and numbers, and reads it back', async () => {
      testConfig.DEEPL_AUTH_KEY = 'test:fx';
      const first = await request(app.getHttpServer()).get('/api/v1/recipes/1000/translation').expect(200);
      expect(first.body.status).toBe('ready');
      const name = catalogue.find((r) => r.id === 1000)!.name;
      expect(first.body.content.name).toEqual({ en: name, vi: `vi ${name}` });
      const calls = deeplMock.translate.mock.calls.length;
      const again = await request(app.getHttpServer()).get('/api/v1/recipes/1000/translation').expect(200);
      expect(again.body).toEqual(first.body);
      expect(deeplMock.translate.mock.calls.length).toBe(calls);
      expect(translationRows.size).toBe(1);
    });

    it('queues a meal plan\'s dishes and has them ready when asked again', async () => {
      testConfig.DEEPL_AUTH_KEY = 'test:fx';
      const first = await request(app.getHttpServer()).get('/api/v1/recipe-translations?ids=1001,1002,1001').expect(200);
      expect(first.body.items.map((i: { id: number; status: string }) => [i.id, i.status])).toEqual([[1001, 'pending'], [1002, 'pending']]);
      for (let i = 0; i < 50 && translationRows.size < 2; i++) await new Promise((r) => setTimeout(r, 10));
      const later = await request(app.getHttpServer()).get('/api/v1/recipe-translations?ids=1001,1002').expect(200);
      expect(later.body.items.map((i: { status: string }) => i.status)).toEqual(['ready', 'ready']);
    });

    it('rejects bad input and unknown recipes', async () => {
      testConfig.DEEPL_AUTH_KEY = 'test:fx';
      await request(app.getHttpServer()).get('/api/v1/recipes/1000/translation?lang=fr').expect(400);
      await request(app.getHttpServer()).get('/api/v1/recipe-translations?ids=1,x').expect(400);
      await request(app.getHttpServer()).get('/api/v1/recipe-translations').expect(400);
      const tooMany = Array.from({ length: 61 }, (_, i) => i + 1).join(',');
      await request(app.getHttpServer()).get(`/api/v1/recipe-translations?ids=${tooMany}`).expect(400);
      await request(app.getHttpServer()).get('/api/v1/recipes/99999/translation').expect(404);
    });
  });

  describe('my recipes: saved, not suggested, notes (ch.124)', () => {
    const http = () => request(app.getHttpServer());
    const api = '/api/v1/me/recipes';
    const mark = (user: string, id: number, kind: string) =>
      http().put(`${api}/${id}/mark`).set(auth(user)).send({ kind });

    it('gives a recipe one mark at most, saves notes and lists both', async () => {
      const user = randomUUID();
      const [a, b, c] = catalogue;
      expect((await http().get(`${api}/${a.id}`).set(auth(user)).expect(200)).body)
        .toEqual({ recipeId: a.id, mark: null, note: null });
      expect((await mark(user, a.id, 'favourite').expect(200)).body.mark).toBe('favourite');
      expect((await mark(user, a.id, 'blocked').expect(200)).body.mark).toBe('blocked');
      await mark(user, b.id, 'favourite').expect(200);
      await http().put(`${api}/${b.id}/note`).set(auth(user)).send({ note: '  less salt ' }).expect(200);
      const saved = await http().get(`${api}?kind=favourite`).set(auth(user)).expect(200);
      expect(saved.body).toMatchObject({ total: 1, page: 1, items: [{ recipeId: b.id, recipeName: b.name, note: 'less salt' }] });
      const blocked = await http().get(`${api}?kind=blocked`).set(auth(user)).expect(200);
      expect(blocked.body.items.map((i: any) => i.recipeId)).toEqual([a.id]);
      // Low ratings are in the same list, as ratings; nobody else sees any of it.
      await http().put(`/api/v1/recipes/${c.id}/rating`).set(auth(user)).send({ rating: 1 }).expect(200);
      const both = await http().get(`${api}?kind=blocked`).set(auth(user)).expect(200);
      expect(both.body.items.find((i: any) => i.recipeId === c.id)).toMatchObject({ marked: false, rating: 1 });
      expect((await http().get(`${api}?kind=blocked`).set(auth(randomUUID())).expect(200)).body.total).toBe(0);
      await http().delete(`${api}/${a.id}/mark`).set(auth(user)).expect(204);
      await http().delete(`${api}/${a.id}/mark`).set(auth(user)).expect(204);
      await http().delete(`${api}/${b.id}/note`).set(auth(user)).expect(204);
      expect((await http().delete(`${api}/${b.id}/note`).set(auth(user)).expect(404)).body.error.code).toBe('recipe_note_not_found');
      await mark(user, 99999999, 'favourite').expect(404);
      await mark(user, b.id, 'love').expect(400);
      await http().get(api).set(auth(user)).expect(400);
      await http().put(`${api}/${b.id}/note`).set(auth(user)).send({ note: '   ' }).expect(400);
    });

    it('never keeps a recipe both saved and rated 1-2 stars', async () => {
      const user = randomUUID();
      const [a, b] = catalogue;
      await mark(user, a.id, 'favourite').expect(200);
      await http().put(`/api/v1/recipes/${a.id}/rating`).set(auth(user)).send({ rating: 2 }).expect(200);
      expect((await http().get(`${api}/${a.id}`).set(auth(user)).expect(200)).body.mark).toBeNull();
      expect((await mark(user, a.id, 'favourite').expect(409)).body.error.code).toBe('recipe_rated_low');
      await http().put(`/api/v1/recipes/${b.id}/rating`).set(auth(user)).send({ rating: 5 }).expect(200);
      await mark(user, b.id, 'favourite').expect(200);
    });

    it('leaves blocked recipes and their copies out of recommendations, new plans, swaps and choices', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const first = (await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 1 }).expect(201)).body;
      const item = first.dayPlans[0].items[1];
      const other = first.dayPlans[0].items[2];
      await mark(user, item.recipeId, 'blocked').expect(200);
      // The stored plan keeps the dish until the person swaps it.
      const same = (await http().get(`/api/v1/meal-plans/${first.id}`).set(auth(user)).expect(200)).body;
      expect(same.dayPlans[0].items[1].recipeId).toBe(item.recipeId);
      const recommended = (await http().get('/api/v1/recommendations?limit=50').set(auth(user)).expect(200)).body;
      expect(recommended.items.map((r: any) => r.id)).not.toContain(item.recipeId);
      // A copy: another recipe with the blocked name.
      const copy = catalogue.find((r) => r.category === 'main_dish' && r.id !== item.recipeId && r.id !== other.recipeId)!;
      const name = copy.name;
      copy.name = item.recipeName.toUpperCase();
      try {
        const next = (await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 3 }).expect(201)).body;
        const ids = next.dayPlans.flatMap((d: any) => d.items.map((i: any) => i.recipeId));
        expect(ids).not.toContain(item.recipeId);
        expect(ids).not.toContain(copy.id);
        const choices = (await http().get(`/api/v1/meal-plans/${first.id}/items/${other.id}/choices`).set(auth(user)).expect(200)).body;
        expect(choices.choices.map((c: any) => c.recipeId)).not.toContain(copy.id);
        const swapped = (await http().post(`/api/v1/meal-plans/${first.id}/items/${other.id}/replace`).set(auth(user)).expect(200)).body;
        expect([item.recipeId, copy.id]).not.toContain(swapped.dayPlans[0].items[2].recipeId);
      } finally {
        copy.name = name;
      }
    });

    it('is for accounts only', async () => {
      await http().get(`${api}?kind=favourite`).expect(401);
      const guest = await http().post('/api/v1/guest/sessions').expect(201);
      await http().get(`${api}?kind=favourite`).set('X-Guest-Token', guest.body.guestToken).expect(403);
    });
  });

  describe('names, rebuilding, adding a dish, using a plan again (ch.124-125)', () => {
    const http = () => request(app.getHttpServer());
    const makePlan = async (user: string, body: Row = { days: 2 }) =>
      (await http().post('/api/v1/meal-plans').set(auth(user)).send({ startDate: '2026-12-01', ...body }).expect(201)).body;
    const dishes = (plan: any) => plan.dayPlans.flatMap((d: any) => d.items);

    beforeAll(() => { testConfig.PLAN_SIDE_FOODS = '1'; });
    afterAll(() => { testConfig.PLAN_SIDE_FOODS = '0'; });

    it('names a plan and notes on it; a field left out stays', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user, { days: 1 });
      expect([plan.name, plan.note]).toEqual([null, null]);
      const url = `/api/v1/meal-plans/${plan.id}`;
      expect((await http().patch(url).set(auth(user)).send({ name: ' Exam week ', note: 'Cook on Sunday' }).expect(200)).body)
        .toMatchObject({ name: 'Exam week', note: 'Cook on Sunday' });
      expect((await http().patch(url).set(auth(user)).send({ note: '' }).expect(200)).body)
        .toMatchObject({ name: 'Exam week', note: null });
      expect((await http().get('/api/v1/meal-plans').set(auth(user)).expect(200)).body.items[0].name).toBe('Exam week');
      await http().patch(url).set(auth(user)).send({ name: 'x'.repeat(81) }).expect(400);
      await http().patch(url).set(auth(randomUUID())).send({ name: 'mine' }).expect(404);
    });

    it('ch.134: feedback on a plan, only by its owner and only reasons when it did not suit', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user, { days: 1 });
      const url = `/api/v1/meal-plans/${plan.id}/feedback`;
      expect((await http().get(url).set(auth(user)).expect(200)).body).toEqual({ feedback: null });
      expect((await http().put(url).set(auth(user)).send({ satisfied: false, reasons: ['taste', 'repeated'] }).expect(200)).body)
        .toMatchObject({ satisfied: false, reasons: ['repeated', 'taste'] });
      expect((await http().put(url).set(auth(user)).send({ satisfied: true, reasons: ['taste'] }).expect(400)).body.error.code)
        .toBe('feedback_reasons_not_allowed');
      expect((await http().put(url).set(auth(user)).send({ satisfied: false, reasons: ['salty'] }).expect(400)).body.error.code)
        .toBe('validation_failed');
      expect((await http().put(url).set(auth(user)).send({ satisfied: true, reasons: [] }).expect(200)).body)
        .toMatchObject({ satisfied: true, reasons: [] });
      expect((await http().get(url).set(auth(user)).expect(200)).body.feedback).toMatchObject({ satisfied: true });
      await http().get(url).set(auth(randomUUID())).expect(404);
      await http().put(url).set(auth(randomUUID())).send({ satisfied: true, reasons: [] }).expect(404);
      await http().delete(url).set(auth(randomUUID())).expect(404);
      await http().delete(url).set(auth(user)).expect(204);
      expect((await http().get(url).set(auth(user)).expect(200)).body).toEqual({ feedback: null });
      const guest = await http().post('/api/v1/guest/sessions').expect(201);
      await http().get(url).set('X-Guest-Token', guest.body.guestToken).expect(403);
    });

    it('ch.158: a guest session makes 2 plans; a failed one is given back, deleting one is not', async () => {
      const headers = asGuest(await newGuest());
      const body = { days: 1, health: HEALTH, preferences: {} };
      // Refused before anything is made (longer than the trial): not counted.
      await http().post('/api/v1/meal-plans').set(headers).send({ ...body, days: 4 }).expect(400);
      const first = await http().post('/api/v1/meal-plans').set(headers).send(body).expect(201);
      await http().post('/api/v1/meal-plans').set(headers).send(body).expect(201);
      await http().delete(`/api/v1/meal-plans/${first.body.id}`).set(headers).expect(204);
      const refused = await http().post('/api/v1/meal-plans').set(headers).send(body).expect(403);
      expect(refused.body.error).toMatchObject({ code: 'guest_plan_limit_reached', details: { limit: 2 } });
      // Another session starts again.
      await http().post('/api/v1/meal-plans').set(asGuest(await newGuest())).send(body).expect(201);
    });

    it('ch.136/145: Free makes 4 plans a month (new, rebuilt, reused), a failed plan is given back, Premium is not limited (guests: ch.158 test)', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plans = await http().get('/api/v1/service-plans').expect(200);
      expect(plans.body).toMatchObject({
        freeMonthlyPlans: 4, freeMaxPlanDays: 7, premiumMaxPlanDays: 14, yearMaxPlanDays: 28, freePlansAvoided: 2, premiumPlansAvoided: 5,
        paymentsOpen: false,
      });
      const first = await makePlan(user, { days: 1 });
      await http().post(`/api/v1/meal-plans/${first.id}/reuse`).set(auth(user)).send({ startDate: '2026-12-10' }).expect(201);
      const item = dishes(first)[0];
      await http().post(`/api/v1/meal-plans/${first.id}/rebuild`).set(auth(user))
        .send({ keepItemIds: [item.id] }).expect(200);
      // Refused before anything is made: nothing is counted.
      await http().post(`/api/v1/meal-plans/${first.id}/rebuild`).set(auth(user))
        .send({ keepItemIds: dishes(first).map((d: any) => d.id) }).expect(400);
      // Swapping one dish does not count.
      await http().post(`/api/v1/meal-plans/${first.id}/items/${item.id}/replace`).set(auth(user)).send({}).expect(200);
      let mine = (await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body;
      expect(mine).toMatchObject({ tier: 'free', current: null, usedThisMonth: 3, remaining: 1, freeMonthlyPlans: 4 });
      await makePlan(user, { days: 1 });
      const refused = await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 1 }).expect(403);
      expect(refused.body.error).toMatchObject({ code: 'plan_limit_reached', details: { limit: 4 } });
      await http().post(`/api/v1/meal-plans/${first.id}/reuse`).set(auth(user)).send({ startDate: '2026-12-11' }).expect(403);
      // Deleting a plan does not give it back.
      await http().delete(`/api/v1/meal-plans/${first.id}`).set(auth(user)).expect(204);
      mine = (await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body;
      expect(mine).toMatchObject({ usedThisMonth: 4, remaining: 0 });
      // Ch.158: Premium never renews, so there is no renewal to stop.
      await http().post('/api/v1/subscription/cancel').set(auth(user)).expect(404);

      premiumUsers.add(user);
      try {
        await makePlan(user, { days: 1 });
        mine = (await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body;
        // Ch.158: a plan made on Premium is not counted.
        expect(mine).toMatchObject({ tier: 'premium', remaining: null, usedThisMonth: 4 });
      } finally {
        premiumUsers.delete(user);
      }
      const guest = await http().post('/api/v1/guest/sessions').expect(201);
      await http().get('/api/v1/subscription').set('X-Guest-Token', guest.body.guestToken).expect(403);
    }, 30_000);

    it('ch.145: Free plans up to 7 days and avoid 2 plans; Premium up to 14 days and avoids 5', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const tooLong = await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 8 }).expect(403);
      expect(tooLong.body.error).toMatchObject({ code: 'plan_too_long', details: { maxDays: 7, premiumMaxDays: 14, yearMaxDays: 28 } });
      // Refused before the plan is counted.
      expect((await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body.usedThisMonth).toBe(0);
      const free = await makePlan(user, { days: 1 });
      expect(free.days).toBe(1);
      const avoided = () => prismaMock.mealPlan.findMany.mock.calls
        .map(([args]: [Row]) => args)
        .filter((args: Row) => args.where?.userId === user && args.select?.items).at(-1)?.take;
      expect(avoided()).toBe(2);
      // Above the largest tier the request itself is invalid.
      await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 29 }).expect(400);

      premiumUsers.add(user);
      try {
        const long = await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 14 }).expect(201);
        expect(long.body.days).toBe(14);
        expect(long.body.dayPlans.map((d: Row) => d.dayIndex)).toEqual([...Array(14).keys()]);
        expect(avoided()).toBe(5);
        // Ch.166: 15 to 28 days need the 12-month plan.
        const byMonth = await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 15 }).expect(403);
        expect(byMonth.body.error).toMatchObject({ code: 'plan_too_long', details: { maxDays: 14, yearMaxDays: 28 } });
        // The default stays 7 days.
        const plain = await http().post('/api/v1/meal-plans').set(auth(user)).send({}).expect(201);
        expect(plain.body.days).toBe(7);
        // Ch.158: making the 14-day plan again on Premium works.
        const again = await http().post(`/api/v1/meal-plans/${long.body.id}/reuse`).set(auth(user)).send({}).expect(201);
        expect(again.body.plan.days).toBe(14);
      } finally {
        premiumUsers.delete(user);
      }
      // Ch.158: back on Free, the 14-day plan cannot be made again, and nothing is counted.
      const longPlan = (await http().get('/api/v1/meal-plans').set(auth(user)).expect(200)).body.items
        .find((p: Row) => p.days === 14);
      const usedBefore = (await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body.usedThisMonth;
      const reuseRefused = await http().post(`/api/v1/meal-plans/${longPlan.id}/reuse`).set(auth(user)).send({}).expect(403);
      expect(reuseRefused.body.error).toMatchObject({ code: 'plan_too_long', details: { maxDays: 7 } });
      expect((await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body.usedThisMonth).toBe(usedBefore);
      // Ch.168: rebuilding it is refused the same way (whole plan or one day), and nothing is counted.
      const rebuildRefused = await http().post(`/api/v1/meal-plans/${longPlan.id}/rebuild`).set(auth(user))
        .send({ keepItemIds: [] }).expect(403);
      expect(rebuildRefused.body.error).toMatchObject({ code: 'plan_too_long', details: { maxDays: 7 } });
      await http().post(`/api/v1/meal-plans/${longPlan.id}/rebuild`).set(auth(user)).send({ keepItemIds: [], dayIndex: 0 }).expect(403);
      expect((await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body.usedThisMonth).toBe(usedBefore);
    }, 60_000);

    it('ch.166: the 12-month plan makes plans of up to 28 days; without it they stay but cannot be made again', async () => {
      const user = randomUUID();
      await saveHealth(user);
      premiumUsers.add(user);
      yearUsers.add(user);
      let id = '';
      try {
        expect((await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body.maxPlanDays).toBe(28);
        const long = await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 28 }).expect(201);
        id = long.body.id;
        expect(long.body.dayPlans.map((d: Row) => d.dayIndex)).toEqual([...Array(28).keys()]);
        const names = long.body.dayPlans.flatMap((d: Row) => d.items.map((i: Row) => i.recipeId));
        expect(new Set(names).size).toBe(names.length);
      } finally {
        yearUsers.delete(user);
      }
      try {
        // Premium by the month now: the plan can still be read, not made again.
        await http().get(`/api/v1/meal-plans/${id}`).set(auth(user)).expect(200);
        const refused = await http().post(`/api/v1/meal-plans/${id}/reuse`).set(auth(user)).send({}).expect(403);
        expect(refused.body.error).toMatchObject({ code: 'plan_too_long', details: { maxDays: 14, yearMaxDays: 28 } });
        // Ch.168: nor rebuilt.
        const noRebuild = await http().post(`/api/v1/meal-plans/${id}/rebuild`).set(auth(user)).send({ keepItemIds: [] }).expect(403);
        expect(noRebuild.body.error).toMatchObject({ code: 'plan_too_long', details: { maxDays: 14 } });
      } finally {
        premiumUsers.delete(user);
      }
    }, 60_000);

    it('ch.136: a plan that fails is not counted', async () => {
      const user = randomUUID();
      // No health profile: refused after the plan was counted, so it is given back.
      await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 1 }).expect(422);
      expect((await http().get('/api/v1/subscription').set(auth(user)).expect(200)).body.usedThisMonth).toBe(0);
    });

    it('ch.137: without VNPay settings payments are closed; routes need an account and check their input', async () => {
      const user = randomUUID();
      expect((await http().get('/api/v1/payments').set(auth(user)).expect(200)).body).toEqual({ items: [] });
      const closed = await http().post('/api/v1/payments/vnpay').set(auth(user)).send({ planCode: 'premium_month' }).expect(503);
      expect(closed.body.error.code).toBe('payments_closed');
      const back = await http().post('/api/v1/payments/vnpay/return').set(auth(user)).send({ params: { vnp_TxnRef: 'x' } }).expect(503);
      expect(back.body.error.code).toBe('payments_closed');
      await http().post(`/api/v1/payments/${randomUUID()}/check`).set(auth(user)).expect(503);
      const bad = await http().post('/api/v1/payments/vnpay').set(auth(user))
        .send({ planCode: 'premium_week', discountCode: 'a-b', language: 'fr' }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['discountCode', 'language', 'planCode']);
      await http().post('/api/v1/payments/vnpay/return').set(auth(user)).send({ params: 'x' }).expect(400);
      await http().post('/api/v1/payments/not-a-uuid/check').set(auth(user)).expect(400);
      await http().get('/api/v1/payments').expect(401);
      await http().post('/api/v1/payments/vnpay').send({ planCode: 'premium_month' }).expect(401);
      const guest = await http().post('/api/v1/guest/sessions').expect(201);
      await http().post('/api/v1/payments/vnpay').set('X-Guest-Token', guest.body.guestToken).send({ planCode: 'premium_month' }).expect(403);
      // The IPN is public and always answers in the format of the VNPay docs.
      expect((await http().get('/api/v1/payments/vnpay/ipn?vnp_TxnRef=x').expect(200)).body).toEqual({ RspCode: '99', Message: 'Unknow error' });
    });

    it('rebuilds the plan around the kept dishes, on target and without repeats', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user);
      const keep = [plan.dayPlans[0].items[1], plan.dayPlans[1].items[0]];
      const url = `/api/v1/meal-plans/${plan.id}/rebuild`;
      const { body } = await http().post(url).set(auth(user)).send({ keepItemIds: keep.map((i) => i.id) }).expect(200);
      expect([...body.changedDays, ...body.unchangedDays].sort()).toEqual([0, 1]);
      expect(body.changedDays.length).toBeGreaterThan(0);
      const before = new Map<string, any>(dishes(plan).map((i: any) => [i.id, i]));
      const after = dishes(body.plan);
      expect(new Set(after.map((i: any) => i.recipeId)).size).toBe(after.length);
      for (const item of after) {
        const kept = keep.some((k) => k.id === item.id);
        const day = body.plan.dayPlans.findIndex((d: any) => d.items.includes(item));
        if (kept || body.unchangedDays.includes(day)) {
          expect(item).toMatchObject({ recipeId: before.get(item.id).recipeId, servings: before.get(item.id).servings });
        } else expect(dishes(plan).map((i: any) => i.recipeId)).not.toContain(item.recipeId);
      }
      for (const day of body.changedDays) expect(body.plan.dayPlans[day].withinTolerance).toBe(true);
    });

    it('rebuilds one day and leaves the others alone', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user);
      const url = `/api/v1/meal-plans/${plan.id}/rebuild`;
      const { body } = await http().post(url).set(auth(user)).send({ keepItemIds: [], dayIndex: 1 }).expect(200);
      expect(body.changedDays).toEqual([1]);
      expect(body.plan.dayPlans[0]).toEqual(plan.dayPlans[0]);
      const old = plan.dayPlans[1].items.map((i: any) => i.recipeId);
      expect(body.plan.dayPlans[1].items.some((i: any) => old.includes(i.recipeId))).toBe(false);
      const all = dishes(plan).map((i: any) => i.id);
      const now = dishes(body.plan).map((i: any) => i.id);
      expect(now).toEqual(all);
      expect((await http().post(url).set(auth(user)).send({ keepItemIds: all }).expect(400)).body.error.code).toBe('nothing_to_rebuild');
      expect((await http().post(url).set(auth(user)).send({ keepItemIds: [randomUUID()] }).expect(409)).body.error.code)
        .toBe('meal_plan_changed');
      await http().post(url).set(auth(user)).send({}).expect(400);
      await http().post(url).set(auth(randomUUID())).send({ keepItemIds: [] }).expect(404);
    });

    it('says where a recipe fits, puts it there, and refuses what a swap would refuse', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user, { days: 1 });
      const base = `/api/v1/meal-plans/${plan.id}`;
      const inPlan = new Set(dishes(plan).map((i: any) => i.recipeId));
      const places = (id: number) => http().get(`${base}/places?recipeId=${id}`).set(auth(user));
      let placed = false;
      let refused = false;
      for (const recipe of catalogue.filter((r) => r.category === 'main_dish' && !inPlan.has(r.id))) {
        const { body } = await places(recipe.id).expect(200);
        expect(body.refusal).toBeNull();
        expect(body.places.map((p: any) => p.slot)).toEqual(['breakfast', 'lunch', 'dinner']);
        const fit = body.places.find((p: any) => p.fits);
        const misfit = body.places.find((p: any) => !p.fits);
        if (misfit && !refused) {
          const answer = await http().post(`${base}/items/${misfit.itemId}/place`).set(auth(user))
            .send({ recipeId: misfit.recipeId, newRecipeId: recipe.id }).expect(422);
          expect(answer.body.error).toMatchObject({ code: 'dish_breaks_targets', details: { dayCalories: misfit.dayCalories } });
          refused = true;
        }
        if (fit && !placed) {
          const before = (await http().get(base).set(auth(user))).body;
          const answer = await http().post(`${base}/items/${fit.itemId}/place`).set(auth(user))
            .send({ recipeId: fit.recipeId, newRecipeId: recipe.id }).expect(200);
          const item = dishes(answer.body).find((i: any) => i.id === fit.itemId);
          expect(item).toMatchObject({ recipeId: recipe.id, servings: fit.servings });
          if (before.dayPlans[0].withinTolerance) expect(answer.body.dayPlans[0].withinTolerance).toBe(true);
          expect(answer.body.dayPlans[0].totalCalories).toBe(fit.dayCalories);
          expect((await places(recipe.id).expect(200)).body).toMatchObject({ refusal: 'in_plan', places: [] });
          const stale = await http().post(`${base}/items/${fit.itemId}/place`).set(auth(user))
            .send({ recipeId: fit.recipeId, newRecipeId: recipe.id }).expect(409);
          expect(stale.body.error.code).toBe('meal_plan_changed');
          placed = true;
        }
        if (placed && refused) break;
        if (placed) break;
      }
      expect(placed).toBe(true);
      const free = catalogue.find((r) => r.category === 'main_dish'
        && !dishes(plan).some((i: any) => i.recipeId === r.id))!;
      await http().put(`/api/v1/me/recipes/${free.id}/mark`).set(auth(user)).send({ kind: 'blocked' }).expect(200);
      const blockedOrIn = (await places(free.id).expect(200)).body.refusal;
      expect(['blocked', 'in_plan']).toContain(blockedOrIn);
      // A restriction added to the profile later applies to the stored plan too.
      const meat = catalogue.find((r) => !r.dietary.vegetarian && r.id !== free.id && r.category === 'main_dish'
        && !dishes(plan).some((i: any) => i.recipeId === r.id));
      if (meat) {
        await http().put('/api/v1/me/profile').set(auth(user)).send({ dietaryFlags: ['vegetarian'] }).expect(200);
        const { body } = await places(meat.id).expect(200);
        expect(['restrictions', 'in_plan']).toContain(body.refusal);
      }
      await places(99999999).expect(404);
      await http().get(`${base}/places?recipeId=x`).set(auth(user)).expect(400);
    });

    it('uses a plan again for a new date, checked against the account as it is now', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user);
      await http().patch(`/api/v1/meal-plans/${plan.id}`).set(auth(user)).send({ name: 'Good week' }).expect(200);
      const url = `/api/v1/meal-plans/${plan.id}/reuse`;
      const same = (await http().post(url).set(auth(user)).send({ startDate: '2027-01-04' }).expect(201)).body;
      expect(same).toMatchObject({ keptDishes: 6, servingsChanged: 0, replaced: [] });
      expect(same.plan).toMatchObject({ name: 'Good week', startDate: '2027-01-04', days: 2 });
      expect(same.plan.id).not.toBe(plan.id);
      expect(dishes(same.plan).map((i: any) => [i.recipeId, i.servings])).toEqual(dishes(plan).map((i: any) => [i.recipeId, i.servings]));

      const blocked = dishes(plan)[1];
      await http().put(`/api/v1/me/recipes/${blocked.recipeId}/mark`).set(auth(user)).send({ kind: 'blocked' }).expect(200);
      const peanut = dishes(plan).filter((i: any) => i.id !== blocked.id
        && catalogue.find((r) => r.id === i.recipeId)!.ingredients.includes('peanut'));
      await http().put('/api/v1/me/profile').set(auth(user)).send({ excludedIngredients: ['peanut'] }).expect(200);
      const next = (await http().post(url).set(auth(user)).send({}).expect(201)).body;
      expect(next.replaced.find((r: any) => r.from === blocked.recipeName)).toMatchObject({ dayIndex: 0, slot: 'lunch', reason: 'blocked' });
      for (const item of peanut) {
        expect(next.replaced.find((r: any) => r.from === item.recipeName)).toMatchObject({ reason: 'restrictions' });
      }
      expect(next.keptDishes + next.replaced.length).toBe(6);
      const ids = dishes(next.plan).map((i: any) => i.recipeId);
      expect(new Set(ids).size).toBe(6);
      expect(ids).not.toContain(blocked.recipeId);
      for (const id of ids) expect(catalogue.find((r) => r.id === id)!.ingredients).not.toContain('peanut');
      // The old plan is not touched.
      expect(dishes((await http().get(`/api/v1/meal-plans/${plan.id}`).set(auth(user))).body)).toEqual(dishes(plan));
      await http().post(url).set(auth(user)).send({ startDate: 'tomorrow' }).expect(400);
      await http().post(url).set(auth(randomUUID())).send({}).expect(404);
    });

    it('keeps a recipe hidden later in the saved plan with a flag; reuse and "add to plan" refuse it (ch.131)', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user);
      const dish = dishes(plan)[2];
      expect(dishes(plan).every((i: any) => i.hiddenByAdmin === false)).toBe(true);
      hiddenRecipeIds.push(dish.recipeId);
      const hiddenList = app.get(HiddenRecipesService, { strict: false });
      hiddenList.invalidate();
      try {
        const saved = (await http().get(`/api/v1/meal-plans/${plan.id}`).set(auth(user)).expect(200)).body;
        expect(dishes(saved).map((i: any) => i.recipeId)).toEqual(dishes(plan).map((i: any) => i.recipeId));
        expect(dishes(saved).filter((i: any) => i.hiddenByAdmin).map((i: any) => i.recipeId)).toEqual([dish.recipeId]);
        const { body } = await http().post(`/api/v1/meal-plans/${plan.id}/reuse`).set(auth(user)).send({}).expect(201);
        expect(body.replaced.find((r: any) => r.from === dish.recipeName)).toMatchObject({ reason: 'hidden' });
        const other = (await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 1 }).expect(201)).body;
        const refusal = (await http().get(`/api/v1/meal-plans/${other.id}/places?recipeId=${dish.recipeId}`).set(auth(user)).expect(200)).body.refusal;
        expect(['hidden', 'in_plan']).toContain(refusal);
      } finally {
        hiddenRecipeIds.length = 0;
        hiddenList.invalidate();
      }
    }, 20_000);

    it('replaces dishes with a food to limit when a health condition is new (ch.127)', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user);
      const dish = dishes(plan)[0];
      const recipe = catalogue.find((r) => r.id === dish.recipeId)!;
      const plain = recipe.ingredients;
      recipe.ingredients = ['beef', 'rice'];
      try {
        await http().put('/api/v1/me/health-profile').set(auth(user)).send({ ...HEALTH, conditions: ['gout'] }).expect(200);
        const { body } = await http().post(`/api/v1/meal-plans/${plan.id}/reuse`).set(auth(user)).send({}).expect(201);
        expect(body.replaced.find((r: any) => r.from === dish.recipeName)).toMatchObject({ dayIndex: 0, reason: 'condition' });
        expect(dishes(body.plan).map((i: any) => i.recipeId)).not.toContain(dish.recipeId);
        expect(body.plan.healthConditions).toEqual(['gout']);
      } finally {
        recipe.ingredients = plain;
      }
    }, 15_000);

    it('plans a used-again plan for the targets of today', async () => {
      const user = randomUUID();
      await saveHealth(user);
      const plan = await makePlan(user, { days: 1 });
      await http().put('/api/v1/me/health-profile').set(auth(user)).send({ ...HEALTH, weightKg: 64, activityLevel: 'active' }).expect(200);
      const { body } = await http().post(`/api/v1/meal-plans/${plan.id}/reuse`).set(auth(user)).send({}).expect(201);
      expect(body.plan.targetDailyCalories).toBeGreaterThan(plan.targetDailyCalories);
      expect(body.plan.dayPlans[0].withinTolerance).toBe(true);
    });

    it('keeps these functions from guests', async () => {
      const guest = await http().post('/api/v1/guest/sessions').expect(201);
      const id = randomUUID();
      const header = { 'X-Guest-Token': guest.body.guestToken };
      await http().patch(`/api/v1/meal-plans/${id}`).set(header).send({ name: 'x' }).expect(403);
      await http().post(`/api/v1/meal-plans/${id}/rebuild`).set(header).send({ keepItemIds: [] }).expect(403);
      await http().post(`/api/v1/meal-plans/${id}/reuse`).set(header).send({}).expect(403);
      await http().get(`/api/v1/meal-plans/${id}/places?recipeId=1`).set(header).expect(403);
      await http().get('/api/v1/me/overview').set(header).expect(403);
    });
  });

  describe('home overview and recipes by ingredients (ch.126)', () => {
    const http = () => request(app.getHttpServer());

    it('shows what is left to set up, then the planned day of today', async () => {
      const user = randomUUID();
      const read = async () => (await http().get('/api/v1/me/overview?timeZone=Asia/Ho_Chi_Minh').set(auth(user)).expect(200)).body;
      const empty = await read();
      expect(empty).toMatchObject({
        today: null, latestPlan: null,
        checklist: { healthProfile: false, preferences: false, mealPlan: false, taste: false },
      });
      await saveHealth(user);
      await http().put('/api/v1/me/profile').set(auth(user)).send({ maxCookMinutes: 60 }).expect(200);
      await http().put(`/api/v1/me/recipes/${catalogue[0].id}/mark`).set(auth(user)).send({ kind: 'favourite' }).expect(200);
      const start = new Date(new Date(`${empty.date}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
      const plan = (await http().post('/api/v1/meal-plans').set(auth(user)).send({ days: 2, startDate: start }).expect(201)).body;
      const full = await read();
      expect(full.checklist).toEqual({ healthProfile: true, preferences: true, mealPlan: true, taste: true });
      expect(full.today).toMatchObject({ planId: plan.id, days: 2, day: { dayIndex: 1, date: empty.date } });
      // A plan that is over: no day today, but it can be opened.
      const other = randomUUID();
      await saveHealth(other);
      await http().post('/api/v1/meal-plans').set(auth(other)).send({ days: 1, startDate: start }).expect(201);
      const past = (await http().get('/api/v1/me/overview').set(auth(other)).expect(200)).body;
      expect(past.today).toBeNull();
      expect(past.latestPlan).toMatchObject({ startDate: start, days: 1 });
      await http().get('/api/v1/me/overview?timeZone=Nowhere').set(auth(user)).expect(400);
      const nutrients = (await http().get('/api/v1/me/overview/nutrients').set(auth(user)).expect(200)).body;
      expect(nutrients).toMatchObject({ plans: 1, days: 0, nutrients: [] });
    });

    it('passes the ingredients on and is open to everyone', async () => {
      const { body } = await http().get('/api/v1/recipes/by-ingredients?ingredients=Egg, rice,,egg&limit=5&offset=5').expect(200);
      expect(mlMock.recipesByIngredients).toHaveBeenLastCalledWith(['egg', 'rice'], 5, 5);
      expect(body).toMatchObject({ total: 1, withAll: 0, unknown: ['rice'], limit: 5, offset: 5 });
      await http().get('/api/v1/recipes/by-ingredients').expect(400);
      await http().get('/api/v1/recipes/by-ingredients?ingredients=,').expect(400);
      await http().get(`/api/v1/recipes/by-ingredients?ingredients=${Array.from({ length: 16 }, (_, i) => `food${i}`).join(',')}`).expect(400);
    });
  });

  it('documents the new endpoints in OpenAPI', async () => {
    const response = await request(app.getHttpServer()).get('/docs-json').expect(200);
    for (const path of [
      '/api/v1/me/profile',
      '/api/v1/me/health-profile',
      '/api/v1/recommendations',
      '/api/v1/meal-plans',
      '/api/v1/meal-plans/{id}/items/{itemId}/replace',
      '/api/v1/meal-plans/{id}/items/{itemId}/choices',
      '/api/v1/recipes/{id}/rating',
    ]) {
      expect(response.body.paths).toHaveProperty([path]);
    }
    expect(response.body.paths['/api/v1/meal-plans/{id}/items/{itemId}']).toHaveProperty('patch');
  });
});
