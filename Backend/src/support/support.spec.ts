import { BadRequestException, ConflictException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { randomBytes } from 'node:crypto';
import { PendingEmailVerificationOutbox } from '../auth/email-verification-outbox';
import { renderSupportReply } from '../auth/email/email-templates';
import { EncryptedEmailOutbox } from '../auth/email/encrypted-email-outbox';
import { EmailDeliveryContext, EmailOutboxWorker } from '../auth/email/email-outbox-worker.service';
import { MailTransport } from '../auth/email/mail-transport';
import { OutboxCrypto } from '../auth/email/outbox-crypto';
import { CreateSupportTicketDto } from './dto/support.dto';
import { MAX_OPEN_SUPPORT_TICKETS, SUPPORT_REPLY_EMAIL_TTL_MS } from './support';
import { SupportService } from './support.service';

const ADMIN = 'a0000000-0000-4000-8000-000000000001';
const USER = 'b0000000-0000-4000-8000-000000000001';
const GUEST = 'd0000000-0000-4000-8000-000000000001';
const TICKET = 'c0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-20T08:00:00.000Z');
const ADDRESS = 'guest.person@example.com';

const user = { kind: 'user', userId: USER, role: 'user' } as const;
const guest = { kind: 'guest', guestSessionId: GUEST } as const;

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: TICKET, subject: 'Plan too salty', category: 'meal_plans', userId: USER, guestSessionId: null, contactEmail: null,
    language: 'en', status: 'open', closedBy: null, closedAt: null, createdAt: NOW, updatedAt: NOW,
    messages: [{ id: 'm1', ticketId: TICKET, author: 'person', authorId: null, body: 'Why so much sodium?', createdAt: NOW }],
    _count: { messages: 1 },
    ...overrides,
  };
}

function setup(opts: { ticket?: Record<string, unknown> | null; openCount?: number; outbox?: 'ok' | 'off'; premium?: boolean } = {}) {
  const ticket = opts.ticket === undefined ? row() : opts.ticket;
  const tx: Record<string, Record<string, jest.Mock>> = {
    supportTicket: {
      count: jest.fn(async () => opts.openCount ?? 0),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
      findFirst: jest.fn(async () => ticket),
      findUnique: jest.fn(async () => ticket),
    },
    supportMessage: { create: jest.fn(async () => ({})) },
    auditEvent: { create: jest.fn(async () => ({})) },
    notification: { createMany: jest.fn(async (_a: { data: Array<Record<string, unknown>> }) => ({ count: 1 })) },
  };
  const prisma: Record<string, unknown> & { supportTicket: Record<string, jest.Mock> } = {
    supportTicket: {
      findUnique: jest.fn(async () => ticket ?? row()),
      findFirst: jest.fn(async () => ticket),
    },
    // Ch.145: accounts with Premium in force (priority support).
    subscription: { findMany: jest.fn(async () => (opts.premium ? [{ userId: USER }] : [])) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)) as jest.Mock,
  };
  const outbox = opts.outbox === 'off'
    ? new PendingEmailVerificationOutbox()
    : { ensureAvailable: jest.fn(), enqueueVerification: jest.fn(), enqueuePasswordReset: jest.fn(), enqueueSupportReply: jest.fn(async () => undefined) };
  const service = new SupportService(prisma as never, outbox as never);
  return { service, prisma, tx, outbox: outbox as { enqueueSupportReply: jest.Mock; ensureAvailable: jest.Mock } };
}

const ask = { subject: 'Plan too salty', category: 'meal_plans' as const, message: 'Why so much sodium?' };

