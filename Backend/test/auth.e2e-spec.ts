import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { EMAIL_VERIFICATION_OUTBOX, VerificationEmailMessage } from '../src/auth/email-verification-outbox';
import { PasswordHasher } from '../src/auth/password-hasher.service';
import { PrismaService } from '../src/prisma/prisma.service';

interface StoredUser {
  id: string;
  emailNormalized: string;
  emailDisplay: string;
  passwordHash: string;
  role: string;
  isActive: boolean;
  emailVerifiedAt: Date | null;
  lockedUntil: Date | null;
}

interface StoredSession {
  id: string;
  userId: string;
  refreshTokenHash: Uint8Array;
  createdAt: Date;
  lastUsedAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
  updatedAt: Date;
}

interface StoredVerificationToken {
  id: string;
  userId: string;
  outboxId: string;
  tokenHash: Uint8Array;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
}

const users: StoredUser[] = [];
const tokens: StoredVerificationToken[] = [];
const queuedMessages: VerificationEmailMessage[] = [];
const sessions: StoredSession[] = [];
const TEST_JWT_SECRET = 'e2e-test-jwt-secret-with-at-least-32-bytes';

function seedUser(overrides: Partial<StoredUser> = {}): StoredUser {
  const user: StoredUser = {
    id: randomUUID(),
    emailNormalized: 'alice@example.com',
    emailDisplay: 'Alice@Example.com',
    passwordHash: '$argon2id$e2e-test-hash',
    role: 'user',
    isActive: true,
    emailVerifiedAt: new Date(),
    lockedUntil: null,
    ...overrides,
  };
  users.push(user);
  return user;
}

function verifyAccessToken(token: string): {
  sub: string;
  iat: number;
  exp: number;
} {
  const [encodedHeader, encodedPayload, signature] = token.split('.');
  const expectedSignature = createHmac('sha256', TEST_JWT_SECRET)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64url');
  expect(signature).toBe(expectedSignature);
  expect(
    JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')),
  ).toEqual({ alg: 'HS256', typ: 'JWT' });
  return JSON.parse(
    Buffer.from(encodedPayload, 'base64url').toString('utf8'),
  );
}

/** What register() sends. */
const REGISTERED_PASSWORD = 'a sufficiently long password 1!';

function uniqueEmailError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed',
    {
      code: 'P2002',
      clientVersion: '7.10.1',
      // Same shape as on real PostgreSQL (ch.80, unique_violation_before_ch80.json).
      meta: {
        modelName: 'User',
        driverAdapterError: {
          name: 'DriverAdapterError',
          cause: {
            originalCode: '23505',
            kind: 'UniqueConstraintViolation',
            constraint: { index: 'users_email_normalized_key' },
          },
        },
      },
    },
  );
}

