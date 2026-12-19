import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { JwtTokenService } from '../src/auth/jwt-token.service';
import { MlClientService } from '../src/ml/ml-client.service';
import { PasswordHasher } from '../src/auth/password-hasher.service';
import { PrismaService } from '../src/prisma/prisma.service';

const SECRET = 'e2e-admin-jwt-secret-with-at-least-32-bytes';
const ADMIN = randomUUID();
const USER = randomUUID();
const sessions = new Map<string, { userId: string; role: string }>();
const NOW = new Date();

const prismaMock = {
  isDatabaseReady: jest.fn(async () => true),
  session: {
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
      const s = sessions.get(where.id);
      return s
        ? {
            userId: s.userId, revokedAt: null, absoluteExpiresAt: new Date(Date.now() + 3_600_000),
            user: {
              isActive: true, authVersion: 1, role: s.role, passwordHash: 'stored-hash', lockedUntil: null,
              emailDisplay: null, emailNormalized: 'admin@example.com',
            },
          }
        : null;
    }),
  },
  auditEvent: {
    create: jest.fn(async () => ({})),
    count: jest.fn(async () => 51),
    findMany: jest.fn(async () => [{
      id: randomUUID(), occurredAt: NOW, eventType: 'admin.user_disabled', outcome: 'success',
      actorUserId: ADMIN, targetUserId: USER, metadata: { reason: 'spam reports' },
      actorUser: { emailDisplay: null, emailNormalized: 'admin@example.com' },
      targetUser: { emailDisplay: 'Bob@Example.com', emailNormalized: 'bob@example.com' },
    }]),
  },
  healthProfile: { findMany: jest.fn(async () => [] as unknown[]), findUnique: jest.fn(async () => null) },
  userProfile: { findUnique: jest.fn(async () => null) },
  mealPlan: { findMany: jest.fn(async () => []) },
  healthSharingConsent: {
    findFirst: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 0 })), create: jest.fn(async () => ({})),
  },
  user: {
    findUnique: jest.fn(async () => ({ id: USER, healthSharing: [] as Array<{ id: string }> })),
    update: jest.fn(async () => ({ failedLoginCount: 1 })),
    updateMany: jest.fn(async () => ({ count: 0 })),
    count: jest.fn(async () => 2),
    findMany: jest.fn(async () => [
      {
        id: USER, emailNormalized: 'bob@example.com', emailDisplay: 'Bob@Example.com', role: 'user', isActive: true,
        emailVerifiedAt: NOW, lockedUntil: null, createdAt: NOW, lastLoginAt: null, _count: { sessions: 1, healthSharing: 1 },
      },
    ]),
  },
  emailOutbox: {
    count: jest.fn(async () => 1),
    findMany: jest.fn(async ({ select }: { select?: Record<string, unknown> }) =>
      select && 'user' in select
        ? [{
            id: randomUUID(), userId: USER, messageType: 'verify_email', status: 'dead_letter', attemptCount: 5,
            maxAttempts: 5, lastErrorCode: 'smtp_auth', createdAt: NOW, updatedAt: NOW, nextAttemptAt: NOW,
            finishedAt: NOW, payloadExpiresAt: new Date(NOW.getTime() + 86_400_000), payloadPurgedAt: NOW,
            user: { emailDisplay: 'Bob@Example.com', emailNormalized: 'bob@example.com', isActive: true, emailVerifiedAt: null },
          }]
        : []),
  },
  $transaction: jest.fn(async (ops: unknown): Promise<unknown> =>
    Array.isArray(ops)
      ? Promise.all(ops)
      : typeof ops === 'function'
        ? (ops as (tx: unknown) => Promise<unknown>)(prismaMock as unknown)
        : undefined),
};
const hasherMock = { verify: jest.fn(async (_hash: string, password: string) => password === 'right-password') };