describe('chapter 132: support questions (U3, G4)', () => {
  it('an account keeps no e-mail address; a guest must give one', async () => {
    const { service, tx } = setup();
    await service.create(user, { ...ask, email: 'ignored@example.com' }, NOW);
    expect(tx.supportTicket.create.mock.calls[0][0].data).toMatchObject({ userId: USER, contactEmail: null });
    await service.create(guest, { ...ask, email: ADDRESS, language: 'vi' }, NOW);
    expect(tx.supportTicket.create.mock.calls[1][0].data).toMatchObject({ guestSessionId: GUEST, contactEmail: ADDRESS, language: 'vi' });
    expect(tx.supportTicket.create.mock.calls[1][0].data).not.toHaveProperty('userId');
    const missing = await service.create(guest, ask).catch((e) => e);
    expect(missing).toBeInstanceOf(BadRequestException);
    expect(missing.getResponse().code).toBe('guest_email_required');
  });

  it('a guest cannot ask when no answer e-mail could be sent', async () => {
    const error = await setup({ outbox: 'off' }).service.create(guest, { ...ask, email: ADDRESS }).catch((e) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
  });

  it(`at most ${MAX_OPEN_SUPPORT_TICKETS} questions are open at once`, async () => {
    const { service, tx } = setup({ openCount: MAX_OPEN_SUPPORT_TICKETS });
    const error = await service.create(user, ask).catch((e) => e);
    expect(error.getResponse().code).toBe('support_too_many_open');
    expect(tx.supportTicket.count.mock.calls[0][0]).toEqual({ where: { userId: USER, status: { in: ['open', 'answered'] } } });
  });

  it('someone else’s question is not found; a closed one takes no message', async () => {
    const other = await setup({ ticket: null }).service.getMine(guest, TICKET).catch((e) => e);
    expect(other).toBeInstanceOf(NotFoundException);
    const closed = await setup({ ticket: row({ status: 'closed', closedAt: NOW, closedBy: 'person' }) }).service
      .addMessage(user, TICKET, 'More details').catch((e) => e);
    expect(closed).toBeInstanceOf(ConflictException);
    expect(closed.getResponse().code).toBe('support_ticket_closed');
  });

  it('a follow-up puts the question back in the queue; closing deletes a guest address', async () => {
    const { service, tx } = setup({ ticket: row({ status: 'answered' }) });
    await service.addMessage(user, TICKET, 'Still salty', NOW);
    expect(tx.supportMessage.create.mock.calls[0][0].data).toMatchObject({ author: 'person', body: 'Still salty' });
    expect(tx.supportMessage.create.mock.calls[0][0].data).not.toHaveProperty('authorId');
    expect(tx.supportTicket.update.mock.calls[0][0].data).toEqual({ status: 'open', updatedAt: NOW });
    await service.closeMine(user, TICKET, NOW);
    expect(tx.supportTicket.update.mock.calls[1][0].data).toEqual({
      status: 'closed', closedBy: 'person', closedAt: NOW, contactEmail: null, updatedAt: NOW,
    });
  });

  it('the person never sees which administrator answered', async () => {
    const answered = row({
      status: 'answered',
      messages: [...row().messages, { id: 'm2', ticketId: TICKET, author: 'admin', authorId: ADMIN, body: 'Pick low sodium', createdAt: NOW }],
    });
    const view = await setup({ ticket: answered }).service.getMine(user, TICKET);
    expect(view.messages.map((m) => m.author)).toEqual(['person', 'admin']);
    expect(JSON.stringify(view)).not.toContain(ADMIN);
  });

  it('the message must say something; a guest address must be an address', () => {
    const errors = (body: object) => validateSync(plainToInstance(CreateSupportTicketDto, body)).map((e) => e.property);
    expect(errors(ask)).toEqual([]);
    expect(errors({ ...ask, message: '   hi  ' })).toEqual(['message']);
    expect(errors({ ...ask, subject: '  ' })).toEqual(['subject']);
    expect(errors({ ...ask, email: 'not-an-address' })).toEqual(['email']);
    expect(errors({ ...ask, language: 'fr' })).toEqual(['language']);
    expect(errors({ ...ask, category: 'billing' })).toEqual(['category']);
  });
});

describe('chapter 132: administrators answer (A4)', () => {
  it('an account reads the answer on the web: no e-mail, status answered, audit without a target', async () => {
    const { service, tx, outbox } = setup();
    await service.adminReply(ADMIN, TICKET, { message: 'Pick low sodium' }, NOW);
    expect(tx.supportMessage.create.mock.calls[0][0].data).toMatchObject({ author: 'admin', authorId: ADMIN });
    expect(tx.supportTicket.update.mock.calls[0][0].data).toEqual({ status: 'answered', updatedAt: NOW });
    expect(outbox.enqueueSupportReply).not.toHaveBeenCalled();
    // Ch.133: the account gets an in-web notice.
    expect(tx.notification.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ userId: USER, kind: 'support_answered', refId: TICKET }),
    ]);
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'admin.support_replied', targetUserId: null, metadata: { ticketId: TICKET, asker: 'account', emailed: false },
    });
    expect(JSON.stringify(tx.auditEvent.create.mock.calls)).not.toContain(USER);
  });

  it('a guest gets the answer by e-mail in the language asked, and the address is deleted with the question', async () => {
    const guestTicket = row({ userId: null, guestSessionId: GUEST, contactEmail: ADDRESS, language: 'vi' });
    const { service, tx, outbox } = setup({ ticket: guestTicket });
    const result = await service.adminReply(ADMIN, TICKET, { message: 'Chọn món ít muối' }, NOW);
    expect(outbox.ensureAvailable).toHaveBeenCalled();
    expect(outbox.enqueueSupportReply.mock.calls[0][1]).toMatchObject({
      recipient: ADDRESS, subject: 'Plan too salty', reply: 'Chọn món ít muối', language: 'vi',
      expiresAt: new Date(NOW.getTime() + SUPPORT_REPLY_EMAIL_TTL_MS),
    });
    // The outbox row is written in the same transaction as the answer.
    expect(outbox.enqueueSupportReply.mock.calls[0][0]).toBe(tx);
    expect(tx.supportTicket.update.mock.calls[0][0].data).toMatchObject({ status: 'closed', closedBy: 'admin', contactEmail: null });
    expect(JSON.stringify(tx.auditEvent.create.mock.calls)).not.toContain(ADDRESS);
    // Guests get no in-web notice (ch.133, user decision).
    expect(tx.notification.createMany).not.toHaveBeenCalled();
    // Administrators never see the address.
    expect(JSON.stringify(result)).not.toContain(ADDRESS);
    expect(result.asker).toBe('guest');
  });

  it('no answer to a guest without e-mail delivery; nothing is written', async () => {
    const guestTicket = row({ userId: null, guestSessionId: GUEST, contactEmail: ADDRESS });
    const { service, tx } = setup({ ticket: guestTicket, outbox: 'off' });
    const error = await service.adminReply(ADMIN, TICKET, { message: 'Hello' }).catch((e) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(tx.supportMessage.create).not.toHaveBeenCalled();
  });

  it('closing needs an open question and writes the reason to the audit log', async () => {
    const { service, tx } = setup();
    await service.adminClose(ADMIN, TICKET, { reason: 'Duplicate' }, NOW);
    expect(tx.notification.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ kind: 'support_closed', userId: USER })]);
    expect(tx.supportTicket.update.mock.calls[0][0].data).toMatchObject({ status: 'closed', closedBy: 'admin' });
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'admin.support_closed', targetUserId: null, metadata: { ticketId: TICKET, reason: 'Duplicate' },
    });
    const again = await setup({ ticket: row({ status: 'closed', closedAt: NOW, closedBy: 'admin' }) }).service
      .adminReply(ADMIN, TICKET, { message: 'late' }).catch((e) => e);
    expect(again.getResponse().code).toBe('support_ticket_closed');
  });
});

