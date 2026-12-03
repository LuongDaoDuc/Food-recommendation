import { validateEnvironment } from '../config/environment.validation';
import { DAY_MS } from './guest-session.service';
import { DEFAULT_SESSION_RETENTION_DAYS, SessionCleanupService } from './session-cleanup.service';

const NOW = new Date('2026-12-02T08:00:00.000Z');

function makePrisma(counts = { sessions: 2, verification: 1, reset: 3 }) {
  return {
    session: { deleteMany: jest.fn().mockResolvedValue({ count: counts.sessions }) },
    emailVerificationToken: { deleteMany: jest.fn().mockResolvedValue({ count: counts.verification }) },
    passwordResetToken: { deleteMany: jest.fn().mockResolvedValue({ count: counts.reset }) },
  };
}
const defaults = { get: (_key: string, fallback: unknown) => fallback };

describe('session and token cleanup (chapter 89)', () => {
  it('SESSION_RETENTION_DAYS defaults to 30 and accepts 1-3650 integers only', () => {
    expect(DEFAULT_SESSION_RETENTION_DAYS).toBe(30);
    expect(validateEnvironment({}).SESSION_RETENTION_DAYS).toBe(30);
    expect(validateEnvironment({ SESSION_RETENTION_DAYS: '180' }).SESSION_RETENTION_DAYS).toBe(180);
    for (const bad of ['', '0', '-1', '3651', '30.5', 'abc']) {
      expect(() => validateEnvironment({ SESSION_RETENTION_DAYS: bad })).toThrow('SESSION_RETENTION_DAYS');
    }
  });

  it('deletes sessions and tokens that ended more than 30 days ago, nothing else', async () => {
    const prisma = makePrisma();
    const cleanup = new SessionCleanupService(prisma as never, defaults as never);
    expect(await cleanup.runOnce(NOW)).toEqual({ sessions: 2, emailVerificationTokens: 1, passwordResetTokens: 3 });

    const cutoff = new Date(NOW.getTime() - 30 * DAY_MS);
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ absoluteExpiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    });
    const tokenWhere = {
      where: { OR: [{ expiresAt: { lt: cutoff } }, { consumedAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    };
    expect(prisma.emailVerificationToken.deleteMany).toHaveBeenCalledWith(tokenWhere);
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledWith(tokenWhere);
  });

  it('uses SESSION_RETENTION_DAYS when set', async () => {
    const prisma = makePrisma();
    const cleanup = new SessionCleanupService(prisma as never, { get: () => 7 } as never);
    await cleanup.runOnce(NOW);
    const cutoff = new Date(NOW.getTime() - 7 * DAY_MS);
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ absoluteExpiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    });
  });

  it('never matches an active session: no condition on users, creation or last use', () => {
    const where = SessionCleanupService.filters(NOW);
    const keys = JSON.stringify(where);
    for (const field of ['userId', 'createdAt', 'lastUsedAt', 'user']) {
      expect(keys).not.toContain(`"${field}"`);
    }
    // A session revoked = null and expiring in the future matches neither branch.
    expect(where.session.OR).toEqual([{ absoluteExpiresAt: { lt: NOW } }, { revokedAt: { lt: NOW } }]);
  });

  it('never throws: a failed run returns zero counts', async () => {
    const prisma = makePrisma();
    prisma.session.deleteMany.mockRejectedValueOnce(new Error('db down'));
    const cleanup = new SessionCleanupService(prisma as never, defaults as never);
    await expect(cleanup.runOnce(NOW)).resolves.toEqual({
      sessions: 0, emailVerificationTokens: 0, passwordResetTokens: 0,
    });
  });
});
