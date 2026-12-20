import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';
import { SERVICE_PLAN_CODES, ServicePlanCode } from '../subscriptions/subscriptions';
import {
  AdminPaymentDto, AdminPaymentListDto, AdminPaymentQueryDto, RevenueDayDto, RevenueDto,
} from './dto/payment.dto';
import { PAYMENT_REFUNDED_EVENT, PAYMENT_REFUND_FAILED_EVENT, orderInfo } from './payments';
import { toPaymentDto } from './payments.service';
import { VNPAY_SANDBOX_PAY_URL } from './vnpay';
import { VnpayClient, VnpayError } from './vnpay-client.service';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const DAY_MS = 24 * 60 * 60_000;

/** Chapter 137 (A8 part 2): transactions, refunds and revenue for administrators. */
@Injectable()
export class AdminPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vnpay: VnpayClient,
    private readonly config: ConfigService,
  ) {}

  async list(query: AdminPaymentQueryDto, now = new Date()): Promise<AdminPaymentListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = query.status ? { status: query.status } : {};
    const [total, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
        include: {
          subscription: { select: { endsAt: true } },
          user: { select: { emailDisplay: true, emailNormalized: true } },
          discountCode: { select: { code: true } },
        },
      }),
    ]));
    return {
      items: rows.map((row): AdminPaymentDto => ({
        ...toPaymentDto(row, now),
        email: row.user ? row.user.emailDisplay ?? row.user.emailNormalized : null,
        discountCode: row.discountCode?.code ?? null, gatewayTxnNo: row.gatewayTxnNo, responseCode: row.responseCode,
      })),
      page, limit, total, paymentsOpen: this.vnpay.open,
    };
  }

  /**
   * Full refund through the VNPay refund API; the Premium period the payment bought ends now. The payment is held as
   * "refunding" while VNPay is asked, so two administrators cannot refund it twice.
   */
  async refund(actorId: string, id: string, reason: string, now = new Date()): Promise<AdminPaymentDto> {
    if (!this.vnpay.open) {
      throw new HttpException({ code: 'payments_closed', message: 'Payment is not available on this server.' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    const payment = await withDatabase(() => this.prisma.payment.findUnique({ where: { id } }));
    if (!payment) throw new NotFoundException({ code: 'payment_not_found', message: 'Payment not found.' });
    const held = await withDatabase(() => this.prisma.payment.updateMany({
      where: { id, status: 'paid', gatewayTxnNo: { not: null } }, data: { status: 'refunding' },
    }));
    if (held.count === 0) {
      throw new ConflictException({ code: 'payment_not_refundable', message: 'Only a paid payment can be refunded, once.' });
    }
    try {
      const result = await this.vnpay.refund({
        txnRef: payment.txnRef, amountVnd: payment.amountVnd, gatewayTxnNo: payment.gatewayTxnNo!,
        gatewayCreateDate: payment.gatewayCreateDate, orderInfo: orderInfo(payment),
      }, actorId.replace(/-/g, ''), now);
      await this.serializable(async (tx) => {
        await tx.payment.update({
          where: { id }, data: { status: 'refunded', refundedAt: now, refundedBy: actorId, refundTxnNo: result.transactionNo },
        });
        if (payment.subscriptionId) {
          await tx.subscription.updateMany({ where: { id: payment.subscriptionId, refundedAt: null }, data: { refundedAt: now } });
        }
        await tx.auditEvent.create({
          data: {
            id: randomUUID(), actorUserId: actorId, targetUserId: payment.userId, occurredAt: now,
            eventType: PAYMENT_REFUNDED_EVENT, outcome: 'success',
            metadata: { reason, paymentId: id, amountVnd: payment.amountVnd, transactionStatus: result.transactionStatus },
          },
        });
      });
    } catch (error) {
      if (!(error instanceof VnpayError)) throw error;
      await withDatabase(() => this.prisma.$transaction([
        this.prisma.payment.updateMany({ where: { id, status: 'refunding' }, data: { status: 'paid' } }),
        this.prisma.auditEvent.create({
          data: {
            id: randomUUID(), actorUserId: actorId, targetUserId: payment.userId, occurredAt: now,
            eventType: PAYMENT_REFUND_FAILED_EVENT, outcome: 'failure',
            metadata: { reason, paymentId: id, gatewayCode: error.gatewayCode, cause: error.reason },
          },
        }),
      ]));
      throw new HttpException({
        code: 'payment_refund_failed', message: 'The payment gateway did not refund this payment.',
        details: { gatewayCode: error.gatewayCode },
      }, HttpStatus.BAD_GATEWAY);
    }
    const row = await withDatabase(() => this.prisma.payment.findUniqueOrThrow({
      where: { id },
      include: {
        subscription: { select: { endsAt: true } }, user: { select: { emailDisplay: true, emailNormalized: true } },
        discountCode: { select: { code: true } },
      },
    }));
    return {
      ...toPaymentDto(row, now), email: row.user ? row.user.emailDisplay ?? row.user.emailNormalized : null,
      discountCode: row.discountCode?.code ?? null, gatewayTxnNo: row.gatewayTxnNo, responseCode: row.responseCode,
    };
  }

  /** Revenue of the last `days` days (APP_TIME_ZONE), today included. */
  async revenue(days = 30, now = new Date()): Promise<RevenueDto> {
    const timeZone = this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE);
    const dayList: string[] = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const day = todayInTimeZone(timeZone, new Date(now.getTime() - i * DAY_MS));
      if (!dayList.includes(day)) dayList.push(day);
    }
    // One extra day back is read, then rows are kept by their day in APP_TIME_ZONE.
    const since = new Date(now.getTime() - (days + 1) * DAY_MS);
    const rows = await withDatabase(() => this.prisma.payment.findMany({
      where: { OR: [{ createdAt: { gte: since } }, { paidAt: { gte: since } }, { refundedAt: { gte: since } }] },
      select: { planCode: true, status: true, amountVnd: true, listPriceVnd: true, createdAt: true, paidAt: true, refundedAt: true },
    }));
    const inRange = (at: Date | null) => (at ? dayList.includes(todayInTimeZone(timeZone, at)) : false);
    const perDay = new Map<string, RevenueDayDto>(dayList.map((day) => [day, { day, paidVnd: 0, refundedVnd: 0, payments: 0 }]));
    const perPlan = new Map(SERVICE_PLAN_CODES.map((code) => [code, { planCode: code as ServicePlanCode, payments: 0, paidVnd: 0 }]));
    const totals = { paidVnd: 0, refundedVnd: 0, discountVnd: 0, paidCount: 0, refundedCount: 0, failedCount: 0, pendingCount: 0 };
    for (const row of rows) {
      if (inRange(row.paidAt)) {
        const day = perDay.get(todayInTimeZone(timeZone, row.paidAt!))!;
        day.paidVnd += row.amountVnd;
        day.payments += 1;
        totals.paidVnd += row.amountVnd;
        totals.discountVnd += row.listPriceVnd - row.amountVnd;
        totals.paidCount += 1;
        const plan = perPlan.get(row.planCode as ServicePlanCode);
        if (plan) { plan.payments += 1; plan.paidVnd += row.amountVnd; }
      }
      if (row.status === 'refunded' && inRange(row.refundedAt)) {
        perDay.get(todayInTimeZone(timeZone, row.refundedAt!))!.refundedVnd += row.amountVnd;
        totals.refundedVnd += row.amountVnd;
        totals.refundedCount += 1;
      }
      if (inRange(row.createdAt)) {
        if (row.status === 'failed') totals.failedCount += 1;
        if (row.status === 'pending') totals.pendingCount += 1;
      }
    }
    const config = this.vnpay.config();
    return {
      from: dayList[0], to: dayList[dayList.length - 1], ...totals, netVnd: totals.paidVnd - totals.refundedVnd,
      byPlan: [...perPlan.values()], days: [...perDay.values()],
      sandbox: !config || config.payUrl === VNPAY_SANDBOX_PAY_URL,
    };
  }

  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }
}