describe('chapter 132: the answer e-mail', () => {
  const crypto = new OutboxCrypto(randomBytes(32), 'k1');
  const ID = '11111111-1111-4111-8111-111111111111';
  const message = {
    id: ID, recipient: ADDRESS, subject: 'Plan too salty', reply: 'Pick <b>low</b> sodium\nThanks', language: 'en' as const,
    expiresAt: new Date(Date.now() + SUPPORT_REPLY_EMAIL_TTL_MS),
  };

  it('is sealed without an account and without the plain address or answer', async () => {
    const tx = { emailOutbox: { create: jest.fn().mockResolvedValue({}) } };
    await new EncryptedEmailOutbox(crypto).enqueueSupportReply(tx as unknown as Prisma.TransactionClient, message);
    const data = tx.emailOutbox.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ id: ID, userId: null, messageType: 'support_reply', status: 'pending' });
    const stored = Buffer.concat([data.payloadCiphertext, data.wrappedDataKey]).toString('latin1');
    expect(stored).not.toContain(ADDRESS);
    expect(stored).not.toContain('sodium');
    expect(crypto.decrypt(ID, 'support_reply', data)).toMatchObject({ recipient: ADDRESS, subject: 'Plan too salty', reply: message.reply });
  });

  it('is written in the language asked, escapes HTML, and carries no token', () => {
    const en = renderSupportReply({ publicUrl: 'https://frs.example/app/', subject: 'Plan <too> salty', reply: message.reply });
    expect(en.subject).toContain('Answer to your question: Plan <too> salty');
    expect(en.text).toContain('https://frs.example/app/support');
    expect(en.html).toContain('Pick &lt;b&gt;low&lt;/b&gt; sodium<br>Thanks');
    expect(en.html).not.toContain('<b>low</b>');
    expect(en.html).not.toContain('token');
    const vi = renderSupportReply({ publicUrl: 'https://frs.example', subject: 'Muối', reply: 'Được', language: 'vi' });
    expect(vi.subject).toContain('Trả lời câu hỏi');
    expect(vi.html).toContain('lang="vi"');
  });

  it('the worker sends it without looking for a token, then purges the payload', async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const sealed = crypto.encrypt(ID, 'support_reply', { recipient: ADDRESS, rawToken: '', subject: 'S', reply: 'R', language: 'vi' });
    const prisma = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{
        id: ID, message_type: 'support_reply', attempt_count: 1, max_attempts: 5,
        payload_ciphertext: sealed.payloadCiphertext, payload_nonce: sealed.payloadNonce, wrapped_data_key: sealed.wrappedDataKey,
        encryption_key_id: 'k1', payload_expires_at: message.expiresAt,
      }]),
      emailOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      emailVerificationToken: { findUnique: jest.fn() },
      passwordResetToken: { findUnique: jest.fn() },
    };
    const transport = { send: jest.fn().mockResolvedValue(undefined) };
    const context: EmailDeliveryContext = {
      crypto, transport: transport as unknown as MailTransport, publicUrl: 'http://localhost:5173', timeZone: 'UTC', intervalMs: 5000,
    };
    const result = await new EmailOutboxWorker(prisma as never, context).runOnce();
    expect(result.sent).toBe(1);
    expect(prisma.emailVerificationToken.findUnique).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
    expect(transport.send.mock.calls[0][0]).toBe(ADDRESS);
    expect(transport.send.mock.calls[0][1].subject).toContain('Trả lời câu hỏi: S');
    expect(prisma.emailOutbox.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'sent', payloadCiphertext: null });
    jest.restoreAllMocks();
  });
});

