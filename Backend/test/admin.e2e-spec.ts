import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  mealPlan: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
  planFeedback: { findMany: jest.fn(async () => [] as unknown[]) },
  $queryRaw: jest.fn(async () => [] as unknown[]),
  dailyCount: { findMany: jest.fn(async () => [] as unknown[]), findFirst: jest.fn(async () => null) },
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
        emailVerifiedAt: NOW, lockedUntil: null, createdAt: NOW, lastLoginAt: null, _count: { sessions: 1, healthSharing: 1, subscriptions: 1 },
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
/** Ch.131: in-memory recipe reports and hidden recipes. */
type Report = Record<string, any>;
const reports: Report[] = [];
const hidden = new Map<number, Report>();
const matches = (row: Report, where: Report = {}) =>
  Object.entries(where).every(([key, value]) =>
    value && typeof value === 'object' && 'in' in value ? (value.in as unknown[]).includes(row[key]) : row[key] === value);
Object.assign(prismaMock, {
  recipeReport: {
    findFirst: jest.fn(async ({ where }: Report) => reports.find((r) => matches(r, where)) ?? null),
    findUnique: jest.fn(async ({ where }: Report) => reports.find((r) => r.id === where.id) ?? null),
    findUniqueOrThrow: jest.fn(async ({ where }: Report) => reports.find((r) => r.id === where.id)),
    create: jest.fn(async ({ data }: Report) => {
      const row = { status: 'open', recipeHidden: false, reply: null, resolvedBy: null, resolvedAt: null, createdAt: new Date(),
        userId: null, guestSessionId: null, ...data };
      reports.push(row);
      return row;
    }),
    count: jest.fn(async ({ where }: Report = {}) => reports.filter((r) => matches(r, where)).length),
    findMany: jest.fn(async ({ where }: Report = {}) => reports.filter((r) => matches(r, where))),
    groupBy: jest.fn(async ({ where }: Report) => {
      const counts = new Map<number, number>();
      for (const r of reports.filter((row) => matches(row, where))) counts.set(r.recipeId, (counts.get(r.recipeId) ?? 0) + 1);
      return [...counts].map(([recipeId, n]) => ({ recipeId, _count: { _all: n } }));
    }),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(reports.find((r) => r.id === where.id)!, data)),
    updateMany: jest.fn(async ({ where, data }: Report) => {
      const rows = reports.filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
  },
  hiddenRecipe: {
    findMany: jest.fn(async ({ where }: Report = {}) => [...hidden.values()].filter((r) => matches(r, where))),
    findUnique: jest.fn(async ({ where }: Report) => hidden.get(where.recipeId) ?? null),
    count: jest.fn(async () => hidden.size),
    create: jest.fn(async ({ data }: Report) => { hidden.set(data.recipeId, data); return data; }),
    deleteMany: jest.fn(async ({ where }: Report) => ({ count: hidden.delete(where.recipeId) ? 1 : 0 })),
  },
});
/** Ch.132: in-memory support questions. */
const tickets: Report[] = [];
const ticketMessages: Report[] = [];
/** Ch.145: the open queue asks for questions of accounts with / without Premium in force (user.is, OR). */
const premiumNow = (userId: unknown) => periods.some((p) => p.userId === userId && p.refundedAt === null
  && p.startsAt <= new Date() && p.endsAt > new Date());
const ticketMatches = (row: Report, where: Report = {}): boolean => {
  const { user, OR, ...rest } = where;
  if (user) {
    const subscriptions = (user as Report).is.subscriptions as Report;
    if (!row.userId) return false;
    if ('some' in subscriptions && !premiumNow(row.userId)) return false;
    if ('none' in subscriptions && premiumNow(row.userId)) return false;
  }
  if (OR && !(OR as Report[]).some((part) => ticketMatches(row, part))) return false;
  return matches(row, rest);
};
const withMessages = (row: Report | undefined) => row && {
  ...row,
  messages: ticketMessages.filter((m) => m.ticketId === row.id),
  _count: { messages: ticketMessages.filter((m) => m.ticketId === row.id).length },
};
Object.assign(prismaMock, {
  supportTicket: {
    count: jest.fn(async ({ where }: Report = {}) => tickets.filter((t) => ticketMatches(t, where)).length),
    create: jest.fn(async ({ data }: Report) => {
      const { messages, ...rest } = data;
      const row = { userId: null, guestSessionId: null, closedBy: null, closedAt: null, status: 'open', ...rest };
      tickets.push(row);
      ticketMessages.push({ ticketId: row.id, authorId: null, ...messages.create });
      return row;
    }),
    findMany: jest.fn(async ({ where }: Report = {}) => tickets.filter((t) => ticketMatches(t, where)).map(withMessages)),
    findFirst: jest.fn(async ({ where }: Report) => withMessages(tickets.find((t) => ticketMatches(t, where))) ?? null),
    findUnique: jest.fn(async ({ where }: Report) => withMessages(tickets.find((t) => t.id === where.id)) ?? null),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(tickets.find((t) => t.id === where.id)!, data)),
  },
  supportMessage: {
    create: jest.fn(async ({ data }: Report) => { ticketMessages.push({ authorId: null, ...data }); return data; }),
  },
});
/** Ch.133: in-memory notices and announcements. */
const notices: Report[] = [];
/** Ch.144: Premium periods, for the "Premium ends soon" notice. */
const periods: Report[] = [];
const announcements: Report[] = [];
const announcementReads: Report[] = [];
const announcementMatches = (row: Report, where: Report = {}) => Object.entries(where).every(([key, value]) => {
  if (key === 'expiresAt') return row.expiresAt > (value as { gt: Date }).gt;
  if (key === 'reads') {
    const { userId } = (value as { none: { userId: string } }).none;
    return !announcementReads.some((r) => r.announcementId === row.id && r.userId === userId);
  }
  return matches(row, { [key]: value });
});
Object.assign(prismaMock, {
  notification: {
    createMany: jest.fn(async ({ data, skipDuplicates }: Report) => {
      const fresh = data.filter((d: Report) => !skipDuplicates || !notices.some((n) => n.id === d.id));
      notices.push(...fresh.map((d: Report) => ({ readAt: null, ...d })));
      return { count: fresh.length };
    }),
    count: jest.fn(async ({ where }: Report = {}) => notices.filter((n) => matches(n, where)).length),
    findMany: jest.fn(async ({ where }: Report = {}) => notices.filter((n) => matches(n, where))),
    updateMany: jest.fn(async ({ where, data }: Report) => {
      const rows = notices.filter((n) => matches(n, where));
      rows.forEach((n) => Object.assign(n, data));
      return { count: rows.length };
    }),
  },
  announcement: {
    count: jest.fn(async ({ where }: Report = {}) => announcements.filter((r) => announcementMatches(r, where)).length),
    create: jest.fn(async ({ data }: Report) => { announcements.push({ withdrawnAt: null, ...data }); return data; }),
    findMany: jest.fn(async ({ where, include }: Report = {}) => announcements.filter((r) => announcementMatches(r, where))
      .map((r) => (include ? { ...r, reads: announcementReads.filter((x) => x.announcementId === r.id && x.userId === include.reads.where.userId) } : r))),
    findUnique: jest.fn(async ({ where }: Report) => announcements.find((r) => r.id === where.id) ?? null),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(announcements.find((r) => r.id === where.id)!, data)),
  },
  announcementRead: {
    createMany: jest.fn(async ({ data }: Report) => {
      const fresh = data.filter((d: Report) => !announcementReads.some((r) => r.userId === d.userId && r.announcementId === d.announcementId));
      announcementReads.push(...fresh);
      return { count: fresh.length };
    }),
  },
});
/** Ch.136: in-memory Premium plans and discount codes. */
const servicePlans: Report[] = [
  { code: 'premium_month', months: 1, priceVnd: 49000, active: true, updatedAt: new Date('2026-12-20T00:00:00Z'), updatedBy: null },
  { code: 'premium_year', months: 12, priceVnd: 490000, active: true, updatedAt: new Date('2026-12-20T00:00:00Z'), updatedBy: null },
];
const discountCodes: Report[] = [];
Object.assign(prismaMock, {
  servicePlan: {
    findMany: jest.fn(async () => servicePlans),
    findUnique: jest.fn(async ({ where }: Report) => servicePlans.find((r) => r.code === where.code) ?? null),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(servicePlans.find((r) => r.code === where.code)!, data)),
  },
  subscription: {
    groupBy: jest.fn(async () => [{ planCode: 'premium_year', _count: { _all: 1 } }]),
    count: jest.fn(async () => 0),
    findMany: jest.fn(async ({ where }: Report) => periods.filter((p) => (where.userId?.in
      ? (where.userId.in as unknown[]).includes(p.userId) : p.userId === where.userId)
      && (!where.id || (where.id.in as unknown[]).includes(p.id))
      && (where.refundedAt !== null || p.refundedAt === null)
      && (!where.endsAt || p.endsAt > where.endsAt.gt))),
  },
  payment: { count: jest.fn(async () => 0), findMany: jest.fn(async () => [] as unknown[]), findUnique: jest.fn(async () => null) },
  discountCode: {
    count: jest.fn(async () => discountCodes.length),
    findMany: jest.fn(async () => [...discountCodes].reverse()),
    findUnique: jest.fn(async ({ where }: Report) => discountCodes.find((r) => (where.id ? r.id === where.id : r.code === where.code)) ?? null),
    create: jest.fn(async ({ data }: Report) => {
      discountCodes.push({ usedCount: 0, disabledAt: null, ...data });
      return data;
    }),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(discountCodes.find((r) => r.id === where.id)!, data)),
  },
});
/** Ch.138: in-memory sponsors and campaigns (sample rows like the migration). */
const sponsors: Report[] = [{ id: '5a000000-0000-4000-8000-000000000001', name: 'Sample Dairy Co.', sample: true, active: true,
  createdAt: new Date('2026-12-01T00:00:00Z'), _count: { products: 1 } }];
