import { Prisma, PrismaClient } from '@prisma/client';
import {
  ProvisioningError,
  provisionAccount,
  validateProvisionInput,
} from './account-provisioning';

function fakePrisma() {
  const tx = {
    user: { create: jest.fn().mockResolvedValue({}) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((cb: (t: Prisma.TransactionClient) => Promise<unknown>) =>
      cb(tx as unknown as Prisma.TransactionClient),
    ),
  };
  return { tx, prisma: prisma as unknown as Pick<PrismaClient, '$transaction'> };
}

const NOW = new Date('2026-11-25T00:00:00.000Z');

describe('provisionAccount', () => {
  it('creates a verified admin with a hashed password and an audit event', async () => {
    const { tx, prisma } = fakePrisma();
    const hash = jest.fn().mockResolvedValue('$argon2id$hash');
    const result = await provisionAccount(
      prisma,
      hash,
      { email: '  Admin@Example.COM ', password: 'correct horse battery 1!', role: 'admin' },
      NOW,
    );

    expect(hash).toHaveBeenCalledWith('correct horse battery 1!');
    const user = tx.user.create.mock.calls[0][0].data;
    expect(user).toMatchObject({
      emailNormalized: 'admin@example.com',
      emailDisplay: 'Admin@Example.COM',
      passwordHash: '$argon2id$hash',
      role: 'admin',
      isActive: true,
      emailVerifiedAt: NOW,
    });
    expect(JSON.stringify(user)).not.toContain('correct horse battery 1!');
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      targetUserId: user.id,
      eventType: 'account.provisioned_by_operator',
      outcome: 'success',
    });
    expect(result).toEqual({ id: user.id, email: 'admin@example.com', role: 'admin' });
  });

  it('refuses to touch an existing e-mail', async () => {
    const { tx, prisma } = fakePrisma();
    tx.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.19.3' }),
    );
    await expect(
      provisionAccount(prisma, async () => 'h', { email: 'a@b.co', password: 'abcdef1!', role: 'user' }),
    ).rejects.toThrow('already exists');
  });

  it.each([
    { email: 'not-an-email', password: 'abcdef1!', role: 'user' },
    { email: 'a@b.co', password: 'short', role: 'user' },
    { email: 'a@b.co', password: ' '.repeat(12), role: 'user' },
    { email: 'a@b.co', password: 'long enough but plain', role: 'user' },
    { email: 'a@b.co', password: 'abcdef1!', role: 'superuser' },
  ])('rejects invalid input %#', (input) => {
    expect(() => validateProvisionInput(input as never)).toThrow(ProvisioningError);
  });
});
