import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { buildActionLink, renderEmail } from './email-templates';
import { EncryptedEmailOutbox, OUTBOX_MAX_ATTEMPTS } from './encrypted-email-outbox';
import { backoffMs, EmailDeliveryContext, EmailOutboxWorker } from './email-outbox-worker.service';
import { classifyDeliveryError, MailTransport } from './mail-transport';
import { OutboxCrypto, OutboxDecryptError, parseOutboxKey } from './outbox-crypto';

const OUTBOX_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const RAW_TOKEN = 'raw-token-value-AbC_123';
const RECIPIENT = 'Alice@Example.com';

describe('OutboxCrypto', () => {
  const crypto = new OutboxCrypto(randomBytes(32), 'test-key');

  it('round-trips the payload and never contains the plaintext', () => {
    const sealed = crypto.encrypt(OUTBOX_ID, 'verify_email', { recipient: RECIPIENT, rawToken: RAW_TOKEN });
    const stored = Buffer.concat([sealed.payloadCiphertext, sealed.wrappedDataKey]).toString('latin1');
    expect(stored).not.toContain(RAW_TOKEN);
    expect(stored).not.toContain(RECIPIENT);
    expect(sealed.payloadNonce).toHaveLength(12);
    expect(sealed.wrappedDataKey).toHaveLength(12 + 32 + 16);
    // A payload sealed before ch.95 has no language: it is sent in English.
    expect(crypto.decrypt(OUTBOX_ID, 'verify_email', sealed)).toEqual({ recipient: RECIPIENT, rawToken: RAW_TOKEN, language: 'en' });
  });

  it('keeps the e-mail language inside the sealed payload (ch.95)', () => {
    const sealed = crypto.encrypt(OUTBOX_ID, 'verify_email', { recipient: RECIPIENT, rawToken: RAW_TOKEN, language: 'vi' });
    expect(crypto.decrypt(OUTBOX_ID, 'verify_email', sealed).language).toBe('vi');
  });

  it('uses a fresh data key and nonce per message', () => {
    const a = crypto.encrypt(OUTBOX_ID, 'verify_email', { recipient: RECIPIENT, rawToken: RAW_TOKEN });
    const b = crypto.encrypt(OUTBOX_ID, 'verify_email', { recipient: RECIPIENT, rawToken: RAW_TOKEN });
    expect(a.payloadCiphertext.equals(b.payloadCiphertext)).toBe(false);
    expect(a.wrappedDataKey.equals(b.wrappedDataKey)).toBe(false);
  });

  it('rejects a ciphertext moved to another row, type, key or tampered with', () => {
    const sealed = crypto.encrypt(OUTBOX_ID, 'password_reset', { recipient: RECIPIENT, rawToken: RAW_TOKEN });
    expect(() => crypto.decrypt(USER_ID, 'password_reset', sealed)).toThrow(OutboxDecryptError);
    expect(() => crypto.decrypt(OUTBOX_ID, 'verify_email', sealed)).toThrow(OutboxDecryptError);
    expect(() => new OutboxCrypto(randomBytes(32), 'test-key').decrypt(OUTBOX_ID, 'password_reset', sealed)).toThrow(
      OutboxDecryptError,
    );
    expect(() => crypto.decrypt(OUTBOX_ID, 'password_reset', { ...sealed, encryptionKeyId: 'other' })).toThrow(
      OutboxDecryptError,
    );
    const tampered = Buffer.from(sealed.payloadCiphertext);
    tampered[0] ^= 1;
    expect(() => crypto.decrypt(OUTBOX_ID, 'password_reset', { ...sealed, payloadCiphertext: tampered })).toThrow(
      OutboxDecryptError,
    );
  });

  it('parses base64 and hex master keys of exactly 32 bytes', () => {
    expect(parseOutboxKey(Buffer.alloc(32, 1).toString('base64'))).toHaveLength(32);
    expect(parseOutboxKey('0f'.repeat(32))).toHaveLength(32);
    expect(() => parseOutboxKey(Buffer.alloc(31).toString('base64'))).toThrow('32 bytes');
  });
});

