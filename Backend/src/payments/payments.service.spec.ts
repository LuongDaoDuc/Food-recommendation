import { Prisma } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { AdminPaymentsService } from './admin-payments.service';
import { PaymentsService } from './payments.service';
import { refundQuote } from './payments';
import { GatewayResult, VnpayConfig, signedQuery } from './vnpay';
import { VnpayError } from './vnpay-client.service';

const SECRET = 'TESTSECRETTESTSECRETTESTSECRET12';
const CONFIG: VnpayConfig = {
  tmnCode: 'TESTTMN1', hashSecret: SECRET, returnUrl: 'http://localhost:5173/account/payment-result',
  payUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html', apiUrl: 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
};
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ADMIN = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-20T10:00:00.000Z');

type Row = Record<string, any>;

/** Matches the where clauses the payment services use. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('gt' in cond && !(value > cond.gt)) return false;
      if ('gte' in cond && !(value >= cond.gte)) return false;
      if ('in' in cond && !cond.in.includes(value)) return false;
      if ('not' in cond && cond.not === null && value === null) return false;
      if ('not' in cond && cond.not !== null && value === cond.not) return false;
      return true;
    }
    return value === cond;
  });
}

function fakeDb() {
  const db = {
    payments: [] as Row[], codes: [] as Row[], subs: [] as Row[], audits: [] as Row[],
    plans: [
      { code: 'premium_month', months: 1, priceVnd: 49000, active: true },
      { code: 'premium_year', months: 12, priceVnd: 490000, active: true },
    ] as Row[],
  };
  const withSub = (p: Row | undefined) => p && { ...p, subscription: db.subs.find((s) => s.id === p.subscriptionId) ?? null, user: { emailDisplay: null, emailNormalized: 'u@example.com' }, discountCode: db.codes.find((c) => c.id === p.discountCodeId) ?? null };
  const prisma: Row = {
    payment: {
      count: jest.fn(async ({ where }: Row = {}) => db.payments.filter((p) => matches(p, where)).length),
      create: jest.fn(async ({ data }: Row) => { const row = { refundedAt: null, paidAt: null, subscriptionId: null, gatewayTxnNo: null, bankCode: null, responseCode: null, ...data }; db.payments.push(row); return row; }),
      findUnique: jest.fn(async ({ where }: Row) => withSub(db.payments.find((p) => matches(p, where))) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: Row) => withSub(db.payments.find((p) => matches(p, where)))),
      findMany: jest.fn(async ({ where }: Row = {}) => db.payments.filter((p) => matches(p, where)).map(withSub)),
      updateMany: jest.fn(async ({ where, data }: Row) => {
        const rows = db.payments.filter((p) => matches(p, where));
        rows.forEach((p) => Object.assign(p, data));
        return { count: rows.length };
      }),
      update: jest.fn(async ({ where, data }: Row) => Object.assign(db.payments.find((p) => p.id === where.id)!, data)),
    },
    discountCode: {
      findUnique: jest.fn(async ({ where }: Row) => db.codes.find((c) => matches(c, where)) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: Row) => db.codes.find((c) => matches(c, where))),
      updateMany: jest.fn(async ({ where, data }: Row) => {
        const rows = db.codes.filter((c) => matches(c, where));
        rows.forEach((c) => { c.usedCount -= data.usedCount.decrement; });
        return { count: rows.length };
      }),
      update: jest.fn(async ({ where, data }: Row) => {
        const row = db.codes.find((c) => c.id === where.id)!;
        row.usedCount += data.usedCount.increment;
        return row;
      }),
    },
    servicePlan: { findUnique: jest.fn(async ({ where }: Row) => db.plans.find((p) => p.code === where.code) ?? null) },
    subscription: {
      findFirst: jest.fn(async ({ where }: Row) => db.subs.filter((s) => matches(s, where)).sort((a, b) => b.endsAt - a.endsAt)[0] ?? null),
      findUnique: jest.fn(async ({ where }: Row) => db.subs.find((s) => s.id === where.id) ?? null),
      findMany: jest.fn(async ({ where }: Row) => db.subs.filter((s) => matches(s, where))),
      update: jest.fn(async ({ where, data }: Row) => Object.assign(db.subs.find((s) => s.id === where.id)!, data)),
      create: jest.fn(async ({ data }: Row) => { db.subs.push({ refundedAt: null, ...data }); return data; }),
      updateMany: jest.fn(async ({ where, data }: Row) => {
        const rows = db.subs.filter((s) => matches(s, where));
        rows.forEach((s) => Object.assign(s, data));
        return { count: rows.length };
      }),
    },
    auditEvent: { create: jest.fn(async ({ data }: Row) => { db.audits.push(data); return data; }) },
  };
  prisma.$transaction = jest.fn(async (arg: unknown) => (typeof arg === 'function' ? (arg as (tx: Row) => unknown)(prisma) : Promise.all(arg as Promise<unknown>[])));
  return { db, prisma };
}

function setup(opts: { open?: boolean; query?: (txnRef: string) => GatewayResult | VnpayError; refund?: () => object | VnpayError } = {}) {
  const { db, prisma } = fakeDb();
  const vnpay = {
    config: () => (opts.open === false ? null : CONFIG),
    get open() { return opts.open !== false; },
    query: jest.fn(async (p: { txnRef: string }) => {
      const result = opts.query ? opts.query(p.txnRef) : new VnpayError('network', null, 'down');
      if (result instanceof VnpayError) throw result;
      return result;
    }),
    refund: jest.fn(async () => {
      const result = opts.refund ? opts.refund() : { responseCode: '00', transactionNo: '99', transactionStatus: '05' };
      if (result instanceof VnpayError) throw result;
      return result;
    }),
  };
  const config = { get: (_k: string, fallback?: string) => fallback };
  return {
    db, prisma, vnpay,
    service: new PaymentsService(prisma as never, vnpay as never),
    admin: new AdminPaymentsService(prisma as never, vnpay as never, config as never),
  };
}

const paid = (txnRef: string, amountVnd: number, status = '00'): GatewayResult => ({
  txnRef, amountVnd, responseCode: '00', transactionStatus: status, transactionNo: '14000001', bankCode: 'NCB', payDate: '20261220170100',
});
/** The parameters VNPay adds to the return URL, signed with the test secret. */
function signedReturn(txnRef: string, amountVnd: number, responseCode = '00', status = '00') {
  const params: Record<string, string> = {
    vnp_Amount: String(amountVnd * 100), vnp_BankCode: 'NCB', vnp_OrderInfo: `Premium 1 month order ${txnRef}`,
    vnp_PayDate: '20261220170100', vnp_ResponseCode: responseCode, vnp_TmnCode: 'TESTTMN1', vnp_TransactionNo: '14000001',
    vnp_TransactionStatus: status, vnp_TxnRef: txnRef,
  };
  return { ...params, vnp_SecureHash: createHmac('sha512', SECRET).update(signedQuery(params)).digest('hex') };
}
async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return ((error as HttpException).getResponse() as { code?: string }).code;
  }
}
const addCode = (db: Row, over: Row = {}) => {
  const row = { id: 'c0de0000-0000-4000-8000-000000000001', code: 'SAVE15', percent: 15, maxUses: null, usedCount: 0, expiresAt: null, disabledAt: null, createdAt: NOW, ...over };
  db.codes.push(row);
  return row;
};

