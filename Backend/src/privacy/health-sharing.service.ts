import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { HealthSharingDto, HealthViewListDto, HealthViewsQueryDto } from './dto/privacy.dto';
import { ACTIVE_HEALTH_SHARING, HEALTH_SHARING_TEXT_VERSION, HEALTH_VIEWED_EVENT } from './health-sharing';

/**
 * Chapter 130 (U1): the person decides whether administrators may view their
 * health data. Off by default; every change is recorded, and the person sees
 * who looked, when and why.
 */
@Injectable()
export class HealthSharingService {
  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string): Promise<HealthSharingDto> {
    const consent = await withDatabase(() =>
      this.prisma.healthSharingConsent.findFirst({
        where: { userId, ...ACTIVE_HEALTH_SHARING }, select: { grantedAt: true },
      }),
    );
    return {
      sharing: consent !== null,
      since: consent?.grantedAt.toISOString() ?? null,
      textVersion: HEALTH_SHARING_TEXT_VERSION,
    };
  }

  async grant(userId: string, textVersion: string, now = new Date()): Promise<HealthSharingDto> {
    if (textVersion !== HEALTH_SHARING_TEXT_VERSION) {
      throw new ConflictException({
        code: 'consent_text_changed', message: 'The consent text has changed; reload and read it again.',
      });
    }
    await this.change(async (tx) => {
      const active = await tx.healthSharingConsent.findFirst({ where: { userId, ...ACTIVE_HEALTH_SHARING }, select: { id: true } });
      if (active) return;
      // A consent to an older text no longer counts; close it before the new one.
      await tx.healthSharingConsent.updateMany({ where: { userId, withdrawnAt: null }, data: { withdrawnAt: now } });
      await tx.healthSharingConsent.create({ data: { id: randomUUID(), userId, textVersion, grantedAt: now } });
      await this.audit(tx, userId, 'privacy.health_sharing_granted', { textVersion });
    });
    return this.get(userId);
  }

  /** Takes effect at once: the next view by an administrator is refused. */
  async withdraw(userId: string, now = new Date()): Promise<void> {
    await this.change(async (tx) => {
      const { count } = await tx.healthSharingConsent.updateMany({
        where: { userId, withdrawnAt: null }, data: { withdrawnAt: now },
      });
      if (count > 0) await this.audit(tx, userId, 'privacy.health_sharing_withdrawn', {});
    });
  }

  async views(userId: string, query: HealthViewsQueryDto): Promise<HealthViewListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const where: Prisma.AuditEventWhereInput = { targetUserId: userId, eventType: HEALTH_VIEWED_EVENT };
    const [total, rows] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.auditEvent.count({ where }),
        this.prisma.auditEvent.findMany({
          where,
          orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true, occurredAt: true, metadata: true,
            actorUser: { select: { emailDisplay: true, emailNormalized: true } },
          },
        }),
      ]),
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        viewedAt: row.occurredAt.toISOString(),
        viewerEmail: row.actorUser ? (row.actorUser.emailDisplay ?? row.actorUser.emailNormalized) : null,
        reason: String((row.metadata as { reason?: unknown } | null)?.reason ?? ''),
      })),
      page, limit, total,
    };
  }

  private async change(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // P2002: a second click won the race for the one open consent.
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      rethrowDatabaseError(error);
    }
  }

  private async audit(
    tx: Prisma.TransactionClient, userId: string, eventType: string, metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    await tx.auditEvent.create({
      data: { id: randomUUID(), actorUserId: userId, targetUserId: userId, eventType, outcome: 'success', metadata },
    });
  }
}