describe('email templates', () => {
  it('builds web links that keep a sub-path and encode the token', () => {
    expect(buildActionLink('http://localhost:5173', 'verify_email', 'a+b/c')).toBe(
      'http://localhost:5173/verify-email?token=a%2Bb%2Fc',
    );
    expect(buildActionLink('https://x.example.com/app/', 'password_reset', 'tok')).toBe(
      'https://x.example.com/app/reset-password?token=tok',
    );
  });

  it('renders English bodies with the link, expiry and escaped HTML', () => {
    const email = renderEmail('password_reset', {
      publicUrl: 'https://app.example.com',
      rawToken: RAW_TOKEN,
      expiresAt: new Date('2026-11-26T03:30:00Z'),
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    expect(email.subject).toContain('Reset your password');
    expect(email.text).toContain(`https://app.example.com/reset-password?token=${RAW_TOKEN}`);
    expect(email.text).toContain('30 minutes');
    expect(email.text).toContain('10:30'); // 03:30 UTC = 10:30 in Asia/Ho_Chi_Minh
    expect(email.html).toContain('lang="en"');
    expect(email.html).toContain('no-referrer');

    const hostile = renderEmail('verify_email', {
      publicUrl: 'https://app.example.com',
      rawToken: '<script>x</script>',
      expiresAt: new Date(),
      timeZone: 'UTC',
    });
    expect(hostile.html).not.toContain('<script>');
  });

  it('renders Vietnamese bodies when asked, English for unknown languages (ch.95)', () => {
    const options = {
      publicUrl: 'https://app.example.com',
      rawToken: RAW_TOKEN,
      expiresAt: new Date('2026-11-26T03:30:00Z'),
      timeZone: 'Asia/Ho_Chi_Minh',
    };
    const vi = renderEmail('verify_email', { ...options, language: 'vi' });
    expect(vi.subject).toContain('Xác minh địa chỉ email');
    expect(vi.text).toContain('24 giờ');
    expect(vi.text).toContain('10:30');
    expect(vi.text).toContain(`https://app.example.com/verify-email?token=${RAW_TOKEN}`);
    expect(vi.html).toContain('lang="vi"');
    const reset = renderEmail('password_reset', { ...options, language: 'vi' });
    expect(reset.subject).toContain('Đặt lại mật khẩu');
    expect(reset.text).toContain('30 phút');
    const unknown = renderEmail('verify_email', { ...options, language: 'fr' as never });
    expect(unknown.subject).toContain('Verify your email address');
  });
});

describe('classifyDeliveryError', () => {
  it.each([
    [{ responseCode: 550, code: 'EENVELOPE' }, 'smtp_550', true],
    [{ responseCode: 421 }, 'smtp_421', false],
    [{ responseCode: 451 }, 'smtp_451', false],
    [{ code: 'ECONNECTION' }, 'econnection', false],
    [{ code: 'EAUTH' }, 'eauth', false],
    [{ code: 'EENVELOPE' }, 'eenvelope', true],
    [new Error('boom'), 'send_failed', false],
  ])('%p -> %s', (error, code, permanent) => {
    expect(classifyDeliveryError(error)).toEqual({ code, permanent });
  });
});

describe('EncryptedEmailOutbox', () => {
  it('writes a pending, encrypted row without the raw token', async () => {
    const crypto = new OutboxCrypto(randomBytes(32), 'k1');
    const tx = { emailOutbox: { create: jest.fn().mockResolvedValue({}) } };
    const outbox = new EncryptedEmailOutbox(crypto);
    expect(() => outbox.ensureAvailable()).not.toThrow();
    const expiresAt = new Date(Date.now() + 60_000);
    await outbox.enqueuePasswordReset(tx as unknown as Prisma.TransactionClient, {
      id: OUTBOX_ID,
      userId: USER_ID,
      recipient: RECIPIENT,
      rawToken: RAW_TOKEN,
      expiresAt,
    });
    const data = tx.emailOutbox.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      id: OUTBOX_ID,
      userId: USER_ID,
      messageType: 'password_reset',
      status: 'pending',
      attemptCount: 0,
      maxAttempts: OUTBOX_MAX_ATTEMPTS,
      payloadExpiresAt: expiresAt,
      encryptionKeyId: 'k1',
      encryptionKeyVersion: '1',
    });
    expect(data.payloadPurgedAt).toBeUndefined();
    expect(Buffer.concat([data.payloadCiphertext, data.wrappedDataKey]).toString('latin1')).not.toContain(RAW_TOKEN);
    expect(crypto.decrypt(OUTBOX_ID, 'password_reset', data)).toEqual({ recipient: RECIPIENT, rawToken: RAW_TOKEN, language: 'en' });
  });
});