describe('Admin API authorization (e2e)', () => {
  let app: INestApplication;
  const jwt = new JwtTokenService({ get: () => SECRET } as unknown as ConfigService);
  /** stepUpAt: the step-up time carried in the token (chapter 46). */
  const bearer = (userId: string, role: string, stepUpAt?: Date) => {
    const sid = randomUUID();
    sessions.set(sid, { userId, role });
    return { Authorization: `Bearer ${jwt.createAccessToken(userId, new Date(), { sid, av: 1, stepUpAt }).token}` };
  };
  const stepped = (userId: string, role: string) => bearer(userId, role, new Date());

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(PasswordHasher)
      .useValue(hasherMock)
      .overrideProvider(ConfigService)
      .useValue({ get: jest.fn((key: string, fallback?: unknown) => (key === 'JWT_SECRET' ? SECRET : fallback)) })
      .compile();
    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires a token (401) and the admin role (403)', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/users').expect(401);
    const res = await request(app.getHttpServer()).get('/api/v1/admin/users').set(bearer(USER, 'user')).expect(403);
    expect(res.body.error).toEqual({ code: 'admin_required', message: 'This action requires the admin role.' });
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('lists accounts for an admin without profile or health fields', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/admin/users?q=bob&limit=10')
      .set(bearer(ADMIN, 'admin'))
      .expect(200);
    expect(res.body).toMatchObject({ page: 1, limit: 10, total: 2 });
    expect(res.body.items[0]).toEqual({
      id: USER, email: 'Bob@Example.com', role: 'user', isActive: true, emailVerified: true,
      lockedUntil: null, activeSessions: 1, sharesHealth: true, createdAt: NOW.toISOString(), lastLoginAt: null,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|weight|bmi|condition/i);
  });

  it('audit log: pages with the total, e-mails and reason; bad pages are 400', async () => {
    const server = app.getHttpServer();
    await request(server).get('/api/v1/admin/audit-events').set(bearer(USER, 'user')).expect(403);
    const res = await request(server).get('/api/v1/admin/audit-events?page=2&limit=50')
      .set(bearer(ADMIN, 'admin')).expect(200);
    expect(res.body).toMatchObject({
      page: 2, limit: 50, total: 51,
      items: [{ actorEmail: 'admin@example.com', targetEmail: 'Bob@Example.com', metadata: { reason: 'spam reports' } }],
    });
    expect(res.body.items[0]).not.toHaveProperty('actorUser');
    expect(prismaMock.auditEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 50, take: 50 }));
    for (const page of ['0', '1.5', '10001']) {
      await request(server).get(`/api/v1/admin/audit-events?page=${page}`).set(bearer(ADMIN, 'admin')).expect(400);
    }
  });

  it('ML status: admin only, and a state instead of an error when the service is down', async () => {
    const server = app.getHttpServer();
    await request(server).get('/api/v1/admin/ml-status').expect(401);
    await request(server).get('/api/v1/admin/ml-status').set(bearer(USER, 'user')).expect(403);
    const status = jest.spyOn(app.get(MlClientService, { strict: false }), 'status');
    status.mockResolvedValueOnce({ status: 'unreachable', recipes: null });
    const res = await request(server).get('/api/v1/admin/ml-status').set(bearer(ADMIN, 'admin')).expect(200);
    expect(res.body).toEqual({ status: 'unreachable', recipes: null, checkedAt: expect.any(String) });
    status.mockRestore();
  });

  it('validates admin input (reason required, role enum)', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${USER}/role`)
      .set(stepped(ADMIN, 'admin'))
      .send({ role: 'superuser' })
      .expect(400);
    expect(res.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['reason', 'role']);
  });

  it('e-mail outbox: admin only, metadata without payload, validated filters and reason', async () => {
    const server = app.getHttpServer();
    await request(server).get('/api/v1/admin/email-outbox').expect(401);
    await request(server).get('/api/v1/admin/email-outbox').set(bearer(USER, 'user')).expect(403);
    await request(server).post(`/api/v1/admin/email-outbox/${randomUUID()}/resend`)
      .set(bearer(USER, 'user')).send({ reason: 'try again' }).expect(403);

    const res = await request(server).get('/api/v1/admin/email-outbox?status=dead_letter')
      .set(bearer(ADMIN, 'admin')).expect(200);
    expect(res.body).toMatchObject({ page: 1, limit: 20, total: 1 });
    expect(res.body.items[0]).toMatchObject({
      userId: USER, email: 'Bob@Example.com', status: 'dead_letter', lastErrorCode: 'smtp_auth',
      payloadPurged: true, resendable: true,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/ciphertext|nonce|wrapped|token/i);

    const bad = await request(server).get('/api/v1/admin/email-outbox?status=bogus&type=sms')
      .set(bearer(ADMIN, 'admin')).expect(400);
    expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['status', 'type']);
    const noReason = await request(server).post(`/api/v1/admin/email-outbox/${randomUUID()}/resend`)
      .set(stepped(ADMIN, 'admin')).send({}).expect(400);
    expect(noReason.body.error.details.map((d: { field: string }) => d.field)).toEqual(['reason']);
    await request(server).post('/api/v1/admin/email-outbox/not-a-uuid/resend')
      .set(stepped(ADMIN, 'admin')).send({ reason: 'try again' }).expect(400);
  });

  it('resend fails closed with 503 email_delivery_unavailable when EMAIL_DELIVERY is disabled', async () => {
    const res = await request(app.getHttpServer()).post(`/api/v1/admin/email-outbox/${randomUUID()}/resend`)
      .set(stepped(ADMIN, 'admin')).send({ reason: 'try again' }).expect(503);
    expect(res.body.error.code).toBe('email_delivery_unavailable');
  });

  describe('health data (chapter 130)', () => {
    const view = `/api/v1/admin/users/${USER}/health-view`;

    it('counts are for admins only and hide small groups', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/admin/health-overview').expect(401);
      await request(server).get('/api/v1/admin/health-overview').set(bearer(USER, 'user')).expect(403);
      prismaMock.healthProfile.findMany.mockResolvedValueOnce(
        Array.from({ length: 6 }, (_, i) => ({ bmiCategory: 'Normal', conditions: i === 0 ? ['gout'] : [] })),
      );
      const res = await request(server).get('/api/v1/admin/health-overview').set(bearer(ADMIN, 'admin')).expect(200);
      expect(res.body.profiles).toBe(6);
      expect(res.body.conditions.find((c: { key: string }) => c.key === 'gout').count).toBeNull();
    });

    it('one person: admin, step-up, reason and consent are all needed', async () => {
      const server = app.getHttpServer();
      await request(server).post(view).set(stepped(USER, 'user')).send({ reason: 'plan check' }).expect(403);
      const noStepUp = await request(server).post(view).set(bearer(ADMIN, 'admin')).send({ reason: 'plan check' }).expect(403);
      expect(noStepUp.body.error.code).toBe('step_up_required');
      await request(server).post(view).set(stepped(ADMIN, 'admin')).send({}).expect(400);
      prismaMock.auditEvent.create.mockClear();
      const refused = await request(server).post(view).set(stepped(ADMIN, 'admin')).send({ reason: 'plan check' }).expect(403);
      expect(refused.body.error.code).toBe('health_not_shared');
      expect(prismaMock.auditEvent.create).not.toHaveBeenCalled();
      prismaMock.user.findUnique.mockResolvedValueOnce({ id: USER, healthSharing: [{ id: randomUUID() }] });
      const ok = await request(server).post(view).set(stepped(ADMIN, 'admin')).send({ reason: 'plan check' }).expect(200);
      expect(ok.headers['cache-control']).toBe('no-store');
      expect(ok.body).toMatchObject({ health: null, excludedIngredients: [], plans: [] });
      expect(prismaMock.auditEvent.create).toHaveBeenCalledTimes(1);
    });

    it('the list can be limited to accounts that share', async () => {
      await request(app.getHttpServer()).get('/api/v1/admin/users?sharesHealth=true').set(bearer(ADMIN, 'admin')).expect(200);
      expect(prismaMock.user.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { healthSharing: { some: { withdrawnAt: null, textVersion: expect.any(String) } } },
      }));
      await request(app.getHttpServer()).get('/api/v1/admin/users?sharesHealth=maybe').set(bearer(ADMIN, 'admin')).expect(400);
    });
  });

  describe('my own privacy routes (chapter 130)', () => {
    it('need an account; guests and anonymous visitors are refused', async () => {
      for (const path of ['health-sharing', 'health-sharing/views', 'data-export']) {
        await request(app.getHttpServer()).get(`/api/v1/me/${path}`).expect(401);
      }
    });

    it('sharing is off by default, wants the current text, and lists the views', async () => {
      const server = app.getHttpServer();
      const me = bearer(USER, 'user');
      const now = await request(server).get('/api/v1/me/health-sharing').set(me).expect(200);
      expect(now.body).toEqual({ sharing: false, since: null, textVersion: expect.any(String) });
      const old = await request(server).put('/api/v1/me/health-sharing').set(me).send({ textVersion: 'old' }).expect(409);
      expect(old.body.error.code).toBe('consent_text_changed');
      await request(server).put('/api/v1/me/health-sharing').set(me).send({}).expect(400);
      await request(server).put('/api/v1/me/health-sharing').set(me).send({ textVersion: now.body.textVersion }).expect(200);
      expect(prismaMock.healthSharingConsent.create).toHaveBeenCalledTimes(1);
      await request(server).delete('/api/v1/me/health-sharing').set(me).expect(204);
      const views = await request(server).get('/api/v1/me/health-sharing/views').set(me).expect(200);
      expect(views.body.items[0]).toMatchObject({ viewerEmail: 'admin@example.com', reason: 'spam reports' });
      expect(prismaMock.auditEvent.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { targetUserId: USER, eventType: 'admin.health_viewed' },
      }));
    });
  });

  describe('step-up before admin changes (chapter 46)', () => {
    const changes = (id: string) => [
      { method: 'patch' as const, url: `/api/v1/admin/users/${id}/status`, body: { isActive: false, reason: 'test' } },
      { method: 'patch' as const, url: `/api/v1/admin/users/${id}/role`, body: { role: 'admin', reason: 'test' } },
      { method: 'post' as const, url: `/api/v1/admin/users/${id}/unlock`, body: { reason: 'test' } },
      { method: 'post' as const, url: `/api/v1/admin/users/${id}/revoke-sessions`, body: { reason: 'test' } },
      { method: 'post' as const, url: `/api/v1/admin/email-outbox/${id}/resend`, body: { reason: 'test' } },
    ];

    it('every admin change is 403 step_up_required without a recent step-up, before any validation or DB write', async () => {
      const server = app.getHttpServer();
      const old = new Date(Date.now() - 301_000);
      for (const change of changes(USER)) {
        for (const headers of [bearer(ADMIN, 'admin'), bearer(ADMIN, 'admin', old)]) {
          const res = await request(server)[change.method](change.url).set(headers).send({}).expect(403);
          expect(res.body.error).toEqual({
            code: 'step_up_required',
            message: 'Confirm your password again to continue.',
            details: { maxAgeSeconds: 300 },
          });
        }
      }
      expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
      // Reads stay available without a step-up.
      await request(server).get('/api/v1/admin/users').set(bearer(ADMIN, 'admin')).expect(200);
    });

    it('POST /auth/step-up: admin only, wrong password 400, right password → token accepted by admin changes', async () => {
      const server = app.getHttpServer();
      await request(server).post('/api/v1/auth/step-up').send({ currentPassword: 'x' }).expect(401);
      const user = await request(server).post('/api/v1/auth/step-up')
        .set(bearer(USER, 'user')).send({ currentPassword: 'right-password' }).expect(403);
      expect(user.body.error.code).toBe('admin_required');

      const admin = bearer(ADMIN, 'admin');
      const wrong = await request(server).post('/api/v1/auth/step-up')
        .set(admin).send({ currentPassword: 'wrong' }).expect(400);
      expect(wrong.body.error.code).toBe('invalid_current_password');
      expect(prismaMock.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { failedLoginCount: { increment: 1 } } }),
      );

      const ok = await request(server).post('/api/v1/auth/step-up')
        .set(admin).send({ currentPassword: 'right-password' }).expect(200);
      expect(ok.body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900, user: { role: 'admin' } });
      expect(ok.body).not.toHaveProperty('refreshToken');
      expect(ok.headers['set-cookie']).toBeUndefined();
      const ttl = Date.parse(ok.body.stepUpExpiresAt) - Date.now();
      expect(ttl).toBeGreaterThan(295_000);
      expect(ttl).toBeLessThanOrEqual(300_000);

      // The new token passes the step-up check (503: EMAIL_DELIVERY is disabled in this test app).
      const resend = await request(server).post(`/api/v1/admin/email-outbox/${randomUUID()}/resend`)
        .set({ Authorization: `Bearer ${ok.body.accessToken}` }).send({ reason: 'after step-up' }).expect(503);
      expect(resend.body.error.code).toBe('email_delivery_unavailable');
    });
  });
});
