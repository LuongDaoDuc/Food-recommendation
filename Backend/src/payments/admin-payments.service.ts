import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';
import { SERVICE_PLAN_CODES, ServicePlanCode } from '../subscriptions/subscriptions';
import {
  AdminPaymentDto, AdminPaymentListDto, AdminPaymentQueryDto, RefundQuoteDto, RevenueDayDto, RevenueDto,
} from './dto/payment.dto';
import {
  PAYMENT_REFUNDED_EVENT, PAYMENT_REFUND_FAILED_EVENT, PAYMENT_REFUND_SETTLED_EVENT, PAYMENT_REFUND_UNKNOWN_EVENT,
  RefundSettleOutcome, orderInfo, refundQuote,
} from './payments';
import { toPaymentDto } from './payments.service';
import { VNPAY_SANDBOX_PAY_URL } from './vnpay';
import { VnpayClient, VnpayError } from './vnpay-client.service';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
const DAY_MS = 24 * 60 * 60_000;
/** Ch.158: tries to record a refund VNPay already made (serialization conflicts only). */
const REFUND_RECORD_ATTEMPTS = 3;
/** Ch.170: the period is read with its start, for the refund quote. */
const ADMIN_INCLUDE = {
  subscription: { select: { startsAt: true, endsAt: true } },
  user: { select: { emailDisplay: true, emailNormalized: true } },
  discountCode: { select: { code: true } },
} as const;
type AdminRow = Prisma.PaymentGetPayload<{ include: typeof ADMIN_INCLUDE }>;

/** Ch.170: the quote is shown only while a refund can be asked (paid, with its period still recorded). */
function quoteOf(row: { status: string; amountVnd: number; subscription: { startsAt: Date; endsAt: Date } | null }, now: Date): RefundQuoteDto | null {
  return row.status === 'paid' && row.subscription ? refundQuote(row.amountVnd, row.subscription, now) : null;
}

function invalidAmount(paidVnd: number) {
  return new BadRequestException({
    code: 'refund_amount_invalid', message: 'The refund must be at least 1 dong and at most what was paid.', details: { max: paidVnd },
  });
}