const sponsorCampaigns: Report[] = [];
const sponsoredProducts: Report[] = [{
  id: '5b000000-0000-4000-8000-000000000001', sponsorId: sponsors[0].id, name: 'Calcium-added skim milk', kind: 'food',
  sideFoodKey: 'skim_milk_calcium_added', portion: null, amounts: null, dietary: [], words: [], description: null,
  sample: true, active: true, imageId: null, sponsor: { name: 'Sample Dairy Co.' },
}];
const sponsorImages = new Map<string, Report>();
const optOuts = new Map<string, Report>();
Object.assign(prismaMock, {
  sponsor: {
    findMany: jest.fn(async () => sponsors),
    findUnique: jest.fn(async ({ where }: Report) => sponsors.find((r) => r.id === where.id) ?? null),
    create: jest.fn(async ({ data }: Report) => { sponsors.push({ active: true, _count: { products: 0 }, ...data }); return data; }),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(sponsors.find((r) => r.id === where.id)!, data)),
  },
  sponsoredProduct: {
    findMany: jest.fn(async () => sponsoredProducts),
    findUnique: jest.fn(async ({ where }: Report) => sponsoredProducts.find((r) => r.id === where.id) ?? null),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(sponsoredProducts.find((r) => r.id === where.id)!, data)),
  },
  sponsorCampaign: {
    findMany: jest.fn(async () => sponsorCampaigns),
    findUnique: jest.fn(async ({ where }: Report) => sponsorCampaigns.find((r) => r.id === where.id) ?? null),
    create: jest.fn(async ({ data }: Report) => {
      sponsorCampaigns.push({ disabledAt: null, sponsor: { name: 'Sample Dairy Co.' }, ...data });
      return data;
    }),
    update: jest.fn(async ({ where, data }: Report) => Object.assign(sponsorCampaigns.find((r) => r.id === where.id)!, data)),
  },
  sponsorDailyStat: { findMany: jest.fn(async () => [] as unknown[]) },
  // Ch.142: pictures in memory.
  sponsorImage: {
    create: jest.fn(async ({ data }: Report) => { sponsorImages.set(data.id, data); return data; }),
    findUnique: jest.fn(async ({ where }: Report) => sponsorImages.get(where.id) ?? null),
  },
  sponsoredOptOut: {
    findUnique: jest.fn(async ({ where }: Report) => optOuts.get(where.userId) ?? null),
    create: jest.fn(async ({ data }: Report) => { optOuts.set(data.userId, data); return data; }),
    delete: jest.fn(async ({ where }: Report) => { optOuts.delete(where.userId); }),
  },
});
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
      lockedUntil: null, activeSessions: 1, sharesHealth: true, tier: 'premium', createdAt: NOW.toISOString(), lastLoginAt: null,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|weight|bmi|condition/i);
  });

  it('ch.144: filters accounts by Free or Premium now; an unknown tier is 400', async () => {
    const server = app.getHttpServer();
    prismaMock.user.findMany.mockClear();
    await request(server).get('/api/v1/admin/users?tier=premium').set(bearer(ADMIN, 'admin')).expect(200);
    const lastWhere = () => ((prismaMock.user.findMany.mock.calls.at(-1) as unknown[])[0] as {
      where: { subscriptions: { some?: object; none?: object } };
    }).where;
    expect(lastWhere().subscriptions.some).toMatchObject({ refundedAt: null });
    await request(server).get('/api/v1/admin/users?tier=free').set(bearer(ADMIN, 'admin')).expect(200);
    expect(lastWhere().subscriptions.none).toMatchObject({ refundedAt: null });
    await request(server).get('/api/v1/admin/users?tier=gold').set(bearer(ADMIN, 'admin')).expect(400);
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

    it('ch.134: feedback counts are for admins only and need 5 accounts', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/admin/plan-feedback').expect(401);
      await request(server).get('/api/v1/admin/plan-feedback').set(bearer(USER, 'user')).expect(403);
      prismaMock.mealPlan.count.mockResolvedValueOnce(12);
      prismaMock.planFeedback.findMany.mockResolvedValueOnce(
        Array.from({ length: 6 }, (_, i) => ({ userId: `u${i}`, satisfied: true, reasons: [] })),
      );
      const res = await request(server).get('/api/v1/admin/plan-feedback').set(bearer(ADMIN, 'admin')).expect(200);
      expect(res.body).toMatchObject({ accountPlans: 12, accounts: 6, plans: 6, satisfied: null, notSatisfied: null });
    });

    it('ch.135: counts per day are for admins only, 7-180 days, one row per day', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/admin/activity').expect(401);
      await request(server).get('/api/v1/admin/activity').set(bearer(USER, 'user')).expect(403);
      await request(server).get('/api/v1/admin/activity?days=3').set(bearer(ADMIN, 'admin')).expect(400);
      await request(server).get('/api/v1/admin/activity?days=181').set(bearer(ADMIN, 'admin')).expect(400);
      const res = await request(server).get('/api/v1/admin/activity').set(bearer(ADMIN, 'admin')).expect(200);
      expect(res.body.series).toHaveLength(30);
      expect(res.body).toMatchObject({ guestCountsSince: null, to: res.body.series[29].day });
      expect(res.body.series[0]).toEqual({
        day: res.body.from, registrations: 0, returningAccounts: 0, accountPlans: 0, guestSessions: 0, guestPlans: 0,
      });
      const week = await request(server).get('/api/v1/admin/activity?days=7').set(bearer(ADMIN, 'admin')).expect(200);
      expect(week.body.series).toHaveLength(7);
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

  describe('recipe reports and hidden recipes (ch.131)', () => {
    it('an account reports a recipe once; an admin hides it with step-up and the reporter sees the reply', async () => {
      const server = app.getHttpServer();
      const ml = app.get(MlClientService, { strict: false });
      const getRecipe = jest.spyOn(ml, 'getRecipe').mockResolvedValue({ id: 42, name: 'Lentil soup' } as never);
      try {
        await request(server).post('/api/v1/recipes/42/reports').send({ category: 'photo' }).expect(401);
        const user = bearer(USER, 'user');
        await request(server).post('/api/v1/recipes/42/reports').set(user).send({ category: 'other' }).expect(400);
        await request(server).post('/api/v1/recipes/42/reports').set(user).send({ category: 'other', message: ' ab ' }).expect(400);
        await request(server).post('/api/v1/recipes/42/reports').set(user).send({ category: 'photo', message: 'x'.repeat(1001) }).expect(400);
        await request(server).post('/api/v1/recipes/42/reports').set(user).send({ category: 'smell' }).expect(400);
        const made = await request(server).post('/api/v1/recipes/42/reports').set(user)
          .send({ category: 'photo', message: 'The photo is a cake' }).expect(201);
        expect(made.body).toMatchObject({ recipeId: 42, recipeName: 'Lentil soup', status: 'open', reply: null });
        const twice = await request(server).post('/api/v1/recipes/42/reports').set(user).send({ category: 'photo' }).expect(409);
        expect(twice.body.error.code).toBe('report_already_open');
        expect((await request(server).get('/api/v1/recipes/42/reports/mine').set(user).expect(200)).body.report.id).toBe(made.body.id);

        await request(server).get('/api/v1/admin/recipe-reports').set(user).expect(403);
        const queue = await request(server).get('/api/v1/admin/recipe-reports').set(bearer(ADMIN, 'admin')).expect(200);
        expect(queue.body).toMatchObject({ total: 1, open: 1 });
        expect(queue.body.items[0]).toMatchObject({ reporter: 'account', openForRecipe: 1, hiddenNow: false });
        expect(JSON.stringify(queue.body)).not.toContain(USER);

        const url = `/api/v1/admin/recipe-reports/${made.body.id}/resolve`;
        const noStep = await request(server).post(url).set(bearer(ADMIN, 'admin'))
          .send({ status: 'resolved', hideRecipe: true, reason: 'Wrong photo' }).expect(403);
        expect(noStep.body.error.code).toBe('step_up_required');
        const done = await request(server).post(url).set(stepped(ADMIN, 'admin'))
          .send({ status: 'resolved', hideRecipe: true, reason: 'Wrong photo', reply: 'We hid it, thank you.' }).expect(200);
        expect(done.body).toMatchObject({ status: 'resolved', recipeHidden: true, hiddenNow: true, reply: 'We hid it, thank you.' });
        await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ status: 'resolved', reason: 'again' }).expect(409);

        const mine = await request(server).get('/api/v1/me/recipe-reports').set(user).expect(200);
        expect(mine.body.items[0]).toMatchObject({ status: 'resolved', recipeHidden: true, reply: 'We hid it, thank you.' });
        expect(mine.body.items[0]).not.toHaveProperty('resolvedBy');

        const list = await request(server).get('/api/v1/admin/hidden-recipes').set(bearer(ADMIN, 'admin')).expect(200);
        expect(list.body).toMatchObject({ total: 1, max: 1000, items: [{ recipeId: 42, recipeName: 'Lentil soup', reason: 'Wrong photo' }] });
        const again = await request(server).post('/api/v1/admin/hidden-recipes/42').set(stepped(ADMIN, 'admin')).send({ reason: 'twice' }).expect(409);
        expect(again.body.error.code).toBe('recipe_already_hidden');
        await request(server).post('/api/v1/admin/hidden-recipes/42/unhide').set(bearer(ADMIN, 'admin')).send({ reason: 'fixed' }).expect(403);
        await request(server).post('/api/v1/admin/hidden-recipes/42/unhide').set(stepped(ADMIN, 'admin')).send({ reason: 'fixed' }).expect(204);
        const gone = await request(server).post('/api/v1/admin/hidden-recipes/42/unhide').set(stepped(ADMIN, 'admin')).send({ reason: 'fixed' }).expect(404);
        expect(gone.body.error.code).toBe('recipe_not_hidden');
        const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data.eventType);
        expect(events).toEqual(expect.arrayContaining(['admin.recipe_hidden', 'admin.recipe_report_resolved', 'admin.recipe_unhidden']));
      } finally {
        getRecipe.mockRestore();
      }
    });
  });

  describe('support questions (ch.132)', () => {
    it('an account asks, an admin answers with step-up without learning who asked, the account replies and closes', async () => {
      const server = app.getHttpServer();
      const user = bearer(USER, 'user');
      const ask = { subject: 'Plan too salty', category: 'meal_plans', message: 'Why so much sodium?' };
      await request(server).post('/api/v1/support').send(ask).expect(401);
      const bad = await request(server).post('/api/v1/support').set(user)
        .send({ ...ask, message: 'hi', category: 'billing', subject: '' }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['category', 'message', 'subject']);
      const made = await request(server).post('/api/v1/support').set(user).send({ ...ask, email: 'kept.nowhere@example.com' }).expect(201);
      expect(made.body).toMatchObject({ subject: 'Plan too salty', status: 'open', answerByEmail: false, messageCount: 1 });
      expect(tickets[0].contactEmail).toBeNull();
      const list = await request(server).get('/api/v1/support').set(user).expect(200);
      expect(list.body).toMatchObject({ total: 1, open: 1, maxOpen: 3 });
      // Someone else's question does not exist for them.
      const other = await request(server).get(`/api/v1/support/${made.body.id}`).set(bearer(randomUUID(), 'user')).expect(404);
      expect(other.body.error.code).toBe('support_ticket_not_found');

      await request(server).get('/api/v1/admin/support').set(user).expect(403);
      const queue = await request(server).get('/api/v1/admin/support').set(bearer(ADMIN, 'admin')).expect(200);
      expect(queue.body).toMatchObject({ total: 1, open: 1, items: [{ asker: 'account', language: 'en', priority: false }] });
      expect(JSON.stringify(queue.body)).not.toContain(USER);
      const url = `/api/v1/admin/support/${made.body.id}/reply`;
      const noStep = await request(server).post(url).set(bearer(ADMIN, 'admin')).send({ message: 'Pick low sodium' }).expect(403);
      expect(noStep.body.error.code).toBe('step_up_required');
      const answered = await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ message: 'Pick low sodium' }).expect(200);
      expect(answered.body).toMatchObject({ status: 'answered', asker: 'account' });
      expect(JSON.stringify(answered.body)).not.toContain(USER);

      const seen = await request(server).get(`/api/v1/support/${made.body.id}`).set(user).expect(200);
      expect(seen.body.messages.map((m: { author: string }) => m.author)).toEqual(['person', 'admin']);
      expect(JSON.stringify(seen.body)).not.toContain(ADMIN);
      const back = await request(server).post(`/api/v1/support/${made.body.id}/messages`).set(user).send({ message: 'Still salty' }).expect(200);
      expect(back.body.status).toBe('open');
      const closed = await request(server).post(`/api/v1/support/${made.body.id}/close`).set(user).expect(200);
      expect(closed.body).toMatchObject({ status: 'closed', closedBy: 'person' });
      const late = await request(server).post(`/api/v1/support/${made.body.id}/messages`).set(user).send({ message: 'One more' }).expect(409);
      expect(late.body.error.code).toBe('support_ticket_closed');
      const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data)
        .filter((data: Report) => data.eventType === 'admin.support_replied');
      expect(events).toHaveLength(1);
      expect(events[0].targetUserId).toBeNull();
    });

    it('an admin closes with a reason; three open questions at most', async () => {
      const server = app.getHttpServer();
      const me = randomUUID();
      const user = bearer(me, 'user');
      const ask = { subject: 'Question', category: 'other', message: 'Something to ask' };
      const ids: string[] = [];
      for (let i = 0; i < 3; i += 1) ids.push((await request(server).post('/api/v1/support').set(user).send(ask).expect(201)).body.id);
      const full = await request(server).post('/api/v1/support').set(user).send(ask).expect(409);
      expect(full.body.error).toMatchObject({ code: 'support_too_many_open', details: { max: 3 } });
      const url = `/api/v1/admin/support/${ids[0]}/close`;
      const noReason = await request(server).post(url).set(stepped(ADMIN, 'admin')).send({}).expect(400);
      expect(noReason.body.error.details.map((d: { field: string }) => d.field)).toEqual(['reason']);
      await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: 'Duplicate' }).expect(200);
      await request(server).post('/api/v1/support').set(user).send(ask).expect(201);
    });

    it('ch.145: a question from a Premium account comes first in the open queue, marked priority', async () => {
      const server = app.getHttpServer();
      const free = randomUUID();
      const premium = randomUUID();
      const ask = { subject: 'Queue order', category: 'other', message: 'Who is answered first?' };
      const first = (await request(server).post('/api/v1/support').set(bearer(free, 'user')).send(ask).expect(201)).body.id;
      const later = (await request(server).post('/api/v1/support').set(bearer(premium, 'user')).send(ask).expect(201)).body.id;
      const day = 86_400_000;
      periods.push({ id: randomUUID(), userId: premium, startsAt: new Date(Date.now() - day), endsAt: new Date(Date.now() + day), refundedAt: null });
      try {
        const queue = await request(server).get('/api/v1/admin/support?limit=100').set(bearer(ADMIN, 'admin')).expect(200);
        const ours = queue.body.items.filter((item: Report) => item.id === first || item.id === later);
        expect(ours.map((item: Report) => [item.id, item.priority])).toEqual([[later, true], [first, false]]);
        const one = await request(server).get(`/api/v1/admin/support/${later}`).set(bearer(ADMIN, 'admin')).expect(200);
        expect(one.body.priority).toBe(true);
        expect(JSON.stringify(queue.body)).not.toContain(premium);
      } finally {
        periods.pop();
      }
    });
  });

  describe('notifications and announcements (ch.133)', () => {
    it('ch.144: Premium ending within 7 days rings the bell once, with the end date; a later end does not', async () => {
      const server = app.getHttpServer();
      const near = randomUUID();
      const far = randomUUID();
      const day = 86_400_000;
      const end = new Date(Date.now() + 3 * day);
      periods.push(
        { id: randomUUID(), userId: near, startsAt: new Date(Date.now() - 27 * day), endsAt: end, refundedAt: null },
        { id: randomUUID(), userId: far, startsAt: new Date(Date.now() - day), endsAt: new Date(Date.now() + 29 * day), refundedAt: null },
      );
      expect((await request(server).get('/api/v1/notifications/unread').set(bearer(near, 'user')).expect(200)).body).toEqual({ unread: 1 });
      expect((await request(server).get('/api/v1/notifications/unread').set(bearer(near, 'user')).expect(200)).body).toEqual({ unread: 1 });
      const list = await request(server).get('/api/v1/notifications').set(bearer(near, 'user')).expect(200);
      expect(list.body.items).toEqual([expect.objectContaining({ kind: 'premium_ending', endsAt: end.toISOString(), read: false })]);
      expect((await request(server).get('/api/v1/notifications/unread').set(bearer(far, 'user')).expect(200)).body).toEqual({ unread: 0 });
    });

    it('an answered account question becomes an unread notice; guests have no bell; reading clears it', async () => {
      const server = app.getHttpServer();
      const me = randomUUID();
      const user = bearer(me, 'user');
      const made = await request(server).post('/api/v1/support').set(user)
        .send({ subject: 'Bell test', category: 'other', message: 'Will I be told?' }).expect(201);
      await request(server).post(`/api/v1/admin/support/${made.body.id}/reply`).set(stepped(ADMIN, 'admin')).send({ message: 'Yes' }).expect(200);
      await request(server).get('/api/v1/notifications/unread').expect(401);
      const count = await request(server).get('/api/v1/notifications/unread').set(user).expect(200);
      expect(count.body).toEqual({ unread: 1 });
      const list = await request(server).get('/api/v1/notifications').set(user).expect(200);
      expect(list.body.items).toEqual([expect.objectContaining({ kind: 'support_answered', refId: made.body.id, title: 'Bell test', read: false })]);
      expect(JSON.stringify(list.body)).not.toContain(ADMIN);
      // Someone else sees nothing of it, and cannot mark it read.
      const stranger = bearer(randomUUID(), 'user');
      expect((await request(server).get('/api/v1/notifications').set(stranger).expect(200)).body.total).toBe(0);
      await request(server).post('/api/v1/notifications/read').set(stranger).send({ notificationIds: [list.body.items[0].id] }).expect(200);
      expect((await request(server).get('/api/v1/notifications/unread').set(user).expect(200)).body.unread).toBe(1);
      const bad = await request(server).post('/api/v1/notifications/read').set(user).send({ notificationIds: ['nope'] }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field)).toEqual(['notificationIds']);
      const read = await request(server).post('/api/v1/notifications/read').set(user).send({ notificationIds: [list.body.items[0].id] }).expect(200);
      expect(read.body).toEqual({ unread: 0 });
    });

    it('an announcement needs step-up and a reason, reaches every account until withdrawn, at most 5 at once', async () => {
      const server = app.getHttpServer();
      const user = bearer(randomUUID(), 'user');
      const body = { titleEn: 'Maintenance', bodyEn: 'Down at 9', titleVi: 'Bảo trì', bodyVi: 'Tạm dừng lúc 9 giờ', days: 3, reason: 'Server move' };
      await request(server).post('/api/v1/admin/announcements').set(user).send(body).expect(403);
      const noStep = await request(server).post('/api/v1/admin/announcements').set(bearer(ADMIN, 'admin')).send(body).expect(403);
      expect(noStep.body.error.code).toBe('step_up_required');
      const bad = await request(server).post('/api/v1/admin/announcements').set(stepped(ADMIN, 'admin'))
        .send({ ...body, days: 31, reason: '', titleVi: ' ' }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['days', 'reason', 'titleVi']);
      const made = await request(server).post('/api/v1/admin/announcements').set(stepped(ADMIN, 'admin')).send(body).expect(201);
      expect(made.body).toMatchObject({ state: 'active', titleVi: 'Bảo trì' });
      const seen = await request(server).get('/api/v1/notifications').set(user).expect(200);
      expect(seen.body.announcements).toEqual([expect.objectContaining({ id: made.body.id, read: false })]);
      expect(JSON.stringify(seen.body)).not.toContain(ADMIN);
      expect((await request(server).post('/api/v1/notifications/read-all').set(user).expect(200)).body.unread).toBe(0);
      for (let i = 0; i < 4; i += 1) await request(server).post('/api/v1/admin/announcements').set(stepped(ADMIN, 'admin')).send(body).expect(201);
      const full = await request(server).post('/api/v1/admin/announcements').set(stepped(ADMIN, 'admin')).send(body).expect(409);
      expect(full.body.error).toMatchObject({ code: 'too_many_announcements', details: { max: 5 } });
      const url = `/api/v1/admin/announcements/${made.body.id}/withdraw`;
      await request(server).post(url).set(bearer(ADMIN, 'admin')).send({ reason: 'Done early' }).expect(403);
      const gone = await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: 'Done early' }).expect(200);
      expect(gone.body.state).toBe('withdrawn');
      const again = await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: 'Again' }).expect(409);
      expect(again.body.error.code).toBe('announcement_not_active');
      await request(server).post(`/api/v1/admin/announcements/${randomUUID()}/withdraw`).set(stepped(ADMIN, 'admin')).send({ reason: 'x x x' }).expect(404);
      const after = await request(server).get('/api/v1/notifications').set(user).expect(200);
      expect(after.body.announcements.map((a: { id: string }) => a.id)).not.toContain(made.body.id);
      const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data)
        .filter((data: Report) => data.eventType.startsWith('admin.announcement_'));
      expect(events.map((e: Report) => e.eventType)).toEqual([...Array(5).fill('admin.announcement_published'), 'admin.announcement_withdrawn']);
      expect(events.every((e: Report) => e.targetUserId === null && e.metadata.reason)).toBe(true);
    });
  });

  describe('Payments, refunds and revenue (ch.137)', () => {
    it('only administrators read payments and revenue; a refund needs step-up and a reason', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/admin/payments').set(bearer(randomUUID(), 'user')).expect(403);
      await request(server).get('/api/v1/admin/revenue').set(bearer(randomUUID(), 'user')).expect(403);
      const list = await request(server).get('/api/v1/admin/payments?status=paid').set(bearer(ADMIN, 'admin')).expect(200);
      expect(list.body).toMatchObject({ items: [], total: 0, page: 1, paymentsOpen: false });
      await request(server).get('/api/v1/admin/payments?status=lost').set(bearer(ADMIN, 'admin')).expect(400);
      const revenue = await request(server).get('/api/v1/admin/revenue?days=7').set(bearer(ADMIN, 'admin')).expect(200);
      expect(revenue.body).toMatchObject({ paidVnd: 0, refundedVnd: 0, netVnd: 0, paidCount: 0, sandbox: true });
      expect(revenue.body.days).toHaveLength(7);
      await request(server).get('/api/v1/admin/revenue?days=400').set(bearer(ADMIN, 'admin')).expect(400);
      // Ch.143: the revenue page.
      await request(server).get('/api/v1/admin/revenue/overview').set(bearer(randomUUID(), 'user')).expect(403);
      const overview = await request(server).get('/api/v1/admin/revenue/overview?days=7').set(bearer(ADMIN, 'admin')).expect(200);
      expect(overview.body).toMatchObject({ premium: { netVnd: 0 }, commissionVnd: 0, totalVnd: 0, transactions: [], transactionCount: 0 });
      expect(overview.body.days).toHaveLength(7);
      await request(server).get('/api/v1/admin/revenue/overview?days=0').set(bearer(ADMIN, 'admin')).expect(400);
      const url = `/api/v1/admin/payments/${randomUUID()}/refund`;
      const noStep = await request(server).post(url).set(bearer(ADMIN, 'admin')).send({ reason: 'customer asked' }).expect(403);
      expect(noStep.body.error.code).toBe('step_up_required');
      await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: '' }).expect(400);
      const closed = await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: 'customer asked' }).expect(503);
      expect(closed.body.error.code).toBe('payments_closed');
    });
  });

  describe('Premium plans and discount codes (ch.136)', () => {
    it('prices change only with step-up and a reason; a change that changes nothing is refused', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/admin/service-plans').set(bearer(randomUUID(), 'user')).expect(403);
      const list = await request(server).get('/api/v1/admin/service-plans').set(bearer(ADMIN, 'admin')).expect(200);
      expect(list.body).toMatchObject({ freeMonthlyPlans: 4, paymentsOpen: false });
      expect(list.body.items.map((p: Report) => [p.code, p.activeSubscribers])).toEqual([['premium_month', 0], ['premium_year', 1]]);
      const url = '/api/v1/admin/service-plans/premium_month';
      const noStep = await request(server).patch(url).set(bearer(ADMIN, 'admin')).send({ priceVnd: 59000, reason: 'New price' }).expect(403);
      expect(noStep.body.error.code).toBe('step_up_required');
      const bad = await request(server).patch(url).set(stepped(ADMIN, 'admin')).send({ priceVnd: 500, reason: '' }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['priceVnd', 'reason']);
      const same = await request(server).patch(url).set(stepped(ADMIN, 'admin')).send({ priceVnd: 49000, reason: 'No change' }).expect(400);
      expect(same.body.error.code).toBe('service_plan_no_change');
      await request(server).patch('/api/v1/admin/service-plans/free').set(stepped(ADMIN, 'admin')).send({ active: false, reason: 'xxx' }).expect(404);
      const changed = await request(server).patch(url).set(stepped(ADMIN, 'admin')).send({ priceVnd: 59000, reason: 'New price' }).expect(200);
      expect(changed.body.items[0]).toMatchObject({ code: 'premium_month', priceVnd: 59000, active: true });
      const event = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data)
        .find((data: Report) => data.eventType === 'admin.service_plan_updated');
      expect(event).toMatchObject({ targetUserId: null, metadata: { reason: 'New price', before: { priceVnd: 49000 }, after: { priceVnd: 59000 } } });
    });

    it('a discount code is added upper-cased, cannot be added twice, and can be stopped once', async () => {
      const server = app.getHttpServer();
      const body = { code: 'tet2027', percent: 20, maxUses: 100, days: 30, reason: 'Tet sale' };
      await request(server).post('/api/v1/admin/discount-codes').set(bearer(ADMIN, 'admin')).send(body).expect(403);
      const bad = await request(server).post('/api/v1/admin/discount-codes').set(stepped(ADMIN, 'admin'))
        .send({ ...body, code: 'a b', percent: 95 }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['code', 'percent']);
      const made = await request(server).post('/api/v1/admin/discount-codes').set(stepped(ADMIN, 'admin')).send(body).expect(201);
      expect(made.body).toMatchObject({ code: 'TET2027', percent: 20, maxUses: 100, usedCount: 0, state: 'active' });
      const twice = await request(server).post('/api/v1/admin/discount-codes').set(stepped(ADMIN, 'admin')).send(body).expect(409);
      expect(twice.body.error.code).toBe('discount_code_exists');
      const list = await request(server).get('/api/v1/admin/discount-codes').set(bearer(ADMIN, 'admin')).expect(200);
      expect(list.body).toMatchObject({ total: 1, items: [{ code: 'TET2027' }] });
      const url = `/api/v1/admin/discount-codes/${made.body.id}/disable`;
      await request(server).post(url).set(bearer(ADMIN, 'admin')).send({ reason: 'Ended' }).expect(403);
      expect((await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: 'Ended' }).expect(200)).body.state).toBe('disabled');
      expect((await request(server).post(url).set(stepped(ADMIN, 'admin')).send({ reason: 'Ended' }).expect(409)).body.error.code)
        .toBe('discount_code_not_active');
      await request(server).post(`/api/v1/admin/discount-codes/${randomUUID()}/disable`).set(stepped(ADMIN, 'admin')).send({ reason: 'xxx' }).expect(404);
      const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data)
        .filter((data: Report) => data.eventType.startsWith('admin.discount_code_'));
      expect(events.map((e: Report) => e.eventType)).toEqual(['admin.discount_code_created', 'admin.discount_code_disabled']);
      expect(events.every((e: Report) => e.metadata.reason)).toBe(true);
    });
  });

  describe('Sponsored products (ch.138)', () => {
    it('only administrators manage sponsors; changes need step-up, a reason and are audited', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/admin/sponsors').set(bearer(randomUUID(), 'user')).expect(403);
      const list = await request(server).get('/api/v1/admin/sponsors').set(bearer(ADMIN, 'admin')).expect(200);
      expect(list.body.items[0]).toMatchObject({ name: 'Sample Dairy Co.', sample: true, active: true, products: 1 });
      const noStep = await request(server).post('/api/v1/admin/sponsors').set(bearer(ADMIN, 'admin')).send({ name: 'Oat Co.', reason: 'New sponsor' }).expect(403);
      expect(noStep.body.error.code).toBe('step_up_required');
      const bad = await request(server).post('/api/v1/admin/sponsors').set(stepped(ADMIN, 'admin')).send({ name: 'x', reason: '' }).expect(400);
      expect(bad.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['name', 'reason']);
      const made = await request(server).post('/api/v1/admin/sponsors').set(stepped(ADMIN, 'admin')).send({ name: 'Oat Co.', reason: 'New sponsor' }).expect(201);
      expect(made.body.items.find((r: Report) => r.name === 'Oat Co.')).toMatchObject({ sample: false, active: true });
      const id = sponsors[0].id;
      const same = await request(server).patch(`/api/v1/admin/sponsors/${id}`).set(stepped(ADMIN, 'admin')).send({ active: true, reason: 'again' }).expect(400);
      expect(same.body.error.code).toBe('sponsored_no_change');
      await request(server).patch(`/api/v1/admin/sponsors/${randomUUID()}`).set(stepped(ADMIN, 'admin')).send({ active: false, reason: 'gone' }).expect(404);
      const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data).filter((d: Report) => d.eventType.startsWith('admin.sponsor'));
      expect(events.map((e: Report) => e.eventType)).toEqual(['admin.sponsor_created']);
      expect(events[0]).toMatchObject({ targetUserId: null, metadata: { reason: 'New sponsor', name: 'Oat Co.' } });
    });

    it('a supplement with vitamin K and a campaign that ends before it starts are refused; statistics are counts only', async () => {
      const server = app.getHttpServer();
      const product = await request(server).post('/api/v1/admin/sponsored-products').set(stepped(ADMIN, 'admin'))
        .send({ sponsorId: sponsors[0].id, name: 'K tablet', kind: 'supplement', portion: '1 tablet', amounts: { vitaminK: 90 }, reason: 'test' }).expect(400);
      expect(product.body.error.code).toBe('sponsored_product_amounts_invalid');
      const campaign = await request(server).post('/api/v1/admin/sponsor-campaigns').set(stepped(ADMIN, 'admin'))
        .send({ sponsorId: sponsors[0].id, name: 'Late', startsOn: '2027-02-01', endsOn: '2027-01-01', clickRateVnd: 500,
          productIds: ['5b000000-0000-4000-8000-000000000001'], reason: 'test' }).expect(400);
      expect(campaign.body.error.code).toBe('sponsor_campaign_dates_invalid');
      const products = await request(server).get('/api/v1/admin/sponsored-products').set(bearer(ADMIN, 'admin')).expect(200);
      expect(products.body.supplementNutrients).not.toContain('vitaminK');
      expect(products.body.items[0]).toMatchObject({ kind: 'food', portion: expect.any(String) });
      const stats = await request(server).get('/api/v1/admin/sponsor-stats?days=7').set(bearer(ADMIN, 'admin')).expect(200);
      expect(stats.body).toMatchObject({ days: 7, views: 0, clicks: 0, estimatedCommissionVnd: 0 });
      await request(server).get('/api/v1/admin/sponsor-stats?days=0').set(bearer(ADMIN, 'admin')).expect(400);
    });

    it('ch.142: a logo is uploaded as multipart behind a step-up, checked by its bytes and served publicly', async () => {
      const server = app.getHttpServer();
      const id = sponsors[0].id;
      const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const upload = (headers: Record<string, string>, file: Buffer, name: string, reason = 'new logo') => request(server)
        .put(`/api/v1/admin/sponsors/${id}/logo`).set(headers).field('reason', reason).attach('file', file, { filename: name, contentType: 'image/png' });
      await upload(bearer(randomUUID(), 'user'), PNG, 'a.png').expect(403);
      const noStep = await upload(bearer(ADMIN, 'admin'), PNG, 'a.png').expect(403);
      expect(noStep.body.error.code).toBe('step_up_required');
      // An SVG sent as image/png is refused by its bytes.
      const svg = await upload(stepped(ADMIN, 'admin'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.png').expect(400);
      expect(svg.body.error.code).toBe('sponsor_image_type_invalid');
      const big = await upload(stepped(ADMIN, 'admin'), Buffer.concat([PNG, Buffer.alloc(512 * 1024)]), 'big.png').expect(400);
      expect(big.body.error.code).toBe('sponsor_image_too_large');
      const noReason = await upload(stepped(ADMIN, 'admin'), PNG, 'a.png', '').expect(400);
      expect(noReason.body.error.code).toBe('validation_failed');
      const done = await upload(stepped(ADMIN, 'admin'), PNG, 'a.png').expect(200);
      const logoId = done.body.items.find((s: Report) => s.id === id).logoImageId;
      expect(logoId).toEqual(expect.any(String));
      const image = await request(server).get(`/api/v1/sponsored/images/${logoId}`).expect(200);
      expect(image.headers['content-type']).toBe('image/png');
      expect(image.headers['cache-control']).toContain('immutable');
      expect(image.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(image.body as Buffer, PNG)).toBe(0);
      await request(server).get(`/api/v1/sponsored/images/${randomUUID()}`).expect(404);
      // Website and contact: javascript: links are refused; the audit names the changed fields, not the contact.
      const js = await request(server).patch(`/api/v1/admin/sponsors/${id}`).set(stepped(ADMIN, 'admin'))
        .send({ websiteUrl: 'javascript:alert(1)', reason: 'site' }).expect(400);
      expect(js.body.error.code).toBe('validation_failed');
      await request(server).patch(`/api/v1/admin/sponsors/${id}`).set(stepped(ADMIN, 'admin'))
        .send({ websiteUrl: 'https://example.com/dairy', contactEmail: 'an@example.com', reason: 'site' }).expect(200);
      const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data);
      const last = events.filter((d: Report) => d.eventType === 'admin.sponsor_updated').at(-1);
      expect(last.metadata).toMatchObject({ fields: ['websiteUrl', 'contactEmail'] });
      expect(JSON.stringify(last.metadata)).not.toContain('an@example.com');
      expect(events.some((d: Report) => d.eventType === 'admin.sponsor_logo_set')).toBe(true);
    });

    it('sample pictures of scripts/sponsor-images (JPEG) go through the logo, product and campaign upload routes', async () => {
      const server = app.getHttpServer();
      const dir = join(__dirname, '..', 'scripts', 'sponsor-images', 'files');
      const read = (name: string) => readFileSync(join(dir, name));
      const campaignId = '5c000000-0000-4000-8000-0000000000aa';
      sponsorCampaigns.push({
        id: campaignId, sponsorId: sponsors[0].id, name: 'Dairy sample campaign', startsOn: new Date('2026-12-01'),
        endsOn: new Date('2027-12-31'), clickRateVnd: 0, productIds: [sponsoredProducts[0].id], disabledAt: null,
        imageId: null, createdAt: new Date('2026-12-01'), sponsor: { name: 'Sample Dairy Co.' },
      });
      const cases = [
        { url: `/api/v1/admin/sponsors/${sponsors[0].id}/logo`, file: 'logo-sample-dairy-co.jpg', field: 'logoImageId', id: sponsors[0].id },
        { url: `/api/v1/admin/sponsored-products/${sponsoredProducts[0].id}/image`, file: 'product-calcium-added-skim-milk.jpg', field: 'imageId', id: sponsoredProducts[0].id },
        { url: `/api/v1/admin/sponsor-campaigns/${campaignId}/image`, file: 'campaign-dairy-sample-campaign.jpg', field: 'imageId', id: campaignId },
      ];
      for (const c of cases) {
        const bytes = read(c.file);
        expect(bytes.length).toBeLessThanOrEqual(512 * 1024);
        await request(server).put(c.url).set(bearer(ADMIN, 'admin')).field('reason', 'sample picture')
          .attach('file', bytes, { filename: c.file, contentType: 'image/jpeg' }).expect(403);
        const done = await request(server).put(c.url).set(stepped(ADMIN, 'admin')).field('reason', 'sample picture')
          .attach('file', bytes, { filename: c.file, contentType: 'image/jpeg' }).expect(200);
        const imageId = done.body.items.find((row: Report) => row.id === c.id)[c.field];
        expect(imageId).toEqual(expect.any(String));
        const served = await request(server).get(`/api/v1/sponsored/images/${imageId}`).expect(200);
        expect(served.headers['content-type']).toBe('image/jpeg');
        expect(Buffer.compare(served.body as Buffer, bytes)).toBe(0);
      }
      const events = prismaMock.auditEvent.create.mock.calls.map((call: any[]) => call[0].data.eventType);
      expect(events).toEqual(expect.arrayContaining([
        'admin.sponsor_logo_set', 'admin.sponsored_product_image_set', 'admin.sponsor_campaign_image_set',
      ]));
    });

    it('ch.157: on by default for Free accounts, which can turn them off; guests have none; Offers are Premium only', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/sponsored/settings').expect(401);
      const user = randomUUID();
      const first = await request(server).get('/api/v1/sponsored/settings').set(bearer(user, 'user')).expect(200);
      expect(first.body).toEqual({ enabled: true, disabledAt: null, tier: 'free' });
      const off = await request(server).put('/api/v1/sponsored/settings').set(bearer(user, 'user')).send({ enabled: false }).expect(200);
      expect(off.body).toMatchObject({ enabled: false, tier: 'free' });
      expect(typeof off.body.disabledAt).toBe('string');
      const on = await request(server).put('/api/v1/sponsored/settings').set(bearer(user, 'user')).send({ enabled: true }).expect(200);
      expect(on.body).toEqual({ enabled: true, disabledAt: null, tier: 'free' });
      await request(server).put('/api/v1/sponsored/settings').set(bearer(user, 'user')).send({ enabled: 'yes' }).expect(400);
      const offers = await request(server).get('/api/v1/sponsored/offers').set(bearer(user, 'user')).expect(200);
      expect(offers.body).toEqual({ status: 'free', items: [], leftOut: 0 });
      const wrong = await request(server).post('/api/v1/sponsored/events').set(bearer(user, 'user'))
        .send({ productId: randomUUID(), campaignId: randomUUID(), placement: 'offers', kind: 'view' }).expect(403);
      expect(wrong.body.error.code).toBe('sponsored_placement_not_allowed');
    });
  });
});
