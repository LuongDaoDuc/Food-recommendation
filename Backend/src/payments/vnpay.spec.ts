import { createHmac } from 'node:crypto';
import {
  IPN_REPLIES, VnpayConfig, buildPayUrl, buildQueryBody, buildRefundBody, phpUrlEncode, signedQuery, verifyQueryReply,
  verifyRefundReply, verifyReturn, vnpayDate, vnpayIp,
} from './vnpay';
import { addMonths, discounted, orderInfo, shownStatus } from './payments';

const SECRET = 'TESTSECRETTESTSECRETTESTSECRET12';
const CONFIG: VnpayConfig = {
  tmnCode: 'TESTTMN1', hashSecret: SECRET, returnUrl: 'http://localhost:5173/account/payment-result',
  payUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html', apiUrl: 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
};
const hmac = (data: string) => createHmac('sha512', SECRET).update(data).digest('hex');

describe('chapter 137: VNPay signing (docs, API 2.1.0)', () => {
  it('encodes like PHP urlencode: space as +, everything but A-Z a-z 0-9 - _ . escaped', () => {
    expect(phpUrlEncode('Thanh toan don hang :5')).toBe('Thanh+toan+don+hang+%3A5');
    expect(phpUrlEncode('https://domainmerchant.vn/ReturnUrl')).toBe('https%3A%2F%2Fdomainmerchant.vn%2FReturnUrl');
    expect(phpUrlEncode("a!'()*~b-_.")).toBe('a%21%27%28%29%2A%7Eb-_.');
  });

  it('sorts by name and leaves out empty values', () => {
    expect(signedQuery({ vnp_b: '2', vnp_a: '1 1', vnp_c: '' })).toBe('vnp_a=1+1&vnp_b=2');
  });

  it('matches the encoding of the sample address in the docs', () => {
    const query = signedQuery({
      vnp_Amount: '1806000', vnp_Command: 'pay', vnp_CreateDate: '20210801153333', vnp_CurrCode: 'VND',
      vnp_IpAddr: '127.0.0.1', vnp_Locale: 'vn', vnp_OrderInfo: 'Thanh toan don hang :5', vnp_OrderType: 'other',
      vnp_ReturnUrl: 'https://domainmerchant.vn/ReturnUrl', vnp_TmnCode: 'DEMOV210', vnp_TxnRef: '5', vnp_Version: '2.1.0',
    });
    expect(query).toBe('vnp_Amount=1806000&vnp_Command=pay&vnp_CreateDate=20210801153333&vnp_CurrCode=VND&vnp_IpAddr=127.0.0.1'
      + '&vnp_Locale=vn&vnp_OrderInfo=Thanh+toan+don+hang+%3A5&vnp_OrderType=other'
      + '&vnp_ReturnUrl=https%3A%2F%2Fdomainmerchant.vn%2FReturnUrl&vnp_TmnCode=DEMOV210&vnp_TxnRef=5&vnp_Version=2.1.0');
  });

  it('writes dates as yyyyMMddHHmmss in GMT+7 and IPs of 7-45 characters', () => {
    expect(vnpayDate(new Date('2026-12-20T17:30:05Z'))).toBe('20261221003005');
    expect(vnpayIp('::1')).toBe('127.0.0.1');
    expect(vnpayIp('::ffff:10.0.0.7')).toBe('10.0.0.7');
    expect(vnpayIp(undefined)).toBe('127.0.0.1');
  });

  it('builds a signed payment address (amount x100) that verifyReturn accepts after a round trip', () => {
    const url = buildPayUrl(CONFIG, {
      txnRef: 'abc123def4567890', amountVnd: 49000, orderInfo: orderInfo({ months: 1, txnRef: 'abc123def4567890' }),
      ipAddr: '127.0.0.1', locale: 'en', createDate: '20261221003005', expireDate: '20261221004505',
    });
    const [base, query] = url.split('?');
    expect(base).toBe(CONFIG.payUrl);
    const signedPart = query.slice(0, query.indexOf('&vnp_SecureHash='));
    expect(query.slice(query.indexOf('&vnp_SecureHash=') + 16)).toBe(hmac(signedPart));
    const params = Object.fromEntries(new URLSearchParams(query));
    expect(params).toMatchObject({ vnp_Amount: '4900000', vnp_Command: 'pay', vnp_Version: '2.1.0', vnp_CurrCode: 'VND', vnp_Locale: 'en' });
    expect(verifyReturn(SECRET, params)).toBe(true);
    expect(verifyReturn(SECRET, { ...params, vnp_Amount: '100' })).toBe(false);
    expect(verifyReturn('another-secret', params)).toBe(false);
    expect(verifyReturn(SECRET, { ...params, vnp_SecureHash: 'zz' })).toBe(false);
    expect(verifyReturn(SECRET, { ...params, vnp_TxnRef: ['a', 'b'] as unknown as string })).toBe(false);
  });

  it('ignores vnp_SecureHashType and parameters that are not vnp_ when checking the return', () => {
    const params = { vnp_Amount: '4900000', vnp_ResponseCode: '00', vnp_TxnRef: 'x1' };
    const hash = hmac(signedQuery(params));
    expect(verifyReturn(SECRET, { ...params, vnp_SecureHash: hash, vnp_SecureHashType: 'HmacSHA512', other: 'x' })).toBe(true);
  });

  it('signs querydr and refund with the pipe-separated data of the docs', () => {
    const query = buildQueryBody(CONFIG, {
      requestId: 'r1', txnRef: 't1', orderInfo: 'o', transactionDate: '20261221003005', createDate: '20261221010000', ipAddr: '127.0.0.1',
    });
    expect(query.vnp_SecureHash).toBe(hmac('r1|2.1.0|querydr|TESTTMN1|t1|20261221003005|20261221010000|127.0.0.1|o'));
    const refund = buildRefundBody(CONFIG, {
      requestId: 'r2', txnRef: 't1', amountVnd: 49000, transactionNo: '14000001', transactionDate: '20261221003005',
      createBy: 'admin1', createDate: '20261221020000', ipAddr: '127.0.0.1', orderInfo: 'o',
    });
    expect(refund).toMatchObject({ vnp_TransactionType: '02', vnp_Amount: '4900000', vnp_Command: 'refund' });
    expect(refund.vnp_SecureHash).toBe(hmac('r2|2.1.0|refund|TESTTMN1|02|t1|4900000|14000001|20261221003005|admin1|20261221020000|127.0.0.1|o'));
  });

  it('ch.170: a partial refund is vnp_TransactionType 03, signed the same way', () => {
    const refund = buildRefundBody(CONFIG, {
      requestId: 'r3', txnRef: 't1', amountVnd: 4741, transactionNo: '14000001', transactionDate: '20261221003005',
      createBy: 'admin1', createDate: '20261221020000', ipAddr: '127.0.0.1', orderInfo: 'o', partial: true,
    });
    expect(refund).toMatchObject({ vnp_TransactionType: '03', vnp_Amount: '474100' });
    expect(refund.vnp_SecureHash).toBe(hmac('r3|2.1.0|refund|TESTTMN1|03|t1|474100|14000001|20261221003005|admin1|20261221020000|127.0.0.1|o'));
  });

  it('checks the checksum of querydr and refund replies', () => {
    const reply: Record<string, string> = {
      vnp_ResponseId: 'id', vnp_Command: 'querydr', vnp_ResponseCode: '00', vnp_Message: 'ok', vnp_TmnCode: 'TESTTMN1',
      vnp_TxnRef: 't1', vnp_Amount: '4900000', vnp_BankCode: 'NCB', vnp_PayDate: '20261221003100', vnp_TransactionNo: '1',
      vnp_TransactionType: '01', vnp_TransactionStatus: '00', vnp_OrderInfo: 'o', vnp_PromotionCode: '', vnp_PromotionAmount: '',
    };
    const data = 'id|querydr|00|ok|TESTTMN1|t1|4900000|NCB|20261221003100|1|01|00|o||';
    expect(verifyQueryReply(SECRET, { ...reply, vnp_SecureHash: hmac(data) })).toBe(true);
    expect(verifyQueryReply(SECRET, { ...reply, vnp_TransactionStatus: '02', vnp_SecureHash: hmac(data) })).toBe(false);
    const refundData = 'id|refund|00|ok|TESTTMN1|t1|4900000|NCB|20261221003100|1|02|05|o';
    const refund = { ...reply, vnp_Command: 'refund', vnp_TransactionType: '02', vnp_TransactionStatus: '05' };
    expect(verifyRefundReply(SECRET, { ...refund, vnp_SecureHash: hmac(refundData) })).toBe(true);
    expect(verifyRefundReply(SECRET, { ...refund, vnp_SecureHash: hmac(data) })).toBe(false);
  });

  it('answers the IPN with the codes of the docs', () => {
    expect(IPN_REPLIES.ok).toEqual({ RspCode: '00', Message: 'Confirm Success' });
    expect(IPN_REPLIES.invalidSignature.RspCode).toBe('97');
  });
});

describe('chapter 137: payment helpers', () => {
  it('adds calendar months, keeping the day within the month', () => {
    expect(addMonths(new Date('2027-01-31T10:00:00Z'), 1).toISOString()).toBe('2027-02-28T10:00:00.000Z');
    expect(addMonths(new Date('2028-01-31T10:00:00Z'), 1).toISOString()).toBe('2028-02-29T10:00:00.000Z');
    expect(addMonths(new Date('2026-12-20T05:00:00Z'), 12).toISOString()).toBe('2027-12-20T05:00:00.000Z');
  });

  it('rounds a discount to the dong and shows a late pending payment as expired', () => {
    expect(discounted(49000, 15)).toBe(41650);
    expect(discounted(490000, 33)).toBe(328300);
    const now = new Date('2026-12-20T10:00:00Z');
    expect(shownStatus({ status: 'pending', expiresAt: new Date('2026-12-20T09:59:59Z') }, now)).toBe('expired');
    expect(shownStatus({ status: 'pending', expiresAt: new Date('2026-12-20T10:10:00Z') }, now)).toBe('pending');
    expect(shownStatus({ status: 'paid', expiresAt: new Date('2026-12-20T09:00:00Z') }, now)).toBe('paid');
  });
});
