import { ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { PageQueryDto } from '../recipe-reports/dto/recipe-report.dto';
import {
  AdminAnnouncementDto,
  AdminAnnouncementListDto,
  AnnouncementDto,
  MarkReadDto,
  NotificationDto,
  NotificationListDto,
  PublishAnnouncementDto,
} from './dto/notification.dto';
import {
  ANNOUNCEMENT_PUBLISHED_EVENT,
  ANNOUNCEMENT_WITHDRAWN_EVENT,
  MAX_ACTIVE_ANNOUNCEMENTS,
  NotificationKind,
  PREMIUM_ENDING_NOTICE_DAYS,
  activeAnnouncement,
  premiumEndingNoticeId,
} from './notifications';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const DAY_MS = 24 * 60 * 60_000;

type AnnouncementRow = Prisma.AnnouncementGetPayload<object>;

/** Ch.133: notices to accounts (U4) and announcements from the administrators (A5). */
@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, query: PageQueryDto, now = new Date()): Promise<NotificationListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    await this.addPremiumEnding(userId, now);
    const where = { userId };
    const [total, rows, announcements] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
      }),
      this.prisma.announcement.findMany({
        where: activeAnnouncement(now),
        include: { reads: { where: { userId }, select: { userId: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]));
    const reportIds = rows.filter((row) => row.kind === 'report_closed').map((row) => row.refId);
    const ticketIds = rows.filter((row) => row.kind === 'support_answered' || row.kind === 'support_closed').map((row) => row.refId);
    const periodIds = rows.filter((row) => row.kind === 'premium_ending').map((row) => row.refId);
    // Only the person's own reports, questions and periods: the notice never tells about someone else's row.
    const [reports, tickets, periods] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.recipeReport.findMany({
        where: { id: { in: reportIds }, userId },
        select: { id: true, recipeId: true, recipeName: true, status: true, recipeHidden: true },
      }),
      this.prisma.supportTicket.findMany({ where: { id: { in: ticketIds }, userId }, select: { id: true, subject: true } }),
      this.prisma.subscription.findMany({ where: { id: { in: periodIds }, userId }, select: { id: true, endsAt: true } }),
    ]));
    const endOf = new Map(periods.map((row) => [row.id, row.endsAt.toISOString()]));
    const reportOf = new Map(reports.map((row) => [row.id, row]));
    const subjectOf = new Map(tickets.map((row) => [row.id, row.subject]));
    const items: NotificationDto[] = rows.map((row) => {
      const report = row.kind === 'report_closed' ? reportOf.get(row.refId) : undefined;
      return {
        id: row.id,
        kind: row.kind as NotificationKind,
        refId: row.refId,
        createdAt: row.createdAt.toISOString(),
        read: row.readAt !== null,
        recipeId: report?.recipeId ?? null,
        title: report?.recipeName ?? subjectOf.get(row.refId) ?? null,
        outcome: report && (report.status === 'resolved' || report.status === 'dismissed') ? report.status : null,
        recipeHidden: report?.recipeHidden ?? false,
        endsAt: row.kind === 'premium_ending' ? endOf.get(row.refId) ?? null : null,
      };
    });
    return {
      announcements: announcements.map((row) => ({ ...this.announcement(row), read: row.reads.length > 0 })),
      items, page, limit, total,
      unread: await this.unread(userId, now),
    };
  }

  async unread(userId: string, now = new Date()): Promise<number> {
    await this.addPremiumEnding(userId, now);
    const [notices, announcements] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.notification.count({ where: { userId, readAt: null } }),
      this.prisma.announcement.count({ where: { ...activeAnnouncement(now), reads: { none: { userId } } } }),
    ]));
    return notices + announcements;
  }

  /**
   * Ch.144: when the last Premium period in force ends within PREMIUM_ENDING_NOTICE_DAYS, add one notice for it.
   * Periods bought in advance follow each other, so the last one (latest end) is when Premium stops; buying
   * another period moves the end and a new notice comes for the new last period.
   */
  private async addPremiumEnding(userId: string, now: Date): Promise<void> {
    const periods = await withDatabase(() => this.prisma.subscription.findMany({
      where: { userId, refundedAt: null, endsAt: { gt: now } }, select: { id: true, startsAt: true, endsAt: true },
    }));
    if (!periods.some((row) => row.startsAt <= now)) return; // Free now: nothing ends.
    const last = periods.reduce((a, b) => (b.endsAt > a.endsAt ? b : a));
    if (last.endsAt.getTime() - now.getTime() > PREMIUM_ENDING_NOTICE_DAYS * DAY_MS) return;
    await withDatabase(() => this.prisma.notification.createMany({
      data: [{ id: premiumEndingNoticeId(last.id), userId, kind: 'premium_ending', refId: last.id, createdAt: now }],
      skipDuplicates: true,
    }));
  }

  /** Unknown ids, or ids of someone else, are ignored. */
  async markRead(userId: string, input: MarkReadDto, now = new Date()): Promise<number> {
    const notificationIds = [...new Set(input.notificationIds ?? [])];
    const announcementIds = [...new Set(input.announcementIds ?? [])];
    await withDatabase(async () => {
      if (notificationIds.length > 0) {
        await this.prisma.notification.updateMany({
          where: { id: { in: notificationIds }, userId, readAt: null }, data: { readAt: now },
        });
      }
      if (announcementIds.length > 0) {
        const existing = await this.prisma.announcement.findMany({ where: { id: { in: announcementIds } }, select: { id: true } });
        await this.prisma.announcementRead.createMany({
          data: existing.map((row) => ({ userId, announcementId: row.id, readAt: now })), skipDuplicates: true,
        });
      }
    });
    return this.unread(userId, now);
  }

  async markAllRead(userId: string, now = new Date()): Promise<number> {
    await withDatabase(async () => {
      await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: now } });
      const active = await this.prisma.announcement.findMany({ where: activeAnnouncement(now), select: { id: true } });
      await this.prisma.announcementRead.createMany({
        data: active.map((row) => ({ userId, announcementId: row.id, readAt: now })), skipDuplicates: true,
      });
    });
    return this.unread(userId, now);
  }

  // ------------------------------------------------------------------- administrators
  async adminList(query: PageQueryDto, now = new Date()): Promise<AdminAnnouncementListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [total, active, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.announcement.count(),
      this.prisma.announcement.count({ where: activeAnnouncement(now) }),
      this.prisma.announcement.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
    ]));
    return { items: rows.map((row) => this.forAdmin(row, now)), page, limit, total, active, maxActive: MAX_ACTIVE_ANNOUNCEMENTS };
  }

  async publish(actorId: string, input: PublishAnnouncementDto, now = new Date()): Promise<AdminAnnouncementDto> {
    const id = randomUUID();
    await this.serializable(async (tx) => {
      if ((await tx.announcement.count({ where: activeAnnouncement(now) })) >= MAX_ACTIVE_ANNOUNCEMENTS) {
        throw new ConflictException({
          code: 'too_many_announcements',
          message: `At most ${MAX_ACTIVE_ANNOUNCEMENTS} announcements can be shown at once; withdraw one first.`,
          details: { max: MAX_ACTIVE_ANNOUNCEMENTS },
        });
      }
      await tx.announcement.create({
        data: {
          id, titleEn: input.titleEn, bodyEn: input.bodyEn, titleVi: input.titleVi, bodyVi: input.bodyVi,
          createdBy: actorId, createdAt: now, expiresAt: new Date(now.getTime() + input.days * DAY_MS),
        },
      });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: ANNOUNCEMENT_PUBLISHED_EVENT, outcome: 'success',
          metadata: { reason: input.reason, announcementId: id, days: input.days },
        },
      });
    });
    return this.forAdmin(await this.load(id), now);
  }

  async withdraw(actorId: string, id: string, reason: string, now = new Date()): Promise<AdminAnnouncementDto> {
    await this.serializable(async (tx) => {
      const row = await tx.announcement.findUnique({ where: { id }, select: { withdrawnAt: true, expiresAt: true } });
      if (!row) throw this.notFound();
      if (row.withdrawnAt || row.expiresAt <= now) {
        throw new ConflictException({ code: 'announcement_not_active', message: 'This announcement is no longer shown.' });
      }
      await tx.announcement.update({ where: { id }, data: { withdrawnAt: now } });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: ANNOUNCEMENT_WITHDRAWN_EVENT, outcome: 'success', metadata: { reason, announcementId: id },
        },
      });
    });
    return this.forAdmin(await this.load(id), now);
  }

  // -------------------------------------------------------------------
  private announcement(row: AnnouncementRow): Omit<AnnouncementDto, 'read'> {
    return {
      id: row.id, titleEn: row.titleEn, bodyEn: row.bodyEn, titleVi: row.titleVi, bodyVi: row.bodyVi,
      createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
    };
  }

  private forAdmin(row: AnnouncementRow, now: Date): AdminAnnouncementDto {
    const state = row.withdrawnAt ? 'withdrawn' : row.expiresAt <= now ? 'expired' : 'active';
    return { ...this.announcement(row), read: false, withdrawnAt: row.withdrawnAt ? row.withdrawnAt.toISOString() : null, state };
  }

  private async load(id: string): Promise<AnnouncementRow> {
    const row = await withDatabase(() => this.prisma.announcement.findUnique({ where: { id } }));
    if (!row) throw this.notFound();
    return row;
  }

  private notFound() {
    return new NotFoundException({ code: 'announcement_not_found', message: 'Announcement not found.' });
  }

  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }
}
