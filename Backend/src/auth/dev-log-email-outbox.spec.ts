import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DevLogEmailVerificationOutbox } from './dev-log-email-outbox';

describe('DevLogEmailVerificationOutbox', () => {
  const message = {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    recipient: 'dev@example.com',
    rawToken: 'raw-token-value',
    expiresAt: new Date('2026-01-03T00:00:00.000Z'),
  };

  afterEach(() => jest.restoreAllMocks());

  it('is unavailable outside development', async () => {
    const outbox = new DevLogEmailVerificationOutbox('production');
    const tx = { emailOutbox: { create: jest.fn() } };
    expect(() => outbox.ensureAvailable()).toThrow(ServiceUnavailableException);
    await expect(
      outbox.enqueueVerification(tx as unknown as Prisma.TransactionClient, message),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(tx.emailOutbox.create).not.toHaveBeenCalled();
  });

  it('records a sent, payload-purged outbox row and logs the token', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const outbox = new DevLogEmailVerificationOutbox('development');
    const tx = { emailOutbox: { create: jest.fn().mockResolvedValue({}) } };

    expect(() => outbox.ensureAvailable()).not.toThrow();
    await outbox.enqueueVerification(tx as unknown as Prisma.TransactionClient, message);

    const data = tx.emailOutbox.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      id: message.id,
      userId: message.userId,
      messageType: 'verify_email',
      status: 'sent',
      payloadExpiresAt: message.expiresAt,
    });
    expect(data.payloadPurgedAt).toBeInstanceOf(Date);
    expect(data.sentAt).toBeInstanceOf(Date);
    expect(data.finishedAt).toBeInstanceOf(Date);
    // The raw token is never written to the database.
    expect(JSON.stringify(data)).not.toContain(message.rawToken);
    expect(warn.mock.calls[0][0]).toContain(message.rawToken);
    expect(warn.mock.calls[0][0]).toContain('DEV ONLY');
  });
});
