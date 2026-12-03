import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { AUTH_RATE_LIMITS } from '../src/auth/auth.controller';
import { ML_RATE_LIMITS, SharedRateLimiter } from '../src/common/rate-limit';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * Chapter 47: the rate limit is shared by Backend instances through one store.
 *
 * Two Nest applications are started in this process; each has its own
 * SharedRateLimiter, RateLimitGuard and in-memory fallback, exactly as two
 * Backend processes would. Their PrismaService mocks share one bucket table
 * that answers the INSERT ... ON CONFLICT the way PostgreSQL does (count + 1,
 * one row per name and key hash). Behaviour against a real PostgreSQL is
 * measured by scripts/shared-rate-limit-demo.ts.
 *
 * The guard runs before validation, so an empty login body is enough: allowed
 * requests get 400 validation_failed and no password or account code runs.
 */
const LIMIT = AUTH_RATE_LIMITS.login.limit;

// Jest runs with NODE_ENV=test, where the guards are off. Each module that uses the guard has
// its own instance (all share one SharedRateLimiter), so they are switched on here, not one by one.
beforeAll(() => { process.env.RATE_LIMIT_FORCE = '1'; });
afterAll(() => { delete process.env.RATE_LIMIT_FORCE; });

type Bucket = { count: number };
const table = new Map<string, Bucket>();
let databaseDown = false;

function sharedPrisma() {
  return {
    isDatabaseReady: jest.fn(async () => true),
    $queryRaw: jest.fn(async (_sql: TemplateStringsArray, name: string, keyHash: Buffer) => {
      if (databaseDown) throw new Error('relation "auth.rate_limit_buckets" does not exist');
      const key = `${name}:${keyHash.toString('hex')}`;
      const bucket = table.get(key) ?? { count: 0 };
      bucket.count += 1;
      table.set(key, bucket);
      return [{ count: bucket.count, retry_ms: 42_000 }];
    }),
    $executeRaw: jest.fn(async () => 0),
  };
}

async function startApp(store: string): Promise<INestApplication> {
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue(sharedPrisma())
    .overrideProvider(ConfigService)
    .useValue({ get: jest.fn((key: string, fallback?: unknown) => (key === 'RATE_LIMIT_STORE' ? store : fallback)) })
    .compile();
  const app = moduleFixture.createNestApplication();
  app.useLogger(false);
  configureApplication(app);
  await app.init();
  return app;
}

const login = (app: INestApplication) => request(app.getHttpServer()).post('/api/v1/auth/login').send({});

async function alternate(a: INestApplication, b: INestApplication, total: number) {
  const statuses: number[] = [];
  for (let i = 0; i < total; i++) statuses.push((await login(i % 2 === 0 ? a : b)).status);
  return statuses;
}

describe('Shared rate limit across two instances (e2e)', () => {
  let a: INestApplication;
  let b: INestApplication;

  beforeAll(async () => {
    [a, b] = await Promise.all([startApp('postgres'), startApp('postgres')]);
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
  });

  beforeEach(() => {
    table.clear();
    databaseDown = false;
  });

  it('counts both instances in one window: exactly the limit passes in total', async () => {
    const statuses = await alternate(a, b, 3 * LIMIT);
    expect(statuses.filter((s) => s === 400)).toHaveLength(LIMIT);
    expect(statuses.slice(LIMIT).every((s) => s === 429)).toBe(true);
    expect([...table.values()].map((x) => x.count)).toEqual([3 * LIMIT]);
  });

  it('answers 429 with code rate_limited, details and Retry-After from the shared row', async () => {
    for (let i = 0; i < LIMIT; i++) await login(i % 2 ? a : b).expect(400);
    const res = await login(a).expect(429);
    expect(res.body.error.code).toBe('rate_limited');
    expect(res.body.error.details).toEqual({ retryAfterSeconds: 42 });
    expect(res.headers['retry-after']).toBe('42');
  });

  it('still limits parallel bursts to the limit in total', async () => {
    const res = await Promise.all(Array.from({ length: 4 * LIMIT }, (_, i) => login(i % 2 ? a : b)));
    expect(res.filter((r) => r.status === 400)).toHaveLength(LIMIT);
    expect(res.filter((r) => r.status === 429)).toHaveLength(3 * LIMIT);
  });

  it('stores only a 32-byte hash of the client address, never the address itself', async () => {
    await login(a).expect(400);
    const [key] = [...table.keys()];
    expect(key.startsWith(`${AUTH_RATE_LIMITS.login.name}:`)).toBe(true);
    expect(key.split(':')[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('127.0.0.1');
  });

  it('limits the routes that use the ML service, with their own counter (L9, ch.84)', async () => {
    // Guards run before validation, so a search without words is enough: 400 until the limit.
    const search = (app: INestApplication) => request(app.getHttpServer()).get('/api/v1/recipes');
    const { limit, name } = ML_RATE_LIMITS.search;
    const statuses: number[] = [];
    for (let i = 0; i < limit + 3; i++) statuses.push((await search(i % 2 ? a : b)).status);
    expect(statuses).toEqual([...Array(limit).fill(400), 429, 429, 429]);
    expect([...table.keys()].map((key) => key.split(':')[0])).toEqual([name]);
    await login(a).expect(400);
  });

  it('falls back to a per-instance counter when the table is unavailable', async () => {
    databaseDown = true;
    const before = a.get(SharedRateLimiter).fallbackHits + b.get(SharedRateLimiter).fallbackHits;
    const statuses = await alternate(a, b, 3 * LIMIT);
    // Each instance allows the limit on its own (2x in total), but still limits.
    expect(statuses.filter((s) => s === 400)).toHaveLength(2 * LIMIT);
    expect(statuses.filter((s) => s === 429)).toHaveLength(LIMIT);
    expect(a.get(SharedRateLimiter).fallbackHits + b.get(SharedRateLimiter).fallbackHits - before).toBe(3 * LIMIT);
  });
});

describe('RATE_LIMIT_STORE=memory (e2e)', () => {
  let a: INestApplication;
  let b: INestApplication;

  beforeAll(async () => {
    table.clear();
    [a, b] = await Promise.all([startApp('memory'), startApp('memory')]);
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
  });

  it('never queries the table and limits each instance separately', async () => {
    const statuses = await alternate(a, b, 3 * LIMIT);
    expect(statuses.filter((s) => s === 400)).toHaveLength(2 * LIMIT);
    expect(table.size).toBe(0);
    expect((a.get(PrismaService) as unknown as { $queryRaw: jest.Mock }).$queryRaw).not.toHaveBeenCalled();
  });
});
