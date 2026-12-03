import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthService } from '../auth/auth.service';
import { EmailVerificationOutbox } from '../auth/email-verification-outbox';
import { PrismaService } from '../prisma/prisma.service';
import { AdminEmailService, ineligibleReason } from './admin-email.service';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const DEAD = '44444444-4444-4444-8444-444444444444';
const NEW_ID = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-11-26T12:00:00.000Z');
const EARLIER = new Date('2026-11-26T10:00:00.000Z');

type User = { emailDisplay: string | null; emailNormalized: string; isActive: boolean; emailVerifiedAt: Date | null };
const unverified: User = { emailDisplay: 'Bob@Example.com', emailNormalized: 'bob@example.com', isActive: true, emailVerifiedAt: null };

function outboxRow(over: Partial<Record<string, unknown>> = {}, user: User = unverified) {
  return {
    id: DEAD, userId: USER, messageType: 'verify_email', status: 'dead_letter', attemptCount: 5, maxAttempts: 5,
    lastErrorCode: 'smtp_auth', createdAt: EARLIER, updatedAt: EARLIER, nextAttemptAt: EARLIER, finishedAt: EARLIER,
    payloadExpiresAt: new Date(EARLIER.getTime() + 86_400_000), payloadPurgedAt: EARLIER, user, ...over,
  };
}

function setup(row: ReturnType<typeof outboxRow> | null, newer: { id: string; status: string } | null = null) {
  const tx = {
    emailOutbox: {
      findUnique: jest.fn().mockResolvedValue(row),
      findFirst: jest.fn().mockResolvedValue(newer),
    },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((arg: unknown, opts?: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      expect(opts).toEqual({ isolationLevel: 'Serializable' });
      return (arg as (t: unknown) => Promise<unknown>)(tx);
    }),
    emailOutbox: {
      count: jest.fn(),
      findMany: jest.fn(),
      groupBy: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue(
        outboxRow({ id: NEW_ID, status: 'pending', attemptCount: 0, lastErrorCode: null, createdAt: NOW, finishedAt: null, payloadPurgedAt: null }),
      ),
    },
  };
  const auth = {
    ensureEmailDeliveryAvailable: jest.fn(),
    issueVerificationEmail: jest.fn().mockResolvedValue(NEW_ID),
    issuePasswordResetEmail: jest.fn().mockResolvedValue(NEW_ID),
  };
  const service = new AdminEmailService(prisma as unknown as PrismaService, auth as unknown as AuthService);
  return { tx, prisma, auth, service };
}

async function rejection(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { getStatus(): number; getResponse(): Record<string, unknown> };
  }
  throw new Error('expected a rejection');
}