describe('chapter 137: PaymentsService.create and quote', () => {
  it('refuses when the VNPay settings are missing', async () => {
    expect(await code(setup({ open: false }).service.create(USER, { planCode: 'premium_month' }, '::1', NOW))).toBe('payments_closed');
  });

  it('starts a pending payment for 15 minutes and returns a signed VNPay address with the amount x100', async () => {
    const { service, db } = setup();
    const created = await service.create(USER, { planCode: 'premium_year', language: 'vi' }, '::1', NOW);
    expect(created).toMatchObject({ status: 'pending', amountVnd: 490000, listPriceVnd: 490000, months: 12, discountPercent: 0 });
    expect(created.expiresAt).toBe('2026-12-20T10:15:00.000Z');
    const params = new URL(created.paymentUrl).searchParams;
    expect(params.get('vnp_Amount')).toBe('49000000');
    expect(params.get('vnp_Locale')).toBe('vn');
    expect(params.get('vnp_IpAddr')).toBe('127.0.0.1');
    expect(params.get('vnp_CreateDate')).toBe('20261220170000');
    expect(params.get('vnp_ExpireDate')).toBe('20261220171500');
    expect(params.get('vnp_TxnRef')).toBe(created.txnRef);
    expect(db.audits.map((a) => a.eventType)).toEqual(['payment.created']);
  });

  it('applies a discount code and holds a use while the payment waits', async () => {
    const { service, db } = setup();
    addCode(db, { maxUses: 1 });
    expect(await service.quote(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, NOW)).toMatchObject({ amountVnd: 41650, discountPercent: 15 });
    await service.create(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW);
    // The same account again, then another account while the only use is held.
    expect(await code(service.create(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW))).toBe('discount_code_already_used');
    expect(await code(service.create(OTHER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW))).toBe('discount_code_invalid');
    // After the wait the use is free again.
    const later = new Date(NOW.getTime() + 16 * 60_000);
    expect(await service.quote(OTHER, { planCode: 'premium_month', discountCode: 'SAVE15' }, later)).toMatchObject({ amountVnd: 41650 });
  });

  it('refuses unknown, disabled or expired codes, plans off sale, too many waiting payments and amounts under 5,000 dong', async () => {
    const { service, db } = setup();
    expect(await code(service.quote(USER, { planCode: 'premium_month', discountCode: 'NOPE' }, NOW))).toBe('discount_code_invalid');
    addCode(db, { code: 'OFFCODE', disabledAt: NOW, id: 'c0de0000-0000-4000-8000-000000000002' });
    expect(await code(service.quote(USER, { planCode: 'premium_month', discountCode: 'OFFCODE' }, NOW))).toBe('discount_code_invalid');
    addCode(db, { code: 'BIG90', percent: 90, id: 'c0de0000-0000-4000-8000-000000000003' });
    expect(await code(service.quote(USER, { planCode: 'premium_month', discountCode: 'BIG90' }, NOW))).toBe('payment_amount_too_low');
    expect(await service.quote(USER, { planCode: 'premium_year', discountCode: 'BIG90' }, NOW)).toMatchObject({ amountVnd: 49000 });
    db.plans[0].active = false;
    expect(await code(service.quote(USER, { planCode: 'premium_month' }, NOW))).toBe('service_plan_not_on_sale');
    for (let i = 0; i < 3; i += 1) await service.create(USER, { planCode: 'premium_year' }, undefined, NOW);
    expect(await code(service.create(USER, { planCode: 'premium_year' }, undefined, NOW))).toBe('payment_too_many_pending');
  });
});

