import {
  BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Payment, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { codeDto } from '../subscriptions/admin-plans.service';
import { ServicePlanCode } from '../subscriptions/subscriptions';
import { CreatePaymentDto, CreatedPaymentDto, PaymentDto, QuoteDto, QuoteResultDto } from './dto/payment.dto';
import {
  MAX_PENDING_PAYMENTS, MAX_PERIODS_AHEAD, MIN_PAYMENT_VND, PAYMENT_CREATED_EVENT, PAYMENT_FAILED_EVENT, PAYMENT_PAID_EVENT,
  PAYMENT_TTL_MINUTES, SettledBy, addMonths, discounted, orderInfo, shownStatus,
} from './payments';
import {
  GatewayResult, IPN_REPLIES, IpnReply, buildPayUrl, isPaid, isUnfinished, resultFromReturn, verifyReturn, vnpayDate,
  vnpayIp,
} from './vnpay';
import { VnpayClient, VnpayError } from './vnpay-client.service';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
/** Statuses in which a discount code counts as used by the account. */
/** A code counts as used by these payments; ch.171: not by a refunded one, which gave the code back. */
const USED_STATUSES = ['paid', 'refunding'];

type PaymentWithEnd = Payment & { subscription?: { endsAt: Date } | null };

/** Chapter 137 (A8 part 2): paying for Premium through VNPay. */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(private readonly prisma: PrismaService, private readonly vnpay: VnpayClient) {}

  /** The price with a discount code, without starting a payment. */
  async quote(userId: string, input: QuoteDto, now = new Date()): Promise<QuoteResultDto> {
    return withDatabase(() => this.prisma.$transaction((tx) => this.price(tx, userId, input, now)));
  }

  /** Starts a payment and returns the VNPay address to send the browser to. */
  async create(userId: string, input: CreatePaymentDto, ip: string | undefined, now = new Date()): Promise<CreatedPaymentDto> {
    const config = this.vnpay.config();
    if (!config) throw paymentsClosed();
    const id = randomUUID();
    const txnRef = id.replace(/-/g, '');
    const expiresAt = new Date(now.getTime() + PAYMENT_TTL_MINUTES * 60_000);
    const createDate = vnpayDate(now);
    let quote!: QuoteResultDto;
    await this.serializable(async (tx) => {
      const pending = await tx.payment.count({ where: { userId, status: 'pending', expiresAt: { gt: now } } });
      if (pending >= MAX_PENDING_PAYMENTS) {
        throw new HttpException({
          code: 'payment_too_many_pending',
          message: `You have ${pending} payments waiting; finish or wait ${PAYMENT_TTL_MINUTES} minutes for them to expire.`,
          details: { limit: MAX_PENDING_PAYMENTS },
        }, HttpStatus.TOO_MANY_REQUESTS);
      }
      quote = await this.price(tx, userId, input, now);
      const discountCodeId = quote.discountCode
        ? (await tx.discountCode.findUniqueOrThrow({ where: { code: quote.discountCode }, select: { id: true } })).id
        : null;
      await tx.payment.create({
        data: {
          id, userId, txnRef, planCode: quote.planCode, months: quote.months, listPriceVnd: quote.listPriceVnd,
          discountCodeId, discountPercent: quote.discountPercent, amountVnd: quote.amountVnd, status: 'pending',
          gatewayCreateDate: createDate, createdAt: now, expiresAt,
        },
      });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: userId, targetUserId: userId, occurredAt: now, eventType: PAYMENT_CREATED_EVENT,
          outcome: 'success',
          metadata: { paymentId: id, planCode: quote.planCode, amountVnd: quote.amountVnd, discountPercent: quote.discountPercent },
        },
      });
    });
    const paymentUrl = buildPayUrl(config, {
      txnRef, amountVnd: quote.amountVnd, orderInfo: orderInfo({ months: quote.months, txnRef }), ipAddr: vnpayIp(ip),
      locale: input.language === 'vi' ? 'vn' : 'en', createDate, expireDate: vnpayDate(expiresAt),
    });
    return { ...toPaymentDto(await this.load(id), now), paymentUrl };
  }

  async mine(userId: string, now = new Date()): Promise<PaymentDto[]> {
    const rows = await withDatabase(() => this.prisma.payment.findMany({
      where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 50,
      include: { subscription: { select: { endsAt: true } } },
    }));
    return rows.map((row) => toPaymentDto(row, now));
  }

  /**
   * The browser came back from VNPay. The parameters are signed by VNPay; the result is confirmed with querydr
   * (the IPN cannot reach a computer without a public address). When querydr cannot be reached, the signed
   * parameters decide.
   */
  async confirmReturn(userId: string, params: Record<string, unknown>, now = new Date()): Promise<PaymentDto> {
    const config = this.vnpay.config();
    if (!config) throw paymentsClosed();
    if (!verifyReturn(config.hashSecret, params)) {
      throw new BadRequestException({ code: 'payment_signature_invalid', message: 'The payment result is not signed by the gateway.' });
    }
    const signed = resultFromReturn(params as Record<string, string>);
    const payment = await this.owned(userId, { txnRef: signed.txnRef });
    if (payment.status !== 'pending') return toPaymentDto(payment, now);
    let confirmed: GatewayResult | null = null;
    try {
      confirmed = await this.vnpay.query({ txnRef: payment.txnRef, gatewayCreateDate: payment.gatewayCreateDate, orderInfo: orderInfo(payment) }, now);
    } catch (error) {
      if (!(error instanceof VnpayError)) throw error;
      this.logger.warn(`querydr for ${payment.txnRef} failed (${error.reason} ${error.gatewayCode ?? ''}); using the signed return`);
    }
    if (confirmed && !isUnfinished(confirmed)) await this.settle(payment, confirmed, 'querydr', now);
    else if (!isUnfinished(signed)) await this.settle(payment, signed, 'return', now);
    return toPaymentDto(await this.load(payment.id), now);
  }

  /** Asks VNPay again about one of the caller's payments (the browser may have been closed before coming back). */
  async check(userId: string, id: string, now = new Date()): Promise<PaymentDto> {
    if (!this.vnpay.open) throw paymentsClosed();
    const payment = await this.owned(userId, { id });
    if (payment.status !== 'pending') return toPaymentDto(payment, now);
    try {
      const result = await this.vnpay.query({ txnRef: payment.txnRef, gatewayCreateDate: payment.gatewayCreateDate, orderInfo: orderInfo(payment) }, now);
      if (!isUnfinished(result)) await this.settle(payment, result, 'querydr', now);
    } catch (error) {
      if (!(error instanceof VnpayError)) throw error;
      // 91: VNPay has no such transaction: the customer never paid. Once expired it can no longer be paid.
      if (error.gatewayCode === '91' && payment.expiresAt <= now) {
        await this.settle(payment, { ...emptyResult(payment), responseCode: '91', transactionStatus: '' }, 'querydr', now);
      } else if (error.gatewayCode !== '91') {
        throw gatewayUnavailable(error);
      }
    }
    return toPaymentDto(await this.load(payment.id), now);
  }

  /** IPN from VNPay (server to server). Kept for a deployment with a public HTTPS address. */
  async ipn(params: Record<string, unknown>, now = new Date()): Promise<IpnReply> {
    try {
      const config = this.vnpay.config();
      if (!config) return IPN_REPLIES.unknown;
      if (!verifyReturn(config.hashSecret, params)) return IPN_REPLIES.invalidSignature;
      const result = resultFromReturn(params as Record<string, string>);
      const payment = await withDatabase(() => this.prisma.payment.findUnique({ where: { txnRef: result.txnRef } }));
      if (!payment) return IPN_REPLIES.notFound;
      if (result.amountVnd !== payment.amountVnd) return IPN_REPLIES.invalidAmount;
      if (payment.status !== 'pending') return IPN_REPLIES.alreadyConfirmed;
      // Ch.174: not finished yet, so there is no result to record. 99 asks VNPay to call again (its docs: it stops
      // after 00 or 02, else up to 10 calls 5 minutes apart).
      if (isUnfinished(result)) return IPN_REPLIES.unknown;
      const settled = await this.settle(payment, result, 'ipn', now);
      return settled ? IPN_REPLIES.ok : IPN_REPLIES.alreadyConfirmed;
    } catch (error) {
      this.logger.warn(`IPN failed: ${(error as Error).message}`);
      return IPN_REPLIES.unknown;
    }
  }

  /**
   * Records the result once: paid gives a Premium period starting when the latest period in force ends (or now);
   * anything else marks the payment failed. Returns false when another request settled it first. A result whose
   * order number or amount differs from the payment is never applied.
   */
  async settle(payment: Payment, result: GatewayResult, by: SettledBy, now = new Date()): Promise<boolean> {
    if (result.txnRef !== payment.txnRef || (result.responseCode !== '91' && result.amountVnd !== payment.amountVnd)) {
      this.logger.warn(`Result for ${payment.txnRef} does not match the payment (${result.txnRef}, ${result.amountVnd}); ignored`);
      return false;
    }
    const paid = isPaid(result);
    let settled = false;
    await this.serializable(async (tx) => {
      settled = false;
      const gateway = {
        // "response/transaction status", e.g. 00/00 paid, 24/02 cancelled by the customer.
        responseCode: `${result.responseCode}/${result.transactionStatus}`.slice(0, 8),
        gatewayTxnNo: result.transactionNo, bankCode: result.bankCode, gatewayPayDate: result.payDate,
      };
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: paid ? { status: 'paid', paidAt: now, ...gateway } : { status: 'failed', failedAt: now, ...gateway },
      });
      if (claimed.count === 0) return;
      settled = true;
      let subscriptionId: string | null = null;
      let endsAt: Date | null = null;
      if (paid && payment.userId) {
        const latest = await tx.subscription.findFirst({
          where: { userId: payment.userId, refundedAt: null, endsAt: { gt: now } }, orderBy: { endsAt: 'desc' }, select: { endsAt: true },
        });
        const startsAt = latest ? latest.endsAt : now;
        endsAt = addMonths(startsAt, payment.months);
        subscriptionId = randomUUID();
        await tx.subscription.create({
          data: { id: subscriptionId, userId: payment.userId, planCode: payment.planCode, priceVnd: payment.amountVnd, startsAt, endsAt, createdAt: now },
        });
        await tx.payment.update({ where: { id: payment.id }, data: { subscriptionId } });
      }
      if (paid && payment.discountCodeId) {
        await tx.discountCode.update({ where: { id: payment.discountCodeId }, data: { usedCount: { increment: 1 } } });
      }
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: null, targetUserId: payment.userId, occurredAt: now,
          eventType: paid ? PAYMENT_PAID_EVENT : PAYMENT_FAILED_EVENT, outcome: paid ? 'success' : 'failure',
          metadata: {
            paymentId: payment.id, amountVnd: payment.amountVnd, planCode: payment.planCode, settledBy: by,
            responseCode: result.responseCode, transactionStatus: result.transactionStatus,
            subscriptionId, premiumUntil: endsAt?.toISOString() ?? null,
          },
        },
      });
    }, 3);
    return settled;
  }

  /** Price check shared by quote and create (inside a transaction). */
  private async price(tx: Prisma.TransactionClient, userId: string, input: QuoteDto, now: Date): Promise<QuoteResultDto> {
    const plan = await tx.servicePlan.findUnique({ where: { code: input.planCode } });
    if (!plan || !plan.active) {
      throw new ConflictException({ code: 'service_plan_not_on_sale', message: 'This plan is not on sale.' });
    }
    // Ch.172: payments still waiting count too, as the periods they would buy if paid; before, three payments opened
    // at once all passed with one period ahead and gave four. On Free the first waiting payment would start now.
    const periods = await tx.subscription.findMany({
      where: { userId, refundedAt: null, endsAt: { gt: now } }, select: { startsAt: true, endsAt: true },
    });
    const waiting = await tx.payment.count({ where: { userId, status: 'pending', expiresAt: { gt: now } } });
    const paidAhead = periods.filter((p) => p.startsAt > now).length;
    const ahead = periods.length > 0 ? paidAhead + waiting : Math.max(0, waiting - 1);
    if (ahead >= MAX_PERIODS_AHEAD) {
      const until = periods.reduce<Date | null>((max, p) => (max === null || p.endsAt > max ? p.endsAt : max), null);
      throw new ConflictException({
        code: 'premium_too_far_ahead',
        message: `You already have ${ahead} Premium periods bought ahead or waiting to be paid; buy again after the next one starts.`,
        details: { limit: MAX_PERIODS_AHEAD, paidAhead, waiting, premiumUntil: until?.toISOString() ?? null },
      });
    }
    let percent = 0;
    if (input.discountCode) {
      const row = await tx.discountCode.findUnique({ where: { code: input.discountCode } });
      if (!row || codeDto(row, now).state !== 'active') throw discountInvalid();
      const mine = await tx.payment.count({
        where: {
          userId, discountCodeId: row.id,
          OR: [{ status: { in: USED_STATUSES } }, { status: 'pending', expiresAt: { gt: now } }],
        },
      });
      if (mine > 0) {
        throw new ConflictException({
          code: 'discount_code_already_used', message: 'You have already used this code, or a payment with it is waiting.',
        });
      }
      if (row.maxUses !== null) {
        // Payments waiting with this code hold a use until they expire, so the limit cannot be passed.
        const waiting = await tx.payment.count({ where: { discountCodeId: row.id, status: 'pending', expiresAt: { gt: now } } });
        if (row.usedCount + waiting >= row.maxUses) throw discountInvalid();
      }
      percent = row.percent;
    }
    const amountVnd = discounted(plan.priceVnd, percent);
    if (amountVnd < MIN_PAYMENT_VND) {
      throw new BadRequestException({
        code: 'payment_amount_too_low', message: `The gateway takes at least ${MIN_PAYMENT_VND} dong.`,
        details: { minimumVnd: MIN_PAYMENT_VND, amountVnd },
      });
    }
    return {
      planCode: plan.code as ServicePlanCode, months: plan.months, listPriceVnd: plan.priceVnd,
      discountCode: percent ? input.discountCode! : null, discountPercent: percent, amountVnd,
    };
  }

  private async owned(userId: string, where: { id: string } | { txnRef: string }): Promise<PaymentWithEnd> {
    const row = await withDatabase(() => this.prisma.payment.findUnique({
      where: where as Prisma.PaymentWhereUniqueInput, include: { subscription: { select: { endsAt: true } } },
    }));
    if (!row || row.userId !== userId) throw new NotFoundException({ code: 'payment_not_found', message: 'Payment not found.' });
    return row;
  }

  private async load(id: string): Promise<PaymentWithEnd> {
    const row = await withDatabase(() => this.prisma.payment.findUnique({ where: { id }, include: { subscription: { select: { endsAt: true } } } }));
    if (!row) throw new NotFoundException({ code: 'payment_not_found', message: 'Payment not found.' });
    return row;
  }

  /** Serializable transaction; `attempts` > 1 retries a serialization failure (settling must not be lost). */
  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>, attempts = 1): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034' && attempts > 1) {
        return this.serializable(fn, attempts - 1);
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }
}