describe('AdminEmailService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  describe('list', () => {
    it('never selects the payload and marks only unsuperseded, eligible failures as resendable', async () => {
      const { prisma, service } = setup(null);
      const verified = { ...unverified, emailVerifiedAt: EARLIER };
      const rows = [
        outboxRow(),                                                        // dead, eligible
        outboxRow({ id: 'b', status: 'sent', sentAt: EARLIER }),            // sent
        outboxRow({ id: 'c', status: 'expired', messageType: 'password_reset' }), // superseded below
        outboxRow({ id: 'd' }, verified),                                   // already verified
      ];
      prisma.emailOutbox.count.mockResolvedValue(4);
      prisma.emailOutbox.findMany
        .mockResolvedValueOnce(rows)
        .mockResolvedValueOnce([{ userId: USER, messageType: 'password_reset', createdAt: NOW }]);

      const result = await service.list({ status: undefined, limit: 10 });

      const select = prisma.emailOutbox.findMany.mock.calls[0][0].select;
      expect(Object.keys(select)).not.toEqual(expect.arrayContaining(['payloadCiphertext']));
      expect(select).not.toHaveProperty('payloadNonce');
      expect(select).not.toHaveProperty('wrappedDataKey');
      expect(result).toMatchObject({ page: 1, limit: 10, total: 4 });
      expect(result.items.map((i) => [i.id, i.resendable])).toEqual([
        [DEAD, true], ['b', false], ['c', false], ['d', false],
      ]);
      expect(result.items[0]).toMatchObject({ email: 'Bob@Example.com', payloadPurged: true, lastErrorCode: 'smtp_auth' });
      expect(JSON.stringify(result)).not.toMatch(/ciphertext|rawToken|tokenHash|wrapped/i);
    });

    it('passes the filters to the query', async () => {
      const { prisma, service } = setup(null);
      prisma.emailOutbox.count.mockResolvedValue(0);
      prisma.emailOutbox.findMany.mockResolvedValue([]);
      await service.list({ status: 'dead_letter', type: 'password_reset', userId: USER, page: 3, limit: 5 });
      expect(prisma.emailOutbox.findMany.mock.calls[0][0]).toMatchObject({
        where: { status: 'dead_letter', messageType: 'password_reset', userId: USER }, skip: 10, take: 5,
      });
      expect(prisma.emailOutbox.findMany).toHaveBeenCalledTimes(1); // no supersede lookup for an empty page
    });
  });

  it('summary reports every status (0 when absent) and dead_letter error codes by frequency', async () => {
    const { prisma, service } = setup(null);
    prisma.emailOutbox.groupBy
      .mockResolvedValueOnce([{ status: 'sent', _count: { _all: 7 } }, { status: 'dead_letter', _count: { _all: 3 } }])
      .mockResolvedValueOnce([
        { lastErrorCode: 'smtp_auth', _count: { _all: 1, lastErrorCode: 1 } },
        { lastErrorCode: 'smtp_rejected', _count: { _all: 2, lastErrorCode: 2 } },
      ]);
    prisma.emailOutbox.count.mockResolvedValue(2);
    prisma.emailOutbox.findFirst.mockResolvedValue({ createdAt: EARLIER });

    const summary = await service.summary(NOW);

    expect(summary.byStatus).toEqual({
      pending: 0, processing: 0, retry_wait: 0, sent: 7, dead_letter: 3, expired: 0, cancelled: 0,
    });
    expect(summary.deadLetterErrors).toEqual([{ code: 'smtp_rejected', count: 2 }, { code: 'smtp_auth', count: 1 }]);
    expect(summary).toMatchObject({ deadLetterLast24h: 2, oldestWaitingAt: EARLIER.toISOString() });
    expect(prisma.emailOutbox.count.mock.calls[0][0].where.finishedAt.gte).toEqual(new Date(NOW.getTime() - 86_400_000));
  });

  describe('resend', () => {
    it('issues a new verification link in a Serializable transaction and audits the reason', async () => {
      const { tx, auth, service } = setup(outboxRow());
      const result = await service.resend(ADMIN, DEAD, 'SMTP password fixed');

      expect(auth.issueVerificationEmail).toHaveBeenCalledWith(tx, USER, 'Bob@Example.com', NOW);
      expect(auth.issuePasswordResetEmail).not.toHaveBeenCalled();
      expect(tx.emailOutbox.findFirst.mock.calls[0][0].where).toEqual({
        userId: USER, messageType: 'verify_email', createdAt: { gt: EARLIER },
      });
      expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
        actorUserId: ADMIN, targetUserId: USER, eventType: 'admin.email_resent', outcome: 'success',
        metadata: {
          reason: 'SMTP password fixed', outboxId: DEAD, newOutboxId: NEW_ID,
          messageType: 'verify_email', previousStatus: 'dead_letter', previousErrorCode: 'smtp_auth',
        },
      });
      expect(result.previousOutboxId).toBe(DEAD);
      expect(result.outbox).toMatchObject({ id: NEW_ID, status: 'pending', resendable: false, payloadPurged: false });
    });

    it('uses the password reset path for password_reset messages of a verified account', async () => {
      const { tx, auth, service } = setup(
        outboxRow({ messageType: 'password_reset', status: 'expired' }, { ...unverified, emailDisplay: null, emailVerifiedAt: EARLIER }),
      );
      await service.resend(ADMIN, DEAD, 'user asked again');
      expect(auth.issuePasswordResetEmail).toHaveBeenCalledWith(tx, USER, 'bob@example.com', NOW);
    });

    it('rejects unknown, non-failed, superseded and ineligible messages without issuing a token', async () => {
      const cases: [ReturnType<typeof outboxRow> | null, { id: string; status: string } | null, number, string, unknown][] = [
        [null, null, 404, 'outbox_not_found', undefined],
        [outboxRow({ status: 'sent' }), null, 409, 'outbox_not_resendable', { status: 'sent' }],
        [outboxRow({ status: 'retry_wait' }), null, 409, 'outbox_not_resendable', { status: 'retry_wait' }],
        [outboxRow(), { id: NEW_ID, status: 'sent' }, 409, 'outbox_superseded', { newerOutboxId: NEW_ID, newerStatus: 'sent' }],
        [outboxRow({}, { ...unverified, isActive: false }), null, 409, 'outbox_recipient_ineligible', { reason: 'account_disabled' }],
        [outboxRow({}, { ...unverified, emailVerifiedAt: EARLIER }), null, 409, 'outbox_recipient_ineligible', { reason: 'already_verified' }],
        [outboxRow({ messageType: 'password_reset' }), null, 409, 'outbox_recipient_ineligible', { reason: 'not_verified' }],
      ];
      for (const [row, newer, status, code, details] of cases) {
        const { tx, auth, service } = setup(row, newer);
        const error = await rejection(service.resend(ADMIN, DEAD, 'retry please'));
        expect(error).toBeInstanceOf(status === 404 ? NotFoundException : ConflictException);
        expect(error.getStatus()).toBe(status);
        expect(error.getResponse()).toMatchObject({ code, ...(details ? { details } : {}) });
        expect(auth.issueVerificationEmail).not.toHaveBeenCalled();
        expect(auth.issuePasswordResetEmail).not.toHaveBeenCalled();
        expect(tx.auditEvent.create).not.toHaveBeenCalled();
      }
    });

    it('fails with 503 before touching the database when delivery is unavailable', async () => {
      const { prisma, auth, service } = setup(outboxRow());
      auth.ensureEmailDeliveryAvailable.mockImplementation(() => {
        throw new ServiceUnavailableException({ code: 'email_delivery_unavailable', message: 'x' });
      });
      await expect(service.resend(ADMIN, DEAD, 'retry please')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('maps a serialization failure to 409 concurrent_change', async () => {
      const { prisma, service } = setup(outboxRow());
      prisma.$transaction.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' }),
      );
      const error = await rejection(service.resend(ADMIN, DEAD, 'retry please'));
      expect(error.getResponse()).toMatchObject({ code: 'concurrent_change' });
    });
  });

  it('ineligibleReason follows the self-service rules', () => {
    expect(ineligibleReason('verify_email', { isActive: true, emailVerifiedAt: null })).toBeNull();
    expect(ineligibleReason('password_reset', { isActive: true, emailVerifiedAt: NOW })).toBeNull();
    expect(ineligibleReason('password_reset', { isActive: false, emailVerifiedAt: NOW })).toBe('account_disabled');
  });
});

describe('AuthService.ensureEmailDeliveryAvailable', () => {
  it('turns the outbox refusal into 503 email_delivery_unavailable', () => {
    const outbox = { ensureAvailable: () => { throw new ServiceUnavailableException(); } } as unknown as EmailVerificationOutbox;
    const auth = new AuthService({} as never, {} as never, {} as never, outbox);
    let error: ServiceUnavailableException | undefined;
    try {
      auth.ensureEmailDeliveryAvailable();
    } catch (e) {
      error = e as ServiceUnavailableException;
    }
    expect(error?.getStatus()).toBe(503);
    expect(error?.getResponse()).toMatchObject({ code: 'email_delivery_unavailable' });
  });
});