describe('chapter 137: confirming a payment', () => {
  it('rejects an unsigned return and a payment of another account', async () => {
    const { service } = setup();
    const created = await service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    const params = signedReturn(created.txnRef, 49000);
    expect(await code(service.confirmReturn(USER, { ...params, vnp_ResponseCode: '24' }, NOW))).toBe('payment_signature_invalid');
    expect(await code(service.confirmReturn(OTHER, params, NOW))).toBe('payment_not_found');
  });

  it('confirms with querydr and starts Premium after the period in force; a second return changes nothing', async () => {
    const { service, db } = setup({ query: (txnRef) => paid(txnRef, 49000) });
    db.subs.push({ id: 'old', userId: USER, planCode: 'premium_month', startsAt: NOW, endsAt: new Date('2027-01-05T00:00:00Z'), refundedAt: null });
    const created = await service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    const result = await service.confirmReturn(USER, signedReturn(created.txnRef, 49000), NOW);
    expect(result).toMatchObject({ status: 'paid', premiumUntil: '2027-02-05T00:00:00.000Z', bankCode: 'NCB' });
    expect(db.subs).toHaveLength(2);
    expect(db.subs[1]).toMatchObject({ startsAt: new Date('2027-01-05T00:00:00Z'), priceVnd: 49000 });
    expect(db.audits.at(-1)).toMatchObject({ eventType: 'payment.paid', metadata: expect.objectContaining({ settledBy: 'querydr' }) });
    await service.confirmReturn(USER, signedReturn(created.txnRef, 49000), NOW);
    expect(db.subs).toHaveLength(2);
  });

  it('uses the signed return when querydr cannot be reached, and counts the discount use only when paid', async () => {
    const { service, db } = setup();
    const row = addCode(db);
    const created = await service.create(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW);
    expect(row.usedCount).toBe(0);
    const result = await service.confirmReturn(USER, signedReturn(created.txnRef, 41650), NOW);
    expect(result).toMatchObject({ status: 'paid', premiumUntil: '2027-01-20T10:00:00.000Z' });
    expect(row.usedCount).toBe(1);
    expect(db.audits.at(-1)!.metadata.settledBy).toBe('return');
  });

  it('marks a cancelled payment failed and never applies a result with another amount', async () => {
    const { service, db } = setup({ query: (txnRef) => ({ ...paid(txnRef, 49000), transactionStatus: '02' }) });
    const created = await service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    expect(await service.confirmReturn(USER, signedReturn(created.txnRef, 49000, '24', '02'), NOW)).toMatchObject({ status: 'failed' });
    expect(db.subs).toHaveLength(0);
    const other = setup({ query: (txnRef) => paid(txnRef, 1000) });
    const second = await other.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    expect(await other.service.confirmReturn(USER, signedReturn(second.txnRef, 1000), NOW)).toMatchObject({ status: 'pending' });
    expect(other.db.subs).toHaveLength(0);
  });

  it('check: still pending while unfinished, failed once expired and unknown to VNPay (91), 502 when VNPay is down', async () => {
    let answer: GatewayResult | VnpayError = new VnpayError('network', null, 'down');
    const { service } = setup({ query: () => answer });
    const created = await service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    expect(await code(service.check(USER, created.id, NOW))).toBe('payment_gateway_unavailable');
    answer = { ...paid(created.txnRef, 49000), transactionStatus: '01' };
    expect(await service.check(USER, created.id, NOW)).toMatchObject({ status: 'pending' });
    answer = new VnpayError('gateway', '91', 'not found');
    expect(await service.check(USER, created.id, NOW)).toMatchObject({ status: 'pending' });
    const late = new Date(NOW.getTime() + 20 * 60_000);
    expect(await service.check(USER, created.id, late)).toMatchObject({ status: 'failed' });
  });
});