const transaction = {
  $queryRaw: jest.fn(
    async (_query: TemplateStringsArray, userId: string) => {
      const user = users.find((entry) => entry.id === userId);
      return user
        ? [
            {
              id: user.id,
              emailNormalized: user.emailNormalized,
              emailDisplay: user.emailDisplay,
              passwordHash: user.passwordHash,
              role: user.role,
              isActive: user.isActive,
              emailVerifiedAt: user.emailVerifiedAt,
              lockedUntil: user.lockedUntil,
              authVersion: 1,
            },
          ]
        : [];
    },
  ),
  auditEvent: { create: jest.fn(async () => ({})) },
  user: {
    update: jest.fn(async () => ({})),
    create: jest.fn(
      async ({
        data,
      }: {
        data: Omit<StoredUser, 'emailVerifiedAt' | 'lockedUntil'> & {
          emailVerifiedAt: null;
        };
      }) => {
        if (users.some((user) => user.emailNormalized === data.emailNormalized)) {
          throw uniqueEmailError();
        }
        const user: StoredUser = { ...data, lockedUntil: null };
        users.push(user);
        return user;
      },
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Partial<Pick<StoredUser, 'id' | 'emailNormalized' | 'role' | 'isActive' | 'emailVerifiedAt' | 'passwordHash'>>;
        data: { emailVerifiedAt?: Date; passwordHash?: string };
      }) => {
        const user = users.find((entry) =>
          (Object.keys(where) as Array<keyof typeof where>).every((key) => entry[key] === where[key]));
        if (!user) {
          return { count: 0 };
        }
        Object.assign(user, data);
        return { count: 1 };
      },
    ),
    findUnique: jest.fn(async ({ where }: { where: { emailNormalized: string } }) =>
      users.find((entry) => entry.emailNormalized === where.emailNormalized) ?? null),
  },
  session: {
    create: jest.fn(async ({ data }: { data: Omit<StoredSession, 'revokedAt' | 'revokeReason'> }) => {
      const session: StoredSession = {
        ...data,
        refreshTokenHash: new Uint8Array(data.refreshTokenHash),
        revokedAt: null,
        revokeReason: null,
      };
      sessions.push(session);
      return session;
    }),
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => sessionView(where.id)),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; revokedAt: null; refreshTokenHash?: Uint8Array };
        data: Partial<StoredSession>;
      }) => {
        const session = sessions.find(
          (s) =>
            s.id === where.id &&
            s.revokedAt === null &&
            (where.refreshTokenHash === undefined ||
              Buffer.from(s.refreshTokenHash).equals(Buffer.from(where.refreshTokenHash))),
        );
        if (!session) return { count: 0 };
        Object.assign(session, data);
        return { count: 1 };
      },
    ),
  },
  emailVerificationToken: {
    create: jest.fn(
      async ({ data }: {
        data: Omit<StoredVerificationToken, 'consumedAt' | 'revokedAt' | 'createdAt'> & { createdAt?: Date };
      }) => {
        const token: StoredVerificationToken = {
          createdAt: new Date(), // the column default
          ...data,
          consumedAt: null,
          revokedAt: null,
        };
        tokens.push(token);
        return token;
      },
    ),
    findUnique: jest.fn(
      async ({ where }: { where: { tokenHash: Uint8Array } }) => {
        const token = tokens.find((entry) =>
          Buffer.from(entry.tokenHash).equals(Buffer.from(where.tokenHash)));
        return token ? { ...token, user: users.find((user) => user.id === token.userId)! } : null;
      },
    ),
    findFirst: jest.fn(async ({ where }: { where: { userId: string } }) =>
      tokens.filter((token) => token.userId === where.userId).at(-1) ?? null),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: {
          id: string;
          consumedAt: null;
          revokedAt: null;
          expiresAt: { gt: Date };
        };
        data: { consumedAt: Date };
      }) => {
        const token = tokens.find(
          (entry) =>
            entry.id === where.id &&
            entry.consumedAt === null &&
            entry.revokedAt === null &&
            entry.expiresAt > where.expiresAt.gt,
        );
        if (!token) {
          return { count: 0 };
        }
        token.consumedAt = data.consumedAt;
        return { count: 1 };
      },
    ),
  },
};

/** Session joined with its user, shaped like the Prisma selects used by the code. */
function sessionView(id: string) {
  const s = sessions.find((entry) => entry.id === id);
  if (!s) return null;
  const u = users.find((entry) => entry.id === s.userId)!;
  return {
    ...s,
    user: {
      emailNormalized: u.emailNormalized,
      emailDisplay: u.emailDisplay,
      role: u.role,
      isActive: u.isActive,
      emailVerifiedAt: u.emailVerifiedAt,
      authVersion: 1,
    },
  };
}

const prismaMock = {
  isDatabaseReady: jest.fn<Promise<boolean>, []>(),
  user: {
    findUnique: jest.fn(
      async ({ where }: { where: { emailNormalized?: string; id?: string } }) => {
        const user = users.find((u) =>
          where.id ? u.id === where.id : u.emailNormalized === where.emailNormalized,
        );
        return user
          ? { ...user, createdAt: new Date('2026-11-25T00:00:00.000Z'), lastLoginAt: null }
          : null;
      },
    ),
    update: jest.fn(async () => ({ failedLoginCount: 1 })),
  },
  session: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => sessionView(where.id)) },
  guestSession: { findUnique: jest.fn() },
  auditEvent: { create: jest.fn(async () => ({})) },
  $transaction: jest.fn(),
};

const passwordHasherMock = {
  hash: jest.fn<Promise<string>, [string]>(),
  verify: jest.fn<Promise<boolean>, [string | null, string]>(),
};

const emailOutboxMock = {
  ensureAvailable: jest.fn(),
  enqueueVerification: jest.fn(
    async (
      _transaction: Prisma.TransactionClient,
      message: VerificationEmailMessage,
    ) => {
      queuedMessages.push(message);
    },
  ),
};

