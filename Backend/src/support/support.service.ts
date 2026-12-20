import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Principal } from '../auth/access';
import { EMAIL_VERIFICATION_OUTBOX, EmailVerificationOutbox } from '../auth/email-verification-outbox';
import { emailLanguage, EmailLanguage } from '../auth/email/email-templates';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { notifyInTx } from '../notifications/notifications';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdminSupportCloseDto,
  AdminSupportListDto,
  AdminSupportQueryDto,
  AdminSupportReplyDto,
  AdminSupportSummaryDto,
  AdminSupportTicketDto,
  CreateSupportTicketDto,
  SupportQueryDto,
  SupportTicketDto,
  SupportTicketListDto,
  SupportTicketSummaryDto,
} from './dto/support.dto';
import {
  MAX_OPEN_SUPPORT_TICKETS,
  SUPPORT_CLOSED_EVENT,
  SUPPORT_REPLIED_EVENT,
  SUPPORT_REPLY_EMAIL_TTL_MS,
  SupportCategory,
  SupportStatus,
} from './support';
import { activeSubscription } from '../subscriptions/subscriptions';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

const WITH_COUNT = { _count: { select: { messages: true } } } satisfies Prisma.SupportTicketInclude;
const WITH_MESSAGES = {
  ...WITH_COUNT,
  messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.SupportTicketInclude;

type TicketRow = Prisma.SupportTicketGetPayload<{ include: typeof WITH_COUNT }>;
type FullTicketRow = Prisma.SupportTicketGetPayload<{ include: typeof WITH_MESSAGES }>;

const owner = (principal: Principal) =>
  principal.kind === 'user' ? { userId: principal.userId } : { guestSessionId: principal.guestSessionId };

const NOT_CLOSED = { status: { in: ['open', 'answered'] } };

/**
 * Ch.132 (U3, G4, A4): questions to the administrators.
 *
 * Accounts keep a conversation and read the answers on the web. A guest must
 * give an e-mail address: the first answer goes there through the e-mail
 * outbox, in the language the question was asked in, and the question is
 * closed, so the address is deleted at once (the outbox payload is encrypted
 * and purged after delivery). Administrators never see who asked.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_VERIFICATION_OUTBOX) private readonly outbox: EmailVerificationOutbox,
  ) {}

  async create(principal: Principal, input: CreateSupportTicketDto, now = new Date()): Promise<SupportTicketDto> {
    let contactEmail: string | null = null;
    if (principal.kind === 'guest') {
      if (!input.email) {
        throw new BadRequestException({
          code: 'guest_email_required',
          message: 'Guests must give an email address; the answer is sent there.',
        });
      }
      // Without e-mail delivery a guest could never read the answer: 503 now, not silence later.
      this.emailAvailable();
      contactEmail = input.email;
    }
    const id = randomUUID();
    await this.serializable(async (tx) => {
      const open = await tx.supportTicket.count({ where: { ...owner(principal), ...NOT_CLOSED } });
      if (open >= MAX_OPEN_SUPPORT_TICKETS) {
        throw new ConflictException({
          code: 'support_too_many_open',
          message: `At most ${MAX_OPEN_SUPPORT_TICKETS} questions can be open at once; close one first.`,
          details: { max: MAX_OPEN_SUPPORT_TICKETS },
        });
      }
      await tx.supportTicket.create({
        data: {
          id,
          subject: input.subject,
          category: input.category,
          ...owner(principal),
          contactEmail,
          language: emailLanguage(input.language),
          createdAt: now,
          updatedAt: now,
          messages: { create: { id: randomUUID(), author: 'person', body: input.message, createdAt: now } },
        },
      });
    });
    return this.forPerson(await this.load(id));
  }

  async listMine(principal: Principal, query: SupportQueryDto): Promise<SupportTicketListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = owner(principal);
    const [total, open, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.count({ where: { ...where, ...NOT_CLOSED } }),
      this.prisma.supportTicket.findMany({
        where, include: WITH_COUNT, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit, take: limit,
      }),
    ]));
    return { items: rows.map((row) => this.summary(row)), page, limit, total, open, maxOpen: MAX_OPEN_SUPPORT_TICKETS };
  }

  async getMine(principal: Principal, id: string): Promise<SupportTicketDto> {
    return this.forPerson(await this.loadOwned(principal, id));
  }

  /** A follow-up from the person: the question waits for an administrator again. */
  async addMessage(principal: Principal, id: string, message: string, now = new Date()): Promise<SupportTicketDto> {
    await this.serializable(async (tx) => {
      const ticket = await tx.supportTicket.findFirst({ where: { id, ...owner(principal) }, select: { status: true } });
      if (!ticket) throw this.notFound();
      if (ticket.status === 'closed') throw this.closed();
      await tx.supportMessage.create({ data: { id: randomUUID(), ticketId: id, author: 'person', body: message, createdAt: now } });
      await tx.supportTicket.update({ where: { id }, data: { status: 'open', updatedAt: now } });
    });
    return this.forPerson(await this.load(id));
  }

  async closeMine(principal: Principal, id: string, now = new Date()): Promise<SupportTicketDto> {
    await this.serializable(async (tx) => {
      const ticket = await tx.supportTicket.findFirst({ where: { id, ...owner(principal) }, select: { status: true } });
      if (!ticket) throw this.notFound();
      if (ticket.status === 'closed') throw this.closed();
      await tx.supportTicket.update({ where: { id }, data: this.closing('person', now) });
    });
    return this.forPerson(await this.load(id));
  }

  // -------------------------------------------------------------- admin
  /**
   * Ch.145 (user decision): priority support. A question asked from an account
   * with Premium in force now is marked `priority` and comes first in the queue
   * of waiting questions (oldest first within each group); the other lists only
   * mark it. Worked out when listed, so a question follows the asker's Premium.
   */
  async adminList(query: AdminSupportQueryDto, now = new Date()): Promise<AdminSupportListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const status = query.status ?? 'open';
    const where = { status };
    const skip = (page - 1) * limit;
    // Waiting ones oldest first (the queue); the others newest first.
    const orderBy = status === 'open'
      ? [{ updatedAt: 'asc' as const }, { id: 'asc' as const }]
      : [{ updatedAt: 'desc' as const }, { id: 'desc' as const }];
    let rows: TicketRow[];
    let total: number;
    let open: number;
    if (status === 'open') {
      const premium = { status, user: { is: { subscriptions: { some: activeSubscription(now) } } } };
      const others = {
        status, OR: [{ userId: null }, { user: { is: { subscriptions: { none: activeSubscription(now) } } } }],
      };
      let first: number;
      [total, open, first] = await withDatabase(() => this.prisma.$transaction([
        this.prisma.supportTicket.count({ where }),
        this.prisma.supportTicket.count({ where: { status: 'open' } }),
        this.prisma.supportTicket.count({ where: premium }),
      ]));
      const top = skip < first
        ? await withDatabase(() => this.prisma.supportTicket.findMany({ where: premium, include: WITH_COUNT, orderBy, skip, take: limit }))
        : [];
      const rest = limit - top.length;
      const tail = rest > 0
        ? await withDatabase(() => this.prisma.supportTicket.findMany({
          where: others, include: WITH_COUNT, orderBy, skip: Math.max(0, skip - first), take: rest,
        }))
        : [];
      rows = [...top, ...tail];
    } else {
      [total, open, rows] = await withDatabase(() => this.prisma.$transaction([
        this.prisma.supportTicket.count({ where }),
        this.prisma.supportTicket.count({ where: { status: 'open' } }),
        this.prisma.supportTicket.findMany({ where, include: WITH_COUNT, orderBy, skip, take: limit }),
      ]));
    }
    const priority = await this.premiumAskers(rows.map((row) => row.userId), now);
    const items: AdminSupportSummaryDto[] = rows.map((row) => ({
      ...this.summary(row), asker: row.userId ? 'account' : 'guest', language: emailLanguage(row.language),
      priority: row.userId !== null && priority.has(row.userId),
    }));
    return { items, page, limit, total, open };
  }

  async adminGet(id: string): Promise<AdminSupportTicketDto> {
    return this.forAdminWithPriority(await this.load(id));
  }

  /** Accounts among `userIds` with Premium in force at `now` (ch.145). */
  private async premiumAskers(userIds: ReadonlyArray<string | null>, now: Date): Promise<Set<string>> {
    const ids = [...new Set(userIds.filter((id): id is string => id !== null))];
    if (ids.length === 0) return new Set();
    const rows = await withDatabase(() => this.prisma.subscription.findMany({
      where: { userId: { in: ids }, ...activeSubscription(now) }, select: { userId: true },
    }));
    return new Set(rows.map((row) => row.userId));
  }

  private async forAdminWithPriority(row: FullTicketRow): Promise<AdminSupportTicketDto> {
    const priority = await this.premiumAskers([row.userId], new Date());
    return { ...this.forAdmin(row), priority: row.userId !== null && priority.has(row.userId) };
  }

  /**
   * An answer. To an account it waits on the web (status answered). To a
   * guest it is e-mailed through the outbox in the same transaction, and the
   * question is closed so the address is deleted with it.
   */
  async adminReply(actorId: string, id: string, input: AdminSupportReplyDto, now = new Date()): Promise<AdminSupportTicketDto> {
    const first = await withDatabase(() => this.prisma.supportTicket.findUnique({ where: { id }, select: { userId: true } }));
    if (!first) throw this.notFound();
    // A guest's answer needs e-mail delivery; check it before anything is written.
    if (!first.userId) this.emailAvailable();
    await this.serializable(async (tx) => {
      const ticket = await tx.supportTicket.findUnique({
        where: { id }, select: { status: true, userId: true, contactEmail: true, subject: true, language: true },
      });
      if (!ticket) throw this.notFound();
      if (ticket.status === 'closed') throw this.closed();
      await tx.supportMessage.create({
        data: { id: randomUUID(), ticketId: id, author: 'admin', authorId: actorId, body: input.message, createdAt: now },
      });
      const emailed = ticket.userId === null;
      if (emailed) {
        // CHECK support_tickets_reachable_check: an open guest question always has an address.
        await this.outbox.enqueueSupportReply(tx, {
          id: randomUUID(),
          recipient: ticket.contactEmail as string,
          subject: ticket.subject,
          reply: input.message,
          language: emailLanguage(ticket.language),
          expiresAt: new Date(now.getTime() + SUPPORT_REPLY_EMAIL_TTL_MS),
        });
        await tx.supportTicket.update({ where: { id }, data: this.closing('admin', now) });
      } else {
        await tx.supportTicket.update({ where: { id }, data: { status: 'answered', updatedAt: now } });
        await notifyInTx(tx, 'support_answered', [{ userId: ticket.userId, refId: id }], now);
      }
      await tx.auditEvent.create({
        data: {
          // No target: administrators read the audit log, and must not learn who asked.
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: SUPPORT_REPLIED_EVENT, outcome: 'success',
          metadata: { ticketId: id, asker: emailed ? 'guest' : 'account', emailed },
        },
      });
    });
    return this.forAdminWithPriority(await this.load(id));
  }

  async adminClose(actorId: string, id: string, input: AdminSupportCloseDto, now = new Date()): Promise<AdminSupportTicketDto> {
    await this.serializable(async (tx) => {
      const ticket = await tx.supportTicket.findUnique({ where: { id }, select: { status: true, userId: true } });
      if (!ticket) throw this.notFound();
      if (ticket.status === 'closed') throw this.closed();
      await tx.supportTicket.update({ where: { id }, data: this.closing('admin', now) });
      await notifyInTx(tx, 'support_closed', [{ userId: ticket.userId, refId: id }], now);
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: SUPPORT_CLOSED_EVENT, outcome: 'success', metadata: { ticketId: id, reason: input.reason },
        },
      });
    });
    return this.forAdminWithPriority(await this.load(id));
  }

  // -------------------------------------------------------------------
  private closing(by: 'person' | 'admin', now: Date) {
    return { status: 'closed', closedBy: by, closedAt: now, contactEmail: null, updatedAt: now };
  }

  private async load(id: string): Promise<FullTicketRow> {
    const row = await withDatabase(() => this.prisma.supportTicket.findUnique({ where: { id }, include: WITH_MESSAGES }));
    if (!row) throw this.notFound();
    return row;
  }

  private async loadOwned(principal: Principal, id: string): Promise<FullTicketRow> {
    const row = await withDatabase(() => this.prisma.supportTicket.findFirst({
      where: { id, ...owner(principal) }, include: WITH_MESSAGES,
    }));
    // Someone else's question is "not found", not "forbidden": its existence is not told.
    if (!row) throw this.notFound();
    return row;
  }

  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }

  private emailAvailable(): void {
    try {
      this.outbox.ensureAvailable();
    } catch {
      throw new ServiceUnavailableException({
        code: 'email_delivery_unavailable',
        message: 'E-mail delivery is not available in this deployment.',
      });
    }
  }

  private notFound() {
    return new NotFoundException({ code: 'support_ticket_not_found', message: 'Support question not found.' });
  }

  private closed() {
    return new ConflictException({ code: 'support_ticket_closed', message: 'This support question is closed.' });
  }

  private summary(row: TicketRow): SupportTicketSummaryDto {
    return {
      id: row.id,
      subject: row.subject,
      category: row.category as SupportCategory,
      status: row.status as SupportStatus,
      closedBy: (row.closedBy as 'person' | 'admin' | null) ?? null,
      messageCount: row._count.messages,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private forPerson(row: FullTicketRow): SupportTicketDto {
    return {
      ...this.summary(row),
      messages: row.messages.map((message) => ({
        author: message.author as 'person' | 'admin', body: message.body, createdAt: message.createdAt.toISOString(),
      })),
      answerByEmail: row.userId === null,
    };
  }

  private forAdmin(row: FullTicketRow): Omit<AdminSupportTicketDto, 'priority'> {
    return {
      ...this.forPerson(row),
      asker: row.userId ? 'account' : 'guest',
      language: emailLanguage(row.language) as EmailLanguage,
    };
  }
}
