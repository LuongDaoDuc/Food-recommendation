import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { DiscountCode, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { VnpayClient } from '../payments/vnpay-client.service';
import { PageQueryDto } from '../recipe-reports/dto/recipe-report.dto';
import {
  AdminServicePlanDto, AdminServicePlanListDto, CreateDiscountCodeDto, DiscountCodeDto, DiscountCodeListDto,
  UpdateServicePlanDto,
} from './dto/subscription.dto';
import {
  DISCOUNT_CODE_CREATED_EVENT, DISCOUNT_CODE_DISABLED_EVENT, FREE_MONTHLY_PLANS, SERVICE_PLAN_CODES,
  SERVICE_PLAN_UPDATED_EVENT, ServicePlanCode, activeSubscription,
} from './subscriptions';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const DAY_MS = 24 * 60 * 60_000;

/** Chapter 136 (A8 part 1): plans, prices and discount codes. Transactions, refunds and revenue: src/payments (ch.137). */
@Injectable()
export class AdminPlansService {
  constructor(private readonly prisma: PrismaService, private readonly vnpay: VnpayClient) {}

  async plans(now = new Date()): Promise<AdminServicePlanListDto> {
    const [rows, counts] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.servicePlan.findMany({ orderBy: { months: 'asc' } }),
      this.prisma.subscription.groupBy({ by: ['planCode'], where: activeSubscription(now), orderBy: { planCode: 'asc' }, _count: { _all: true } }),
    ]));
    const active = new Map(counts.map((row) => [row.planCode, typeof row._count === 'object' ? row._count._all ?? 0 : 0]));
    return {
      items: rows.map((row): AdminServicePlanDto => ({
        code: row.code as ServicePlanCode, months: row.months, priceVnd: row.priceVnd, active: row.active,
        updatedAt: row.updatedAt.toISOString(), activeSubscribers: active.get(row.code) ?? 0,
      })),
      freeMonthlyPlans: FREE_MONTHLY_PLANS,
      paymentsOpen: this.vnpay.open,
    };
  }

  /** A new price applies to later purchases; a period already bought keeps the price it was bought at. */
  async updatePlan(actorId: string, code: string, input: UpdateServicePlanDto, now = new Date()): Promise<AdminServicePlanListDto> {
    if (!(SERVICE_PLAN_CODES as readonly string[]).includes(code)) throw planNotFound();
    if (input.priceVnd === undefined && input.active === undefined) {
      throw new BadRequestException({ code: 'service_plan_no_change', message: 'Give a new price or turn the plan on or off.' });
    }
    await this.serializable(async (tx) => {
      const row = await tx.servicePlan.findUnique({ where: { code } });
      if (!row) throw planNotFound();
      const before = { priceVnd: row.priceVnd, active: row.active };
      const after = { priceVnd: input.priceVnd ?? before.priceVnd, active: input.active ?? before.active };
      if (after.priceVnd === before.priceVnd && after.active === before.active) {
        throw new BadRequestException({ code: 'service_plan_no_change', message: 'The plan already has this price and state.' });
      }
      await tx.servicePlan.update({ where: { code }, data: { ...after, updatedAt: now, updatedBy: actorId } });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: SERVICE_PLAN_UPDATED_EVENT, outcome: 'success',
          metadata: { reason: input.reason, code, before, after },
        },
      });
    });
    return this.plans(now);
  }

  async discountCodes(query: PageQueryDto, now = new Date()): Promise<DiscountCodeListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [total, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.discountCode.count(),
      this.prisma.discountCode.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
    ]));
    return { items: rows.map((row) => codeDto(row, now)), page, limit, total };
  }

  async createDiscountCode(actorId: string, input: CreateDiscountCodeDto, now = new Date()): Promise<DiscountCodeDto> {
    const id = randomUUID();
    await this.serializable(async (tx) => {
      if (await tx.discountCode.findUnique({ where: { code: input.code }, select: { id: true } })) throw codeExists(input.code);
      await tx.discountCode.create({
        data: {
          id, code: input.code, percent: input.percent, maxUses: input.maxUses ?? null,
          expiresAt: input.days ? new Date(now.getTime() + input.days * DAY_MS) : null, createdBy: actorId, createdAt: now,
        },
      });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: DISCOUNT_CODE_CREATED_EVENT, outcome: 'success',
          metadata: {
            reason: input.reason, discountCodeId: id, code: input.code, percent: input.percent,
            maxUses: input.maxUses ?? null, days: input.days ?? null,
          },
        },
      });
    }, input.code);
    return codeDto(await this.loadCode(id), now);
  }

  async disableDiscountCode(actorId: string, id: string, reason: string, now = new Date()): Promise<DiscountCodeDto> {
    await this.serializable(async (tx) => {
      const row = await tx.discountCode.findUnique({ where: { id } });
      if (!row) throw codeNotFound();
      if (codeDto(row, now).state !== 'active') {
        throw new ConflictException({ code: 'discount_code_not_active', message: 'This code can no longer be used.' });
      }
      await tx.discountCode.update({ where: { id }, data: { disabledAt: now } });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: DISCOUNT_CODE_DISABLED_EVENT, outcome: 'success', metadata: { reason, discountCodeId: id, code: row.code },
        },
      });
    });
    return codeDto(await this.loadCode(id), now);
  }

  private async loadCode(id: string): Promise<DiscountCode> {
    const row = await withDatabase(() => this.prisma.discountCode.findUnique({ where: { id } }));
    if (!row) throw codeNotFound();
    return row;
  }

  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>, code?: string): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      // Two administrators adding the same code at once: the unique index refuses the second.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && code) throw codeExists(code);
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }
}

export function codeDto(row: DiscountCode, now: Date): DiscountCodeDto {
  const state = row.disabledAt ? 'disabled'
    : row.expiresAt && row.expiresAt <= now ? 'expired'
      : row.maxUses !== null && row.usedCount >= row.maxUses ? 'used_up' : 'active';
  return {
    id: row.id, code: row.code, percent: row.percent, maxUses: row.maxUses, usedCount: row.usedCount,
    expiresAt: row.expiresAt?.toISOString() ?? null, disabledAt: row.disabledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(), state,
  };
}

function planNotFound() {
  return new NotFoundException({ code: 'service_plan_not_found', message: 'Plan not found.' });
}
function codeNotFound() {
  return new NotFoundException({ code: 'discount_code_not_found', message: 'Discount code not found.' });
}
function codeExists(code: string) {
  return new ConflictException({ code: 'discount_code_exists', message: 'This discount code already exists.', details: { code } });
}