describe('chapter 145: priority support for Premium', () => {
  const OTHER = '33333333-3333-4333-8333-333333333333';
  function listSetup(premiumRows: unknown[], otherRows: unknown[], premiumCount: number) {
    const { service, prisma } = setup({ premium: true });
    const findMany = jest.fn(async (args: { where: Record<string, unknown>; skip: number; take: number }) =>
      ('user' in args.where ? premiumRows : otherRows).slice(0, args.take));
    const count = jest.fn(async (args: { where: Record<string, unknown> }) => ('user' in args.where ? premiumCount : 3));
    Object.assign(prisma.supportTicket, { findMany, count });
    (prisma.$transaction as jest.Mock).mockImplementation(async (arg: unknown) => Promise.all(arg as Promise<unknown>[]));
    return { service, findMany };
  }

  it('lists questions from Premium accounts first in the open queue, marked priority', async () => {
    const premiumRow = row({ id: 'p1' });
    const guestRow = row({ id: 'g1', userId: null, guestSessionId: GUEST });
    const { service, findMany } = listSetup([premiumRow], [guestRow, row({ id: 'f1', userId: OTHER })], 1);
    const result = await service.adminList({ status: 'open' }, NOW);
    expect(result.items.map((item) => [item.id, item.priority])).toEqual([['p1', true], ['g1', false], ['f1', false]]);
    expect(result).toMatchObject({ total: 3, open: 3 });
    // Oldest first inside each group; the second query starts after the Premium ones.
    expect(findMany.mock.calls[0][0]).toMatchObject({ orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], skip: 0, take: 20 });
    expect(findMany.mock.calls[1][0]).toMatchObject({ skip: 0, take: 19 });
  });

  it('a later page skips the Premium questions already shown', async () => {
    const { service, findMany } = listSetup([], [row({ id: 'f2', userId: OTHER })], 1);
    await service.adminList({ status: 'open', page: 2, limit: 1 }, NOW);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0]).toMatchObject({ skip: 0, take: 1 });
  });

  it('marks one question as priority while its asker has Premium', async () => {
    expect((await setup({ premium: true }).service.adminGet(TICKET)).priority).toBe(true);
    expect((await setup().service.adminGet(TICKET)).priority).toBe(false);
  });
});