describe('EmailOutboxWorker', () => {
  const crypto = new OutboxCrypto(randomBytes(32), 'k1');
  let transport: { send: jest.Mock; close: jest.Mock };
  let prisma: {
    $executeRaw: jest.Mock;
    $queryRaw: jest.Mock;
    emailOutbox: { updateMany: jest.Mock; findUnique: jest.Mock };
    emailVerificationToken: { findUnique: jest.Mock };
    passwordResetToken: { findUnique: jest.Mock };
  };
  let worker: EmailOutboxWorker;

  function claimed(overrides: Partial<Record<string, unknown>> = {}) {
    const type = (overrides.message_type as 'verify_email' | 'password_reset') ?? 'verify_email';
    const sealed = crypto.encrypt(OUTBOX_ID, type, { recipient: RECIPIENT, rawToken: RAW_TOKEN });
    return {
      id: OUTBOX_ID,
      message_type: type,
      attempt_count: 1,
      max_attempts: 5,
      payload_ciphertext: sealed.payloadCiphertext,
      payload_nonce: sealed.payloadNonce,
      wrapped_data_key: sealed.wrappedDataKey,
      encryption_key_id: sealed.encryptionKeyId,
      payload_expires_at: new Date('2026-11-27T00:00:00Z'),
      ...overrides,
    };
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    transport = { send: jest.fn().mockResolvedValue(undefined), close: jest.fn() };
    prisma = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      emailOutbox: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ user: { isActive: true, emailPreference: { planReminder: true } } }),
      },
      emailVerificationToken: { findUnique: jest.fn().mockResolvedValue({ consumedAt: null, revokedAt: null }) },
      passwordResetToken: { findUnique: jest.fn().mockResolvedValue({ consumedAt: null, revokedAt: null }) },
    };
    const context: EmailDeliveryContext = {
      crypto,
      transport: transport as unknown as MailTransport,
      publicUrl: 'http://localhost:5173',
      timeZone: 'Asia/Ho_Chi_Minh',
      intervalMs: 5000,
    };
    worker = new EmailOutboxWorker(prisma as never, context);
  });

  afterEach(() => jest.restoreAllMocks());

  it('is idle without a delivery context', async () => {
    const idle = new EmailOutboxWorker(prisma as never, null);
    expect(idle.enabled).toBe(false);
    await expect(idle.runOnce()).resolves.toMatchObject({ sent: 0 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('sends a claimed row, then purges its payload and releases the lease', async () => {
    prisma.$queryRaw.mockResolvedValue([claimed()]);
    const result = await worker.runOnce();
    expect(result.sent).toBe(1);
    expect(transport.send).toHaveBeenCalledTimes(1);
    const [to, email] = transport.send.mock.calls[0];
    expect(to).toBe(RECIPIENT);
    expect(email.text).toContain(`http://localhost:5173/verify-email?token=${RAW_TOKEN}`);
    const update = prisma.emailOutbox.updateMany.mock.calls[0][0];
    expect(update.where).toMatchObject({ id: OUTBOX_ID, status: 'processing' });
    expect(update.where.leaseOwner).toEqual(expect.any(String));
    expect(update.data).toMatchObject({
      status: 'sent',
      leaseOwner: null,
      leaseExpiresAt: null,
      payloadCiphertext: null,
      payloadNonce: null,
      wrappedDataKey: null,
    });
    expect(update.data.sentAt).toBeInstanceOf(Date);
    expect(update.data.payloadPurgedAt).toBeInstanceOf(Date);
    expect(update.data.finishedAt).toBeInstanceOf(Date);
  });

  it('runs housekeeping (stale leases, exhausted leases, expiry) before claiming', async () => {
    prisma.$executeRaw.mockResolvedValueOnce(2).mockResolvedValueOnce(1).mockResolvedValueOnce(3);
    const result = await worker.runOnce();
    expect(result).toMatchObject({ reclaimed: 2, deadLettered: 1, expired: 3 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const claimSql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(claimSql).toContain('FOR UPDATE SKIP LOCKED');
  });

  it('retries a transient failure with backoff and keeps the payload', async () => {
    prisma.$queryRaw.mockResolvedValue([claimed({ attempt_count: 2 })]);
    transport.send.mockRejectedValue(Object.assign(new Error('down'), { code: 'ECONNECTION' }));
    const before = Date.now();
    const result = await worker.runOnce();
    expect(result.retried).toBe(1);
    const data = prisma.emailOutbox.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: 'retry_wait', leaseOwner: null, lastErrorCode: 'econnection' });
    expect(data.payloadCiphertext).toBeUndefined();
    expect(data.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(backoffMs(2));
  });

  it('dead-letters a permanent SMTP rejection or the last attempt', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([claimed()]);
    transport.send.mockRejectedValueOnce(Object.assign(new Error('no such user'), { responseCode: 550 }));
    await expect(worker.runOnce()).resolves.toMatchObject({ deadLettered: 1 });
    expect(prisma.emailOutbox.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'dead_letter',
      lastErrorCode: 'smtp_550',
      payloadCiphertext: null,
    });

    prisma.$queryRaw.mockResolvedValueOnce([claimed({ attempt_count: 5 })]);
    transport.send.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    await expect(worker.runOnce()).resolves.toMatchObject({ deadLettered: 1 });
    expect(prisma.emailOutbox.updateMany.mock.calls[1][0].data).toMatchObject({ status: 'dead_letter' });
  });

  it('cancels a row whose token was revoked (newer resend) without sending', async () => {
    prisma.$queryRaw.mockResolvedValue([claimed({ message_type: 'password_reset' })]);
    prisma.passwordResetToken.findUnique.mockResolvedValue({ consumedAt: null, revokedAt: new Date() });
    await expect(worker.runOnce()).resolves.toMatchObject({ cancelled: 1, sent: 0 });
    expect(transport.send).not.toHaveBeenCalled();
    expect(prisma.emailOutbox.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'cancelled',
      lastErrorCode: 'token_inactive',
      payloadCiphertext: null,
    });
  });

  it('sends a meal plan reminder while it is on, and cancels it once turned off (ch.151)', async () => {
    const reminder = () => {
      const sealed = crypto.encrypt(OUTBOX_ID, 'plan_reminder', {
        recipient: RECIPIENT, rawToken: '', language: 'vi', planStart: '2026-12-15',
      });
      return claimed({
        message_type: 'plan_reminder', payload_ciphertext: sealed.payloadCiphertext, payload_nonce: sealed.payloadNonce,
        wrapped_data_key: sealed.wrappedDataKey, encryption_key_id: sealed.encryptionKeyId,
      });
    };
    prisma.$queryRaw.mockResolvedValueOnce([reminder()]);
    await expect(worker.runOnce()).resolves.toMatchObject({ sent: 1 });
    const [, email] = transport.send.mock.calls[0];
    expect(email.subject).toContain('ngày cuối của thực đơn');
    expect(email.text).toContain('http://localhost:5173/meal-plans');

    prisma.emailOutbox.findUnique.mockResolvedValueOnce({ user: { isActive: true, emailPreference: { planReminder: false } } });
    prisma.$queryRaw.mockResolvedValueOnce([reminder()]);
    await expect(worker.runOnce()).resolves.toMatchObject({ cancelled: 1, sent: 0 });
    expect(transport.send).toHaveBeenCalledTimes(1);
  });

  it('dead-letters a row that cannot be decrypted', async () => {
    prisma.$queryRaw.mockResolvedValue([claimed({ encryption_key_id: 'rotated-away' })]);
    await expect(worker.runOnce()).resolves.toMatchObject({ deadLettered: 1 });
    expect(transport.send).not.toHaveBeenCalled();
    expect(prisma.emailOutbox.updateMany.mock.calls[0][0].data).toMatchObject({ lastErrorCode: 'decrypt_failed' });
  });

  it('never logs the recipient or token', async () => {
    prisma.$queryRaw.mockResolvedValue([claimed()]);
    transport.send.mockRejectedValue(Object.assign(new Error(`rejected ${RECIPIENT}`), { code: 'ECONNECTION' }));
    await worker.runOnce();
    const logged = [Logger.prototype.log, Logger.prototype.warn, Logger.prototype.error]
      .flatMap((fn) => (fn as jest.Mock).mock.calls.flat())
      .join(' ');
    expect(logged).not.toContain(RECIPIENT);
    expect(logged).not.toContain(RAW_TOKEN);
  });

  it('shares one run between overlapping ticks', async () => {
    const [a, b] = [worker.runOnce(), worker.runOnce()];
    expect(a).toBe(b);
    await a;
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('computes exponential backoff capped at 10 minutes', () => {
    expect([1, 2, 3, 4, 10].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 600_000]);
  });
});