describe('chapter 137: IPN', () => {
  it('answers 97, 01, 04, 00 then 02 as the docs ask', async () => {
    const { service, db } = setup();
    const created = await service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    const params = signedReturn(created.txnRef, 49000);
    expect(await service.ipn({ ...params, vnp_Amount: '1' }, NOW)).toMatchObject({ RspCode: '97' });
    expect(await service.ipn(signedReturn('nosuchorder1', 49000), NOW)).toMatchObject({ RspCode: '01' });
    expect(await service.ipn(signedReturn(created.txnRef, 1000), NOW)).toMatchObject({ RspCode: '04' });
    expect(await service.ipn(params, NOW)).toEqual({ RspCode: '00', Message: 'Confirm Success' });
    expect(db.subs).toHaveLength(1);
    expect(await service.ipn(params, NOW)).toMatchObject({ RspCode: '02' });
    expect(await setup({ open: false }).service.ipn(params, NOW)).toMatchObject({ RspCode: '99' });
  });

  it('ch.174: an unfinished payment (transaction status 01) stays waiting and is asked for again; the later result counts', async () => {
    const { service, db } = setup();
    const created = await service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    expect(await service.ipn(signedReturn(created.txnRef, 49000, '00', '01'), NOW)).toMatchObject({ RspCode: '99' });
    expect(db.payments[0]).toMatchObject({ status: 'pending' });
    expect(db.audits.map((a) => a.eventType)).toEqual(['payment.created']);
    expect(await service.ipn(signedReturn(created.txnRef, 49000), NOW)).toMatchObject({ RspCode: '00' });
    expect(db.payments[0]).toMatchObject({ status: 'paid' });
    expect(db.subs).toHaveLength(1);
    // Once settled, a late "not finished" call changes nothing and VNPay may stop.
    expect(await service.ipn(signedReturn(created.txnRef, 49000, '00', '01'), NOW)).toMatchObject({ RspCode: '02' });
    expect(db.payments[0]).toMatchObject({ status: 'paid' });
  });
});