export function toPaymentDto(row: PaymentWithEnd, now: Date): PaymentDto {
  return {
    id: row.id, planCode: row.planCode as ServicePlanCode, months: row.months, listPriceVnd: row.listPriceVnd,
    discountPercent: row.discountPercent, amountVnd: row.amountVnd, status: shownStatus(row, now), txnRef: row.txnRef,
    bankCode: row.bankCode, createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null, refundedAt: row.refundedAt?.toISOString() ?? null,
    premiumUntil: row.status === 'paid' ? row.subscription?.endsAt.toISOString() ?? null : null,
    // Ch.170: refunds before the column were in full (the migration fills them in; `?? amountVnd` for safety).
    refundAmountVnd: row.status === 'refunding' || row.status === 'refunded' ? row.refundAmountVnd ?? row.amountVnd : null,
  };
}

const emptyResult = (payment: Payment): GatewayResult => ({
  txnRef: payment.txnRef, amountVnd: payment.amountVnd, responseCode: '', transactionStatus: '', transactionNo: null,
  bankCode: null, payDate: null,
});

function paymentsClosed() {
  return new ServiceUnavailableException({ code: 'payments_closed', message: 'Payment is not available on this server.' });
}
function discountInvalid() {
  return new BadRequestException({ code: 'discount_code_invalid', message: 'This discount code cannot be used.' });
}
export function gatewayUnavailable(error: VnpayError) {
  return new HttpException({
    code: 'payment_gateway_unavailable', message: 'The payment gateway did not answer; try again later.',
    details: { gatewayCode: error.gatewayCode },
  }, HttpStatus.BAD_GATEWAY);
}