/** Chapter 137 (A8 part 2): transactions, refunds and revenue for administrators. */
@Injectable()
export class AdminPaymentsService {
  private readonly logger = new Logger(AdminPaymentsService.name);
  /** Ch.159: payments whose refund is being asked of VNPay in this process (not settled by hand meanwhile). */
  private readonly refunding = new Set<string>();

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
        include: ADMIN_INCLUDE,
      }),
    ]));
    return {
      items: rows.map((row) => toAdminDto(row, now)),
      page, limit, total, paymentsOpen: this.vnpay.open,
    };
  }

  /**
   * Refund through the VNPay refund API; the Premium period the payment bought ends now. Ch.170: the amount is the part
   * of the period not used yet (refundQuote) unless the administrator gives another one, from 1 dong up to what was
   * paid; less than what was paid is a partial refund at VNPay. The payment is held as "refunding" (with the amount)
   * while VNPay is asked, so two administrators cannot refund it twice.
   */
  async refund(actorId: string, id: string, reason: string, now = new Date(), amountVnd?: number): Promise<AdminPaymentDto> {
    if (!this.vnpay.open) {
      throw new HttpException({ code: 'payments_closed', message: 'Payment is not available on this server.' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    const payment = await withDatabase(() => this.prisma.payment.findUnique({ where: { id }, include: ADMIN_INCLUDE }));
    if (!payment) throw new NotFoundException({ code: 'payment_not_found', message: 'Payment not found.' });
    const quote = quoteOf(payment, now);
    const refundVnd = amountVnd ?? quote?.suggestedVnd ?? payment.amountVnd;
    if (!Number.isInteger(refundVnd) || refundVnd < 1 || refundVnd > payment.amountVnd) throw invalidAmount(payment.amountVnd);
    const held = await withDatabase(() => this.prisma.payment.updateMany({
      where: { id, status: 'paid', gatewayTxnNo: { not: null } }, data: { status: 'refunding', refundAmountVnd: refundVnd },
    }));
    if (held.count === 0) {
      throw new ConflictException({ code: 'payment_not_refundable', message: 'Only a paid payment can be refunded, once.' });
    }
    this.refunding.add(id);
    try {
      let result: Awaited<ReturnType<VnpayClient['refund']>>;
      try {
        result = await this.vnpay.refund({
          txnRef: payment.txnRef, amountVnd: payment.amountVnd, refundVnd, gatewayTxnNo: payment.gatewayTxnNo!,
          gatewayCreateDate: payment.gatewayCreateDate, orderInfo: orderInfo(payment),
        }, actorId.replace(/-/g, ''), now);
      } catch (error) {
        // Ch.159: only a signed answer with an error code says VNPay did not refund. No answer, an answer cut off or
        // not signed may come after VNPay refunded: the payment stays "refunding" until an administrator settles it.
        const refused = error instanceof VnpayError && error.reason === 'gateway';
        await withDatabase(() => this.prisma.$transaction([
          ...(refused ? [this.prisma.payment.updateMany({ where: { id, status: 'refunding' }, data: { status: 'paid', refundAmountVnd: null } })] : []),
          this.prisma.auditEvent.create({
            data: {
              id: randomUUID(), actorUserId: actorId, targetUserId: payment.userId, occurredAt: now,
              eventType: refused ? PAYMENT_REFUND_FAILED_EVENT : PAYMENT_REFUND_UNKNOWN_EVENT, outcome: 'failure',
              metadata: {
                reason, paymentId: id, refundVnd,
                gatewayCode: error instanceof VnpayError ? error.gatewayCode : null,
                cause: error instanceof VnpayError ? error.reason : 'error',
              },
            },
          }),
        ]));
        if (!refused) {
          this.logger.warn(`VNPay refund of payment ${payment.id} (txnRef ${payment.txnRef}) has no trusted answer; it stays "refunding".`);
          throw new HttpException({
            code: 'payment_refund_unknown',
            message: 'The payment gateway gave no reliable answer; check the payment in the VNPay portal, then settle it here.',
          }, HttpStatus.BAD_GATEWAY);
        }
        throw new HttpException({
          code: 'payment_refund_failed', message: 'The payment gateway did not refund this payment.',
          details: { gatewayCode: (error as VnpayError).gatewayCode },
        }, HttpStatus.BAD_GATEWAY);
      }
      // Ch.158: VNPay has refunded by now, so recording it must not be lost to a write conflict: retried, and a write
      // that still fails is logged with the VNPay numbers (the payment stays "refunding", which the Admin list shows).
      await this.recordRefund(payment, result, async (tx) => {
        await tx.payment.update({
          where: { id }, data: { status: 'refunded', refundedAt: now, refundedBy: actorId, refundTxnNo: result.transactionNo },
        });
        const moved = payment.subscriptionId ? await endRefundedPeriod(tx, payment.subscriptionId, now) : { periods: 0, ms: 0 };
        const codeGivenBack = await giveCodeBack(tx, payment.discountCodeId);
        await tx.auditEvent.create({
          data: {
            id: randomUUID(), actorUserId: actorId, targetUserId: payment.userId, occurredAt: now,
            eventType: PAYMENT_REFUNDED_EVENT, outcome: 'success',
            metadata: {
              reason, paymentId: id, amountVnd: payment.amountVnd, refundVnd, partial: refundVnd < payment.amountVnd,
              suggestedVnd: quote?.suggestedVnd ?? null, usedDays: quote?.usedDays ?? null, periodDays: quote?.periodDays ?? null,
              transactionStatus: result.transactionStatus, codeGivenBack,
              laterPeriodsMoved: moved.periods, laterPeriodsMovedMs: moved.ms,
            },
          },
        });
      });
    } finally {
      this.refunding.delete(id);
    }
    return this.adminDto(id, now);
  }

  /**
   * Ch.159: a payment left "refunding" (VNPay gave no reliable answer, or recording the refund failed) is settled by an
   * administrator who checked it in the VNPay merchant portal: "refunded" records the refund as the API would (the
   * Premium period ends, later ones move up); "not_refunded" makes it paid again, so it can be refunded once more.
   * Refused while this process is still asking VNPay about it.
   */
  async settleRefund(
    actorId: string, id: string, outcome: RefundSettleOutcome, reason: string, refundTxnNo?: string, now = new Date(),
  ): Promise<AdminPaymentDto> {
    if (this.refunding.has(id)) {
      throw new ConflictException({ code: 'payment_refund_in_progress', message: 'This refund is still being asked of the payment gateway.' });
    }
    await this.serializable(async (tx) => {
      const payment = await tx.payment.findUnique({ where: { id } });
      if (!payment) throw new NotFoundException({ code: 'payment_not_found', message: 'Payment not found.' });
      if (payment.status !== 'refunding') {
        throw new ConflictException({ code: 'payment_not_refunding', message: 'Only a payment whose refund is unsettled can be settled by hand.' });
      }
      let moved = { periods: 0, ms: 0 };
      let codeGivenBack = false;
      if (outcome === 'refunded') {
        await tx.payment.update({
          where: { id }, data: { status: 'refunded', refundedAt: now, refundedBy: actorId, refundTxnNo: refundTxnNo ?? null },
        });
        if (payment.subscriptionId) moved = await endRefundedPeriod(tx, payment.subscriptionId, now);
        codeGivenBack = await giveCodeBack(tx, payment.discountCodeId);
      } else {
        await tx.payment.update({ where: { id }, data: { status: 'paid', refundAmountVnd: null } });
      }
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: payment.userId, occurredAt: now,
          eventType: PAYMENT_REFUND_SETTLED_EVENT, outcome: 'success',
          metadata: {
            reason, paymentId: id, outcome, amountVnd: payment.amountVnd, refundVnd: payment.refundAmountVnd ?? payment.amountVnd,
            refundTxnNo: refundTxnNo ?? null, codeGivenBack,
            laterPeriodsMoved: moved.periods, laterPeriodsMovedMs: moved.ms,
          },
        },
      });
    });
    return this.adminDto(id, now);
  }

  private async adminDto(id: string, now: Date): Promise<AdminPaymentDto> {
    const row = await withDatabase(() => this.prisma.payment.findUniqueOrThrow({ where: { id }, include: ADMIN_INCLUDE }));
    return toAdminDto(row, now);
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
      select: {
        planCode: true, status: true, amountVnd: true, listPriceVnd: true, refundAmountVnd: true, createdAt: true, paidAt: true,
        refundedAt: true,
      },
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
        // Ch.170: what went back, which may be a part of what was paid.
        const refunded = row.refundAmountVnd ?? row.amountVnd;
        perDay.get(todayInTimeZone(timeZone, row.refundedAt!))!.refundedVnd += refunded;
        totals.refundedVnd += refunded;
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

  private async recordRefund(
    payment: { id: string; txnRef: string }, result: { transactionNo: string | null },
    fn: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.prisma.$transaction(fn, SERIALIZABLE);
        return;
      } catch (error) {
        const conflict = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
        if (conflict && attempt < REFUND_RECORD_ATTEMPTS) continue;
        this.logger.error(
          `VNPay refunded payment ${payment.id} (txnRef ${payment.txnRef}, refund no. ${result.transactionNo ?? '-'}) `
          + `but recording it failed; it stays "refunding" and must be marked refunded by hand.`,
        );
        if (error instanceof HttpException) throw error;
        rethrowDatabaseError(error);
      }
    }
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