describe('Auth endpoints (e2e, mocked persistence and outbox)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    prismaMock.isDatabaseReady.mockResolvedValue(true);
    prismaMock.$transaction.mockImplementation(
      async (
        callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
      ) => {
        const usersBefore = users.map((user) => ({ ...user }));
        const tokensBefore = tokens.map((token) => ({
          ...token,
          tokenHash: new Uint8Array(token.tokenHash),
        }));
        const messagesBefore = [...queuedMessages];
        const sessionsBefore = sessions.map((session) => ({
          ...session,
          refreshTokenHash: new Uint8Array(session.refreshTokenHash),
        }));

        try {
          return await callback(
            transaction as unknown as Prisma.TransactionClient,
          );
        } catch (error) {
          users.splice(0, users.length, ...usersBefore);
          tokens.splice(0, tokens.length, ...tokensBefore);
          queuedMessages.splice(0, queuedMessages.length, ...messagesBefore);
          sessions.splice(0, sessions.length, ...sessionsBefore);
          throw error;
        }
      },
    );

    passwordHasherMock.hash.mockResolvedValue('$argon2id$e2e-test-hash');

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(PasswordHasher)
      .useValue(passwordHasherMock)
      .overrideProvider(ConfigService)
      .useValue({
        get: jest.fn((key: string, defaultValue?: unknown) =>
          key === 'JWT_SECRET' ? TEST_JWT_SECRET : defaultValue,
        ),
      })
      .overrideProvider(EMAIL_VERIFICATION_OUTBOX)
      .useValue(emailOutboxMock)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  beforeEach(() => {
    users.length = 0;
    tokens.length = 0;
    queuedMessages.length = 0;
    sessions.length = 0;
    prismaMock.$transaction.mockClear();
    prismaMock.user.findUnique.mockClear();
    passwordHasherMock.hash.mockClear();
    passwordHasherMock.verify.mockReset();
    passwordHasherMock.verify.mockImplementation(
      async (hash, password) =>
        hash === '$argon2id$e2e-test-hash' &&
        password === 'a sufficiently long password 1!',
    );
    emailOutboxMock.ensureAvailable.mockClear();
    emailOutboxMock.enqueueVerification.mockClear();
    emailOutboxMock.enqueueVerification.mockImplementation(
      async (
        _transaction: Prisma.TransactionClient,
        message: VerificationEmailMessage,
      ) => {
        queuedMessages.push(message);
      },
    );
    transaction.user.create.mockClear();
    transaction.user.updateMany.mockClear();
    transaction.$queryRaw.mockClear();
    transaction.session.create.mockClear();
    transaction.emailVerificationToken.create.mockClear();
    transaction.emailVerificationToken.findUnique.mockClear();
    transaction.emailVerificationToken.updateMany.mockClear();
  });

  afterAll(async () => {
    await app.close();
  });

  function register(email = 'Alice@Example.com') {
    return request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: 'a sufficiently long password 1!' });
  }

  function login(email: string, password = 'a sufficiently long password 1!') {
    return request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password });
  }

  it('signs in without touching the valid guest trial sent along (ch.82)', async () => {
    seedUser();
    const id = randomUUID();
    const token = `${id}.${'g'.repeat(43)}`;
    prismaMock.guestSession.findUnique.mockResolvedValue({
      id,
      tokenHash: new Uint8Array(createHash('sha256').update(token).digest()),
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    });
    transaction.auditEvent.create.mockClear();

    const response = await login('alice@example.com').set('X-Guest-Token', token).expect(200);

    expect(response.body.user.email).toBe('Alice@Example.com');
    expect(response.body).not.toHaveProperty('guestClaim');
    // Only the account row is locked: no guest row is read, moved or deleted
    // (this mock has no mealPlan, userProfile or guestSession in transactions).
    expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
    const events = (transaction.auditEvent.create.mock.calls as unknown as [{ data: { eventType: string } }][])
      .map(([{ data }]) => data.eventType);
    expect(events).toEqual(['auth.login']);
  });

  it('registers a normalized unverified account and returns no credentials', async () => {
    const response = await register('  Alice@Example.com  ').expect(202);

    expect(response.body).toEqual({
      message: 'If the address can be registered, check it for next steps.',
    });
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      emailNormalized: 'alice@example.com',
      emailDisplay: 'Alice@Example.com',
      passwordHash: '$argon2id$e2e-test-hash',
      role: 'user',
      emailVerifiedAt: null,
    });
    expect(tokens).toHaveLength(1);
    expect(queuedMessages).toHaveLength(1);
    expect(Buffer.from(tokens[0].tokenHash)).not.toEqual(
      Buffer.from(queuedMessages[0].rawToken),
    );
    expect(JSON.stringify(response.body)).not.toContain(
      queuedMessages[0].rawToken,
    );
    expect(JSON.stringify(response.body)).not.toContain(
      '$argon2id$e2e-test-hash',
    );
  });

  it('uses the same accepted response for duplicate emails, including unique races', async () => {
    const first = await register().expect(202);
    const second = await register('alice@example.com').expect(202);

    expect(second.body).toEqual(first.body);
    expect(users).toHaveLength(1);
    expect(tokens).toHaveLength(1);
    expect(queuedMessages).toHaveLength(1);
  });

  it('writes the verification e-mail in the language of the page, and accepts only en or vi (ch.95)', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'Alice@Example.com', password: 'a sufficiently long password 1!', language: 'vi' })
      .expect(202);
    expect(queuedMessages.at(-1)?.language).toBe('vi');

    const unsupported = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'bob@example.com', password: 'a sufficiently long password 1!', language: 'fr' })
      .expect(400);
    expect(unsupported.body.error.details).toEqual([expect.objectContaining({ field: 'language', rules: ['isIn'] })]);
    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'bob@example.com', language: 'fr' })
      .expect(400);
  });

  it('rejects invalid credentials and attempts to set an admin role', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: 'not-an-email',
        password: 'a sufficiently long password 1!',
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'user@example.com', password: 'short' })
      .expect(400);

    // Long enough, but no digit and no special character (ch.81).
    const weak = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'user@example.com', password: 'a sufficiently long password' })
      .expect(400);
    expect(weak.body.error.details).toEqual([
      expect.objectContaining({ field: 'password', rules: ['matches'] }),
    ]);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: 'user@example.com',
        password: 'a sufficiently long password 1!',
        role: 'admin',
      })
      .expect(400);

    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('creates a session and returns a verifiable JWT for a normalized email', async () => {
    const user = seedUser();
    const response = await login('  ALICE@EXAMPLE.COM  ').expect(200);
    const payload = verifyAccessToken(response.body.accessToken);
    const session = sessions[0];
    const expectedRefreshHash = createHash('sha256')
      .update(response.body.refreshToken, 'utf8')
      .digest();

    expect(payload.sub).toBe(user.id);
    expect(payload.exp - payload.iat).toBe(900);
    expect((payload as unknown as { sid: string }).sid).toBe(session.id);
    expect(response.body).toMatchObject({
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { email: 'Alice@Example.com', role: 'user' },
    });
    expect(response.body.expiresAt).toBe(
      new Date(payload.exp * 1000).toISOString(),
    );
    expect(session.userId).toBe(user.id);
    expect(Buffer.from(session.refreshTokenHash)).toEqual(expectedRefreshHash);
    expect(Buffer.from(session.refreshTokenHash)).not.toEqual(
      Buffer.from(response.body.refreshToken),
    );
    expect(session.absoluteExpiresAt.getTime()).toBe(
      session.createdAt.getTime() + 7 * 24 * 60 * 60 * 1000,
    );
    expect(response.body.user).not.toHaveProperty('id');
    expect(response.body).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(response.body)).not.toContain(user.passwordHash);
    expect(JSON.stringify(response.body)).not.toContain(
      Buffer.from(session.refreshTokenHash).toString('hex'),
    );
  });

  it('uses the same response for unknown email and wrong password without creating sessions', async () => {
    const unknown = await login('missing@example.com').expect(401);
    seedUser();
    const wrongPassword = await login(
      'alice@example.com',
      'a different valid length password',
    ).expect(401);

    expect(wrongPassword.body).toMatchObject({
      statusCode: unknown.body.statusCode,
      error: unknown.body.error,
    });
    expect(sessions).toHaveLength(0);
    expect(transaction.session.create).not.toHaveBeenCalled();
  });

  it.each([
    ['unverified', { emailVerifiedAt: null }, 403], // the password is right (L16)
    ['disabled', { isActive: false }, 401],
    ['locked', { lockedUntil: new Date(Date.now() + 60_000) }, 401],
  ])('refuses an %s account without creating a session', async (_state, state, status) => {
    seedUser(state);

    await login('alice@example.com').expect(status);

    expect(sessions).toHaveLength(0);
    expect(transaction.session.create).not.toHaveBeenCalled();
  });

  it('runs the session lifecycle: me, refresh rotation, replay detection, logout', async () => {
    seedUser();
    const server = app.getHttpServer();
    const first = (await login('alice@example.com').expect(200)).body;
    const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

    const me = await request(server).get('/api/v1/auth/me').set(bearer(first.accessToken)).expect(200);
    expect(me.body).toMatchObject({ email: 'Alice@Example.com', role: 'user', emailVerified: true });
    expect(me.body).not.toHaveProperty('passwordHash');

    const second = (await request(server).post('/api/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken }).expect(200)).body;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.refreshToken.split('.')[0]).toBe(first.refreshToken.split('.')[0]);
    await request(server).get('/api/v1/auth/me').set(bearer(second.accessToken)).expect(200);

    // Replaying the first (already rotated) token revokes the session...
    await request(server).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(401);
    expect(sessions[0].revokeReason).toBe('refresh_reuse');
    // ...so even the newest tokens stop working immediately.
    await request(server).post('/api/v1/auth/refresh').send({ refreshToken: second.refreshToken }).expect(401);
    await request(server).get('/api/v1/auth/me').set(bearer(second.accessToken)).expect(401);

    const third = (await login('alice@example.com').expect(200)).body;
    await request(server).post('/api/v1/auth/logout').send({ refreshToken: third.refreshToken }).expect(204);
    expect(sessions[1].revokeReason).toBe('logout');
    await request(server).get('/api/v1/auth/me').set(bearer(third.accessToken)).expect(401);
    // Logout is idempotent and silent.
    await request(server).post('/api/v1/auth/logout').send({ refreshToken: third.refreshToken }).expect(204);
    await request(server).post('/api/v1/auth/logout').send({ refreshToken: 'garbage' }).expect(204);
  });

  it('keeps the refresh token in an HttpOnly cookie for the web client', async () => {
    seedUser();
    const server = app.getHttpServer();
    const cookieOf = (res: request.Response): string => {
      const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
      const cookie = (raw ?? []).find((c) => c.startsWith('frs_refresh='));
      if (!cookie) throw new Error('no frs_refresh cookie');
      return cookie;
    };
    const pair = (cookie: string) => cookie.split(';')[0];

    const loginRes = await request(server).post('/api/v1/auth/login')
      .set('X-Auth-Transport', 'cookie')
      .send({ email: 'alice@example.com', password: 'a sufficiently long password 1!' })
      .expect(200);
    expect(loginRes.body).not.toHaveProperty('refreshToken');
    expect(loginRes.body.accessToken).toEqual(expect.any(String));
    const first = cookieOf(loginRes);
    expect(first).toMatch(/HttpOnly/);
    expect(first).toMatch(/SameSite=Strict/);
    expect(first).toMatch(/Path=\/api\/v1\/auth/);

    // Without the transport header the cookie is ignored (CSRF guard).
    await request(server).post('/api/v1/auth/refresh').set('Cookie', pair(first)).expect(401);
    // The failed attempt above cleared the cookie but did not touch the session.
    expect(sessions[0].revokedAt).toBeNull();

    const refreshed = await request(server).post('/api/v1/auth/refresh')
      .set('X-Auth-Transport', 'cookie').set('Cookie', pair(first)).expect(200);
    expect(refreshed.body).not.toHaveProperty('refreshToken');
    const second = cookieOf(refreshed);
    expect(pair(second)).not.toBe(pair(first));

    // Replaying the old cookie revokes the session and clears the cookie.
    const replay = await request(server).post('/api/v1/auth/refresh')
      .set('X-Auth-Transport', 'cookie').set('Cookie', pair(first)).expect(401);
    expect(cookieOf(replay)).toMatch(/Max-Age=0/);
    expect(sessions[0].revokeReason).toBe('refresh_reuse');

    const again = await request(server).post('/api/v1/auth/login')
      .set('X-Auth-Transport', 'cookie')
      .send({ email: 'alice@example.com', password: 'a sufficiently long password 1!' })
      .expect(200);
    const out = await request(server).post('/api/v1/auth/logout')
      .set('X-Auth-Transport', 'cookie').set('Cookie', pair(cookieOf(again))).expect(204);
    expect(cookieOf(out)).toMatch(/Max-Age=0/);
    expect(sessions[1].revokeReason).toBe('logout');
  });

  it('rejects malformed login payloads and documents the endpoint', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: 'short' })
      .expect(400);

    const response = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    expect(response.body.paths).toHaveProperty('/api/v1/auth/login');
    expect(sessions).toHaveLength(0);
  });

  it('verifies a valid email once and rejects reuse', async () => {
    await register().expect(202);
    const rawToken = queuedMessages[0].rawToken;

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: rawToken, password: REGISTERED_PASSWORD })
      .expect(204);

    expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
    expect(tokens[0].consumedAt).toBeInstanceOf(Date);

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: rawToken, password: REGISTERED_PASSWORD })
      .expect(400);
  });

  it('does not verify with the link alone, and signing in says what is missing (L6, L16)', async () => {
    await register().expect(202);
    const send = (body: object) =>
      request(app.getHttpServer()).post('/api/v1/auth/verify-email').send(body);
    const login = (password: string) => request(app.getHttpServer())
      .post('/api/v1/auth/login').send({ email: 'alice@example.com', password });
    const token = queuedMessages[0].rawToken;

    expect((await send({ token }).expect(400)).body.error.code).toBe('validation_failed');
    expect((await send({ token, password: 'not the registered one' }).expect(400)).body.error.code)
      .toBe('verification_password_mismatch');
    expect(users[0].emailVerifiedAt).toBeNull();
    expect(tokens[0].consumedAt).toBeNull();

    expect((await login(REGISTERED_PASSWORD).expect(403)).body.error.code).toBe('email_not_verified');
    expect((await login('not the registered one').expect(401)).body.error.code).toBe('invalid_credentials');
    users[0].isActive = false;
    await login(REGISTERED_PASSWORD).expect(401);
    users[0].isActive = true;
    users[0].lockedUntil = new Date(Date.now() + 60_000);
    await login(REGISTERED_PASSWORD).expect(401);
    users[0].lockedUntil = null;
    expect(sessions).toHaveLength(0);

    await send({ token, password: REGISTERED_PASSWORD }).expect(204);
    expect(users[0].emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('registering again replaces the password only while the address is unverified (L6)', async () => {
    const first = await register().expect(202);
    passwordHasherMock.hash.mockResolvedValueOnce('$second');
    const second = await register().expect(202);
    expect(second.body).toEqual(first.body);
    expect(users).toHaveLength(1);
    expect(users[0].passwordHash).toBe('$second');
    expect(queuedMessages).toHaveLength(1); // the first link is under a minute old and still works

    users[0].emailVerifiedAt = new Date();
    passwordHasherMock.hash.mockResolvedValueOnce('$third');
    expect((await register().expect(202)).body).toEqual(first.body);
    expect(users[0].passwordHash).toBe('$second');
    expect(queuedMessages).toHaveLength(1);
  });

  it('rejects unknown and expired verification tokens', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: 'A'.repeat(43), password: REGISTERED_PASSWORD })
      .expect(400);

    await register().expect(202);
    tokens[0].expiresAt = new Date(Date.now() - 1);

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ token: queuedMessages[0].rawToken, password: REGISTERED_PASSWORD })
      .expect(400);

    expect(users[0].emailVerifiedAt).toBeNull();
  });

  it('rolls back registration when the outbox enqueue fails', async () => {
    emailOutboxMock.enqueueVerification.mockRejectedValue(
      new Error('private SMTP details'),
    );

    const response = await register().expect(500);

    expect(response.body.error.message).toBe('Internal server error');
    expect(JSON.stringify(response.body)).not.toContain('private SMTP details');
    expect(users).toHaveLength(0);
    expect(tokens).toHaveLength(0);
    expect(queuedMessages).toHaveLength(0);
  });

  it('publishes the Auth routes in Swagger', async () => {
    const response = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);

    expect(response.body.paths).toHaveProperty('/api/v1/auth/register');
    expect(response.body.paths).toHaveProperty('/api/v1/auth/verify-email');
    expect(response.body.paths).toHaveProperty('/api/v1/auth/login');
  });
});