describe('chapter 137: refunds and revenue (administrators)', () => {
  async function paidPayment(opts: Parameters<typeof setup>[0] = {}) {
    const amounts = new Map<string, number>();
    const ctx = setup({ query: (txnRef) => paid(txnRef, amounts.get(txnRef) ?? 490000), ...opts });
    const track = ctx.prisma.payment.create.getMockImplementation()!;
    ctx.prisma.payment.create.mockImplementation(async (arg: Row) => { amounts.set(arg.data.txnRef, arg.data.amountVnd); return track(arg); });
    const created = await ctx.service.create(USER, { planCode: 'premium_year' }, undefined, NOW);
    await ctx.service.confirmReturn(USER, signedReturn(created.txnRef, 490000), NOW);
    return { ...ctx, id: created.id };
  }

  it('refunds in full, ends the Premium period and refuses a second refund', async () => {
    const { admin, db, id, vnpay } = await paidPayment();
    const later = new Date(NOW.getTime() + 3_600_000);
    const result = await admin.refund(ADMIN, id, 'customer asked', later, 490000);
    expect(result).toMatchObject({ status: 'refunded', refundedAt: later.toISOString(), email: 'u@example.com', refundAmountVnd: 490000 });
    expect(vnpay.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amountVnd: 490000, refundVnd: 490000, gatewayTxnNo: '14000001' }), ADMIN.replace(/-/g, ''), later,
    );
    expect(db.subs[0].refundedAt).toEqual(later);
    expect(db.audits.at(-1)).toMatchObject({ eventType: 'admin.payment_refunded', actorUserId: ADMIN, metadata: expect.objectContaining({ reason: 'customer asked' }) });
    expect(await code(admin.refund(ADMIN, id, 'again', later))).toBe('payment_not_refundable');
  });

  it('ch.158: refunding the first of two periods moves the second up, so Premium stays without a gap', async () => {
    const amounts = new Map<string, number>();
    const ctx = setup({ query: (txnRef) => paid(txnRef, amounts.get(txnRef) ?? 49000) });
    const track = ctx.prisma.payment.create.getMockImplementation()!;
    ctx.prisma.payment.create.mockImplementation(async (arg: Row) => { amounts.set(arg.data.txnRef, arg.data.amountVnd); return track(arg); });
    const first = await ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    await ctx.service.confirmReturn(USER, signedReturn(first.txnRef, 49000), NOW);
    const second = await ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    await ctx.service.confirmReturn(USER, signedReturn(second.txnRef, 49000), NOW);
    const [a, b] = ctx.db.subs;
    expect(b.startsAt).toEqual(a.endsAt);
    const length = b.endsAt.getTime() - b.startsAt.getTime();
    const tenDays = new Date(NOW.getTime() + 10 * 86_400_000);
    await ctx.admin.refund(ADMIN, first.id, 'customer asked', tenDays);
    expect(a.refundedAt).toEqual(tenDays);
    expect(b.startsAt).toEqual(tenDays);
    expect(b.endsAt.getTime() - b.startsAt.getTime()).toBe(length);
    expect(ctx.db.audits.at(-1)).toMatchObject({ metadata: expect.objectContaining({ laterPeriodsMoved: 1 }) });
  });

  it('ch.158: a write conflict after VNPay refunded is retried, so the refund is recorded', async () => {
    const { admin, db, id, prisma } = await paidPayment();
    const real = prisma.$transaction.getMockImplementation()!;
    prisma.$transaction.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' });
    });
    prisma.$transaction.mockImplementation(real);
    const result = await admin.refund(ADMIN, id, 'customer asked', NOW);
    expect(result.status).toBe('refunded');
    expect(db.subs[0].refundedAt).toEqual(NOW);
  });

  it('ch.158: refunding a period that is already over moves nothing', async () => {
    const { admin, db, id } = await paidPayment();
    db.subs.push({ id: 'next', userId: USER, startsAt: db.subs[0].endsAt, endsAt: new Date(db.subs[0].endsAt.getTime() + 86_400_000), refundedAt: null });
    const after = new Date(db.subs[0].endsAt.getTime() + 3_600_000);
    const start = db.subs[1].startsAt;
    await admin.refund(ADMIN, id, 'customer asked', after, 1000); // ch.170: nothing is unused, so an amount is given
    expect(db.subs[1].startsAt).toEqual(start);
  });

  it('puts the payment back to paid and reports the gateway code when VNPay refuses', async () => {
    const { admin, db, id } = await paidPayment({ refund: () => new VnpayError('gateway', '95', 'refused') });
    expect(await code(admin.refund(ADMIN, id, 'customer asked', NOW))).toBe('payment_refund_failed');
    expect(db.payments[0].status).toBe('paid');
    expect(db.subs[0].refundedAt).toBeNull();
    expect(db.audits.at(-1)).toMatchObject({ eventType: 'admin.payment_refund_failed', outcome: 'failure' });
  });

  it.each([
    ['no answer', () => new VnpayError('network', null, 'VNPay did not answer')],
    ['an unsigned answer', () => new VnpayError('checksum', '00', 'bad checksum')],
    ['an unexpected error', () => { throw new Error('socket hang up'); }],
  ])('ch.159: after %s the payment stays "refunding" (VNPay may have refunded) and is not refunded twice', async (_label, fail) => {
    const { admin, db, id } = await paidPayment({ refund: fail as () => VnpayError });
    expect(await code(admin.refund(ADMIN, id, 'customer asked', NOW))).toBe('payment_refund_unknown');
    expect(db.payments[0].status).toBe('refunding');
    expect(db.subs[0].refundedAt).toBeNull();
    expect(db.audits.at(-1)).toMatchObject({ eventType: 'admin.payment_refund_unknown', outcome: 'failure' });
    expect(await code(admin.refund(ADMIN, id, 'again', NOW))).toBe('payment_not_refundable');
  });

  it('ch.159: a payment left "refunding" is settled by hand as refunded: the period ends, later ones move up', async () => {
    const { admin, db, id } = await paidPayment({ refund: () => new VnpayError('network', null, 'timeout') });
    await code(admin.refund(ADMIN, id, 'customer asked', NOW));
    const later = new Date(NOW.getTime() + 3_600_000);
    const result = await admin.settleRefund(ADMIN, id, 'refunded', 'seen in the VNPay portal', 'R123', later);
    expect(result).toMatchObject({ status: 'refunded', refundedAt: later.toISOString() });
    expect(db.payments[0]).toMatchObject({ refundTxnNo: 'R123', refundedBy: ADMIN });
    expect(db.subs[0].refundedAt).toEqual(later);
    expect(db.audits.at(-1)).toMatchObject({
      eventType: 'admin.payment_refund_settled', actorUserId: ADMIN,
      metadata: expect.objectContaining({ outcome: 'refunded', reason: 'seen in the VNPay portal' }),
    });
    expect(await code(admin.settleRefund(ADMIN, id, 'not_refunded', 'again', undefined, later))).toBe('payment_not_refunding');
  });

  it('ch.159: settled as not refunded, the payment is paid again and can be refunded once more', async () => {
    let answer: () => object | VnpayError = () => new VnpayError('network', null, 'timeout');
    const { admin, db, id } = await paidPayment({ refund: () => answer() });
    await code(admin.refund(ADMIN, id, 'customer asked', NOW));
    const result = await admin.settleRefund(ADMIN, id, 'not_refunded', 'not in the VNPay portal', undefined, NOW);
    expect(result.status).toBe('paid');
    expect(db.subs[0].refundedAt).toBeNull();
    answer = () => ({ responseCode: '00', transactionNo: '77', transactionStatus: '05' });
    expect((await admin.refund(ADMIN, id, 'customer asked', NOW)).status).toBe('refunded');
  });

  it('ch.159: only a "refunding" payment can be settled, and not while VNPay is still being asked', async () => {
    let release!: () => void;
    const { admin, id, vnpay } = await paidPayment();
    expect(await code(admin.settleRefund(ADMIN, id, 'refunded', 'too early'))).toBe('payment_not_refunding');
    expect(await code(admin.settleRefund(ADMIN, '00000000-0000-4000-8000-000000000000', 'refunded', 'unknown'))).toBe('payment_not_found');
    vnpay.refund.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ responseCode: '00', transactionNo: '99', transactionStatus: '05' });
    }));
    const running = admin.refund(ADMIN, id, 'customer asked', NOW);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await code(admin.settleRefund(ADMIN, id, 'not_refunded', 'meanwhile'))).toBe('payment_refund_in_progress');
    release();
    expect((await running).status).toBe('refunded');
  });

  it('ch.170: the quote counts whole days, a started day as used, and rounds down', () => {
    const start = new Date('2026-12-01T00:00:00Z');
    const month = { startsAt: start, endsAt: new Date('2027-01-01T00:00:00Z') };
    // A month of 31 days, cancelled on day 29 (28 days and a bit used): 3 of 31 days back.
    expect(refundQuote(49000, month, new Date('2026-12-29T08:00:00Z'))).toEqual({ periodDays: 31, usedDays: 29, suggestedVnd: 3161 });
    expect(refundQuote(49000, month, new Date('2026-12-29T00:00:00Z'))).toEqual({ periodDays: 31, usedDays: 28, suggestedVnd: 4741 });
    // 12 months (365 days), cancelled after 3 months (90 days): 275 of 365 days back.
    const year = { startsAt: start, endsAt: new Date('2027-12-01T00:00:00Z') };
    expect(refundQuote(490000, year, new Date('2027-03-01T00:00:00Z'))).toEqual({ periodDays: 365, usedDays: 90, suggestedVnd: 369178 });
    // Bought ahead and not started: all of it; over: nothing.
    expect(refundQuote(490000, year, new Date('2026-11-20T00:00:00Z'))).toMatchObject({ usedDays: 0, suggestedVnd: 490000 });
    expect(refundQuote(490000, year, new Date('2028-01-01T00:00:00Z'))).toMatchObject({ usedDays: 365, suggestedVnd: 0 });
  });

  it('ch.170: by default the unused part goes back as a partial refund, and revenue counts only that', async () => {
    const { admin, db, id, vnpay } = await paidPayment();
    const after90 = new Date(NOW.getTime() + 90 * 86_400_000);
    const listed = (await admin.list({}, after90)).items[0];
    const quote = refundQuote(490000, db.subs[0] as never, after90);
    expect(listed.refundQuote).toEqual(quote);
    expect(quote.suggestedVnd).toBeLessThan(490000);
    const result = await admin.refund(ADMIN, id, 'customer asked', after90);
    expect(result).toMatchObject({ status: 'refunded', refundAmountVnd: quote.suggestedVnd, refundQuote: null });
    expect(vnpay.refund).toHaveBeenCalledWith(expect.objectContaining({ amountVnd: 490000, refundVnd: quote.suggestedVnd }), expect.any(String), after90);
    expect(db.subs[0].refundedAt).toEqual(after90);
    expect(db.audits.at(-1)).toMatchObject({
      eventType: 'admin.payment_refunded',
      metadata: expect.objectContaining({ refundVnd: quote.suggestedVnd, partial: true, usedDays: 90, periodDays: 365 }),
    });
    expect((await admin.revenue(1, after90)).refundedVnd).toBe(quote.suggestedVnd);
  });

  it('ch.170: the administrator may give another amount, from 1 dong up to what was paid', async () => {
    const { admin, db, id, vnpay } = await paidPayment();
    const later = new Date(NOW.getTime() + 30 * 86_400_000);
    for (const bad of [0, -5, 490001, 1.5]) {
      expect(await code(admin.refund(ADMIN, id, 'customer asked', later, bad))).toBe('refund_amount_invalid');
    }
    expect(db.payments[0]).toMatchObject({ status: 'paid' });
    expect(vnpay.refund).not.toHaveBeenCalled();
    expect((await admin.refund(ADMIN, id, 'goodwill', later, 490000)).refundAmountVnd).toBe(490000);
    expect(vnpay.refund).toHaveBeenCalledWith(expect.objectContaining({ refundVnd: 490000 }), expect.any(String), later);
  });

  it('ch.170: a period that is over has nothing unused, so an amount must be given', async () => {
    const { admin, db, id } = await paidPayment();
    const over = new Date(db.subs[0].endsAt.getTime() + 86_400_000);
    expect(await code(admin.refund(ADMIN, id, 'customer asked', over))).toBe('refund_amount_invalid');
    expect((await admin.refund(ADMIN, id, 'customer asked', over, 10000)).refundAmountVnd).toBe(10000);
  });

  it('ch.170: a refund VNPay refuses leaves no amount behind; one left "refunding" keeps it when settled', async () => {
    const refused = await paidPayment({ refund: () => new VnpayError('gateway', '95', 'refused') });
    await code(refused.admin.refund(ADMIN, refused.id, 'customer asked', NOW, 20000));
    expect(refused.db.payments[0]).toMatchObject({ status: 'paid', refundAmountVnd: null });
    const unknown = await paidPayment({ refund: () => new VnpayError('network', null, 'timeout') });
    await code(unknown.admin.refund(ADMIN, unknown.id, 'customer asked', NOW, 20000));
    expect(unknown.db.payments[0]).toMatchObject({ status: 'refunding', refundAmountVnd: 20000 });
    const settled = await unknown.admin.settleRefund(ADMIN, unknown.id, 'refunded', 'seen in the VNPay portal', undefined, NOW);
    expect(settled.refundAmountVnd).toBe(20000);
    expect(unknown.db.audits.at(-1)).toMatchObject({ metadata: expect.objectContaining({ refundVnd: 20000 }) });
  });

  it('ch.171: a refund gives the discount code back: one use less, and the person may use it again', async () => {
    const ctx = setup({ query: (txnRef) => paid(txnRef, 41650) });
    const row = addCode(ctx.db, { maxUses: 1 });
    const first = await ctx.service.create(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW);
    await ctx.service.confirmReturn(USER, signedReturn(first.txnRef, 41650), NOW);
    expect(row.usedCount).toBe(1);
    // The one use is taken, so the code is used up (for everyone).
    expect(await code(ctx.service.quote(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, NOW))).toBe('discount_code_invalid');
    await ctx.admin.refund(ADMIN, first.id, 'customer asked', NOW);
    expect(row.usedCount).toBe(0);
    expect(ctx.db.audits.at(-1)).toMatchObject({ metadata: expect.objectContaining({ codeGivenBack: true }) });
    expect(await ctx.service.quote(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, NOW)).toMatchObject({ discountPercent: 15 });
  });

  it('ch.171: a refund settled by hand gives the code back too; settled as not refunded it keeps it', async () => {
    const ctx = setup({ query: (txnRef) => paid(txnRef, 41650), refund: () => new VnpayError('network', null, 'timeout') });
    const row = addCode(ctx.db);
    const made = await ctx.service.create(USER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW);
    await ctx.service.confirmReturn(USER, signedReturn(made.txnRef, 41650), NOW);
    await code(ctx.admin.refund(ADMIN, made.id, 'customer asked', NOW));
    await ctx.admin.settleRefund(ADMIN, made.id, 'not_refunded', 'not in the portal', undefined, NOW);
    expect(row.usedCount).toBe(1);
    await code(ctx.admin.refund(ADMIN, made.id, 'customer asked', NOW));
    await ctx.admin.settleRefund(ADMIN, made.id, 'refunded', 'seen in the portal', undefined, NOW);
    expect(row.usedCount).toBe(0);
  });

  it('ch.171: at most 2 periods bought ahead; the next payment is refused before VNPay', async () => {
    const ctx = setup({ query: (txnRef) => paid(txnRef, 49000) });
    for (let i = 0; i < 3; i += 1) {
      const made = await ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
      await ctx.service.confirmReturn(USER, signedReturn(made.txnRef, 49000), NOW);
    }
    // The first starts now; the second and third are ahead.
    expect(ctx.db.subs.filter((s) => s.startsAt > NOW)).toHaveLength(2);
    expect(await code(ctx.service.quote(USER, { planCode: 'premium_month' }, NOW))).toBe('premium_too_far_ahead');
    expect(await code(ctx.service.create(USER, { planCode: 'premium_year' }, undefined, NOW))).toBe('premium_too_far_ahead');
    // Once the second has started, one more can be bought.
    const later = new Date(ctx.db.subs[1].startsAt.getTime() + 1000);
    expect((await ctx.service.quote(USER, { planCode: 'premium_month' }, later)).amountVnd).toBe(49000);
  });

  it('ch.172: payments still waiting count towards the 2 periods ahead', async () => {
    const ctx = setup({ query: (txnRef) => paid(txnRef, 49000) });
    // Premium now and one period ahead.
    for (let i = 0; i < 2; i += 1) {
      const made = await ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
      await ctx.service.confirmReturn(USER, signedReturn(made.txnRef, 49000), NOW);
    }
    // One more payment may wait (it would be the second ahead); a further one is refused before VNPay.
    await ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    expect(await code(ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW))).toBe('premium_too_far_ahead');
    expect(ctx.db.payments).toHaveLength(3);
  });

  it('ch.172: on Free the first waiting payment would start now, so three may wait at once', async () => {
    const ctx = setup({ query: (txnRef) => paid(txnRef, 49000) });
    for (let i = 0; i < 3; i += 1) await ctx.service.create(USER, { planCode: 'premium_month' }, undefined, NOW);
    expect(ctx.db.payments).toHaveLength(3);
    // Once all three are paid there is one period now and two ahead: none more.
    for (const p of [...ctx.db.payments]) await ctx.service.confirmReturn(USER, signedReturn(p.txnRef, 49000), NOW);
    expect(ctx.db.subs.filter((s) => s.startsAt > NOW)).toHaveLength(2);
    expect(await code(ctx.service.quote(USER, { planCode: 'premium_month' }, NOW))).toBe('premium_too_far_ahead');
  });

  it('adds up paid, refunded, net and discounts by day and plan', async () => {
    const { admin, service, db, id } = await paidPayment();
    addCode(db);
    const created = await service.create(OTHER, { planCode: 'premium_month', discountCode: 'SAVE15' }, undefined, NOW);
    await service.confirmReturn(OTHER, signedReturn(created.txnRef, 41650), NOW);
    await service.create(OTHER, { planCode: 'premium_month' }, undefined, NOW);
    await admin.refund(ADMIN, id, 'customer asked', NOW);
    const revenue = await admin.revenue(7, NOW);
    expect(revenue).toMatchObject({
      from: '2026-12-14', to: '2026-12-20', paidVnd: 531650, refundedVnd: 490000, netVnd: 41650, discountVnd: 7350,
      paidCount: 2, refundedCount: 1, failedCount: 0, pendingCount: 1, sandbox: true,
    });
    expect(revenue.days).toHaveLength(7);
    expect(revenue.days.at(-1)).toMatchObject({ day: '2026-12-20', paidVnd: 531650, refundedVnd: 490000, payments: 2 });
    expect(revenue.byPlan).toEqual([
      { planCode: 'premium_month', payments: 1, paidVnd: 41650 },
      { planCode: 'premium_year', payments: 1, paidVnd: 490000 },
    ]);
  });
});