/**
 * Ch.171 (user decision 2026-12-23): a refunded payment gives its discount code back: one use less, and the person may
 * use the code again (PaymentsService.price no longer counts refunded payments).
 */
async function giveCodeBack(tx: Prisma.TransactionClient, discountCodeId: string | null): Promise<boolean> {
  if (!discountCodeId) return false;
  const done = await tx.discountCode.updateMany({ where: { id: discountCodeId, usedCount: { gt: 0 } }, data: { usedCount: { decrement: 1 } } });
  return done.count > 0;
}

function toAdminDto(row: AdminRow, now: Date): AdminPaymentDto {
  return {
    ...toPaymentDto(row, now), email: row.user ? row.user.emailDisplay ?? row.user.emailNormalized : null,
    discountCode: row.discountCode?.code ?? null, gatewayTxnNo: row.gatewayTxnNo, responseCode: row.responseCode,
    refundQuote: quoteOf(row, now),
  };
}

/**
 * Ch.158: ends the refunded Premium period now and moves the periods bought after it earlier by the time it no longer
 * covers. Periods follow each other (a new one starts when the latest ends), so without this a refund of the first
 * of two periods left the account on Free until the refunded period's old end, although the second was paid for.
 */
export async function endRefundedPeriod(
  tx: Prisma.TransactionClient, subscriptionId: string, now: Date,
): Promise<{ periods: number; ms: number }> {
  const period = await tx.subscription.findUnique({ where: { id: subscriptionId } });
  if (!period || period.refundedAt) return { periods: 0, ms: 0 };
  await tx.subscription.update({ where: { id: subscriptionId }, data: { refundedAt: now } });
  const from = Math.max(period.startsAt.getTime(), now.getTime());
  const ms = period.endsAt.getTime() - from;
  if (ms <= 0) return { periods: 0, ms: 0 };
  const later = await tx.subscription.findMany({
    where: { userId: period.userId, refundedAt: null, id: { not: period.id }, startsAt: { gte: period.endsAt } },
    select: { id: true, startsAt: true, endsAt: true },
  });
  for (const row of later) {
    await tx.subscription.update({
      where: { id: row.id },
      data: { startsAt: new Date(row.startsAt.getTime() - ms), endsAt: new Date(row.endsAt.getTime() - ms) },
    });
  }
  return { periods: later.length, ms: later.length > 0 ? ms : 0 };
}
