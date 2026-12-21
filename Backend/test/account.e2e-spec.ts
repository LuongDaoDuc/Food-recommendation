import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { JwtTokenService } from '../src/auth/jwt-token.service';
import { PasswordHasher } from '../src/auth/password-hasher.service';
import { PrismaService } from '../src/prisma/prisma.service';

/** Chapter 43: /auth/sessions and /auth/delete-account over HTTP (Prisma mocked). */
const SECRET = 'e2e-account-jwt-secret-with-at-least-32-bytes';
const USER = randomUUID();
const OTHER_SESSION = randomUUID();
const sessions = new Map<string, { userId: string; role: string }>();
const NOW = new Date();

const tx = {
  session: { updateMany: jest.fn(async () => ({ count: 1 })), count: jest.fn(async () => 2) },
  user: {
    findFirst: jest.fn(async () => ({ role: 'user', isActive: true })),
    count: jest.fn(async () => 0),
    delete: jest.fn(async () => ({})),
  },
  mealPlan: { count: jest.fn(async () => 1) },
  payment: { findFirst: jest.fn(async () => null) },
  recipeRating: { count: jest.fn(async () => 0) },
  healthProfile: { count: jest.fn(async () => 0) },
  emailVerificationToken: { deleteMany: jest.fn(async () => ({ count: 0 })) },
  passwordResetToken: { deleteMany: jest.fn(async () => ({ count: 0 })) },
  emailOutbox: { deleteMany: jest.fn(async () => ({ count: 0 })) },
  auditEvent: { create: jest.fn(async () => ({})) },
};

const prismaMock = {
  isDatabaseReady: jest.fn(async () => true),
  session: {
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
      const s = sessions.get(where.id);
      return s
        ? {
            userId: s.userId, revokedAt: null, absoluteExpiresAt: new Date(Date.now() + 3_600_000),
            user: { isActive: true, authVersion: 1, role: s.role },
          }
        : null;
    }),
    findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
      [...sessions.entries()]
        .filter(([, s]) => s.userId === where.userId)
        .map(([id]) => ({
          id, deviceLabel: 'Firefox · Linux', createdAt: NOW, lastUsedAt: NOW,
          absoluteExpiresAt: new Date(NOW.getTime() + 86_400_000),
        })),
    ),
  },
  user: {
    findUnique: jest.fn(async () => ({ passwordHash: 'stored-hash', lockedUntil: null })),
    update: jest.fn(async () => ({ failedLoginCount: 1 })),
  },
  auditEvent: { create: jest.fn(async () => ({})) },
  $transaction: jest.fn(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (t: typeof tx) => Promise<unknown>)(tx) : Promise.all(arg as unknown[]),
  ),
};

describe('Devices and account deletion (e2e)', () => {
  let app: INestApplication;
  const jwt = new JwtTokenService({ get: () => SECRET } as unknown as ConfigService);
  const bearer = (userId: string, role = 'user') => {
    const sid = randomUUID();
    sessions.set(sid, { userId, role });
    return { sid, header: { Authorization: `Bearer ${jwt.createAccessToken(userId, new Date(), { sid, av: 1 }).token}` } };
  };
  const verify = jest.fn(async () => true);

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(PasswordHasher)
      .useValue({ verify, hash: jest.fn() })
      .overrideProvider(ConfigService)
      .useValue({ get: jest.fn((key: string, fallback?: unknown) => (key === 'JWT_SECRET' ? SECRET : fallback)) })
      .compile();
    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
    sessions.set(OTHER_SESSION, { userId: USER, role: 'user' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('needs a signed-in account (401 without a token)', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/sessions').expect(401);
    await request(app.getHttpServer()).post('/api/v1/auth/delete-account').send({ currentPassword: 'x' }).expect(401);
    expect(prismaMock.session.findMany).not.toHaveBeenCalled();
  });

  it('lists devices with "current" and no token material', async () => {
    const { sid, header } = bearer(USER);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/sessions').set(header).expect(200);
    const current = res.body.items.filter((i: { current: boolean }) => i.current);
    expect(current).toHaveLength(1);
    expect(current[0].id).toBe(sid);
    expect(Object.keys(res.body.items[0]).sort()).toEqual(
      ['createdAt', 'current', 'deviceLabel', 'expiresAt', 'id', 'lastUsedAt'],
    );
  });

  it('revokes another device (204), refuses this one (400 current_session) and bad ids (400)', async () => {
    const { sid, header } = bearer(USER);
    await request(app.getHttpServer()).delete(`/api/v1/auth/sessions/${OTHER_SESSION}`).set(header).expect(204);
    const own = await request(app.getHttpServer()).delete(`/api/v1/auth/sessions/${sid}`).set(header).expect(400);
    expect(own.body.error.code).toBe('current_session');
    await request(app.getHttpServer()).delete('/api/v1/auth/sessions/not-a-uuid').set(header).expect(400);

    tx.session.updateMany.mockResolvedValueOnce({ count: 0 });
    const missing = await request(app.getHttpServer()).delete(`/api/v1/auth/sessions/${randomUUID()}`).set(header).expect(404);
    expect(missing.body.error.code).toBe('session_not_found');
  });

  it('revoke-others answers with the number of signed-out devices', async () => {
    const { header } = bearer(USER);
    tx.session.updateMany.mockResolvedValueOnce({ count: 3 });
    const res = await request(app.getHttpServer()).post('/api/v1/auth/sessions/revoke-others').set(header).expect(200);
    expect(res.body).toEqual({ revoked: 3 });
  });

  it('delete-account: validates the body, checks the password, clears the cookie', async () => {
    const { header } = bearer(USER);
    await request(app.getHttpServer()).post('/api/v1/auth/delete-account').set(header).send({}).expect(400);

    verify.mockResolvedValueOnce(false);
    const wrong = await request(app.getHttpServer())
      .post('/api/v1/auth/delete-account').set(header).send({ currentPassword: 'wrong' }).expect(400);
    expect(wrong.body.error.code).toBe('invalid_current_password');
    expect(tx.user.delete).not.toHaveBeenCalled();

    const ok = await request(app.getHttpServer())
      .post('/api/v1/auth/delete-account').set(header).send({ currentPassword: 'right password 123' }).expect(204);
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: USER } });
    expect(String(ok.headers['set-cookie'])).toMatch(/frs_refresh=;.*Max-Age=0/i);
  });

  it('the last admin gets 409 last_admin', async () => {
    const { header } = bearer(randomUUID(), 'admin');
    tx.user.findFirst.mockResolvedValueOnce({ role: 'admin', isActive: true });
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/delete-account').set(header).send({ currentPassword: 'right password 123' }).expect(409);
    expect(res.body.error.code).toBe('last_admin');
  });
});
