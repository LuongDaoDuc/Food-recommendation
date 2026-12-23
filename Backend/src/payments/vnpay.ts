/**
 * Chapter 137: VNPay payment gateway, API version 2.1.0 (sandbox).
 * Source: VNPay sandbox docs, "Thanh toán PAY" (https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html) and
 * "Truy vấn và hoàn tiền" (https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr&refund.html), read
 * 2026-12-20. Only functions without side effects here; the HTTP calls are in VnpayClient.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const VNPAY_VERSION = '2.1.0';
export const VNPAY_SANDBOX_PAY_URL = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
export const VNPAY_SANDBOX_API_URL = 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction';

export interface VnpayConfig {
  tmnCode: string;
  hashSecret: string;
  returnUrl: string;
  payUrl: string;
  apiUrl: string;
}

/** HMAC-SHA512 in lower-case hex, as in the docs' samples. */
export function hmacSha512(secret: string, data: string): string {
  return createHmac('sha512', secret).update(data, 'utf8').digest('hex');
}

/**
 * PHP urlencode(), which the docs' PHP sample uses for the hash data: every byte except A-Z a-z 0-9 - _ . is
 * percent-encoded and a space becomes "+".
 */
export function phpUrlEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

/** Sorted by name, empty values left out, "name=value" joined with "&" (the hash data and the query string). */
export function signedQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== '')
    .sort()
    .map((key) => `${phpUrlEncode(key)}=${phpUrlEncode(params[key])}`)
    .join('&');
}

/** yyyyMMddHHmmss in GMT+7, the format of vnp_CreateDate, vnp_ExpireDate and vnp_PayDate. */
export function vnpayDate(at: Date): string {
  const t = new Date(at.getTime() + 7 * 3_600_000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}${two(t.getUTCMonth() + 1)}${two(t.getUTCDate())}${two(t.getUTCHours())}${two(t.getUTCMinutes())}${two(t.getUTCSeconds())}`;
}

/** vnp_IpAddr must be 7-45 characters: IPv4-mapped IPv6 is written as IPv4, the IPv6 loopback as 127.0.0.1. */
export function vnpayIp(ip: string | undefined): string {
  const plain = (ip ?? '').replace(/^::ffff:/, '');
  if (!plain || plain === '::1') return '127.0.0.1';
  return plain.length >= 7 && plain.length <= 45 ? plain : '127.0.0.1';
}

export interface PayRequest {
  txnRef: string;
  amountVnd: number;
  orderInfo: string;
  ipAddr: string;
  locale: 'vn' | 'en';
  createDate: string;
  expireDate: string;
}

/** The address the customer is sent to (vnp_Command=pay). vnp_Amount is the amount in dong times 100. */
export function buildPayUrl(config: VnpayConfig, request: PayRequest): string {
  const params: Record<string, string> = {
    vnp_Version: VNPAY_VERSION,
    vnp_Command: 'pay',
    vnp_TmnCode: config.tmnCode,
    vnp_Amount: String(request.amountVnd * 100),
    vnp_CurrCode: 'VND',
    vnp_TxnRef: request.txnRef,
    vnp_OrderInfo: request.orderInfo,
    vnp_OrderType: 'other',
    vnp_Locale: request.locale,
    vnp_ReturnUrl: config.returnUrl,
    vnp_IpAddr: request.ipAddr,
    vnp_CreateDate: request.createDate,
    vnp_ExpireDate: request.expireDate,
  };
  const query = signedQuery(params);
  return `${config.payUrl}?${query}&vnp_SecureHash=${hmacSha512(config.hashSecret, query)}`;
}

function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), 'utf8');
  const right = Buffer.from(b.toLowerCase(), 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Checks the parameters VNPay sends to the return URL and the IPN: every vnp_ parameter except vnp_SecureHash and
 * vnp_SecureHashType, sorted and encoded as when paying, signed with the secret.
 */
export function verifyReturn(hashSecret: string, query: Record<string, unknown>): boolean {
  const given = query.vnp_SecureHash;
  if (typeof given !== 'string' || !/^[0-9a-fA-F]{128}$/.test(given)) return false;
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (!key.startsWith('vnp_') || key === 'vnp_SecureHash' || key === 'vnp_SecureHashType') continue;
    if (typeof value !== 'string') return false;
    params[key] = value;
  }
  return sameHex(hmacSha512(hashSecret, signedQuery(params)), given);
}

/** The result of a payment, from the return URL, the IPN or querydr. */
export interface GatewayResult {
  txnRef: string;
  /** In dong (vnp_Amount / 100). */
  amountVnd: number;
  responseCode: string;
  transactionStatus: string;
  transactionNo: string | null;
  bankCode: string | null;
  payDate: string | null;
}

export function resultFromReturn(query: Record<string, string>): GatewayResult {
  const amount = Number(query.vnp_Amount);
  return {
    txnRef: query.vnp_TxnRef ?? '',
    amountVnd: Number.isFinite(amount) ? amount / 100 : NaN,
    responseCode: query.vnp_ResponseCode ?? '',
    transactionStatus: query.vnp_TransactionStatus ?? '',
    transactionNo: query.vnp_TransactionNo || null,
    bankCode: query.vnp_BankCode || null,
    payDate: query.vnp_PayDate || null,
  };
}

/** Paid only when both codes are "00" (success) per the docs. */
export const isPaid = (result: GatewayResult) => result.responseCode === '00' && result.transactionStatus === '00';
/** vnp_TransactionStatus "01": not finished yet (the customer may still pay). */
export const isUnfinished = (result: GatewayResult) => result.transactionStatus === '01';

export interface QueryRequest {
  requestId: string;
  txnRef: string;
  orderInfo: string;
  transactionDate: string;
  createDate: string;
  ipAddr: string;
}

/** Body of vnp_Command=querydr with its checksum (pipe-separated data in the order of the docs). */
export function buildQueryBody(config: VnpayConfig, request: QueryRequest): Record<string, string> {
  const body: Record<string, string> = {
    vnp_RequestId: request.requestId,
    vnp_Version: VNPAY_VERSION,
    vnp_Command: 'querydr',
    vnp_TmnCode: config.tmnCode,
    vnp_TxnRef: request.txnRef,
    vnp_OrderInfo: request.orderInfo,
    vnp_TransactionDate: request.transactionDate,
    vnp_CreateDate: request.createDate,
    vnp_IpAddr: request.ipAddr,
  };
  const data = [body.vnp_RequestId, body.vnp_Version, body.vnp_Command, body.vnp_TmnCode, body.vnp_TxnRef,
    body.vnp_TransactionDate, body.vnp_CreateDate, body.vnp_IpAddr, body.vnp_OrderInfo].join('|');
  return { ...body, vnp_SecureHash: hmacSha512(config.hashSecret, data) };
}

const field = (reply: Record<string, unknown>, key: string) => (reply[key] === undefined || reply[key] === null ? '' : String(reply[key]));

/** Checks the checksum of a querydr reply. */
export function verifyQueryReply(hashSecret: string, reply: Record<string, unknown>): boolean {
  const data = ['vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message', 'vnp_TmnCode', 'vnp_TxnRef',
    'vnp_Amount', 'vnp_BankCode', 'vnp_PayDate', 'vnp_TransactionNo', 'vnp_TransactionType', 'vnp_TransactionStatus',
    'vnp_OrderInfo', 'vnp_PromotionCode', 'vnp_PromotionAmount'].map((key) => field(reply, key)).join('|');
  const given = field(reply, 'vnp_SecureHash');
  return /^[0-9a-fA-F]{128}$/.test(given) && sameHex(hmacSha512(hashSecret, data), given);
}

export interface RefundRequest {
  requestId: string;
  txnRef: string;
  amountVnd: number;
  transactionNo: string;
  transactionDate: string;
  createBy: string;
  createDate: string;
  ipAddr: string;
  orderInfo: string;
}

/**
 * Body of vnp_Command=refund: vnp_TransactionType "02" refunds the whole payment, "03" a part of it (ch.170: when the
 * amount is less than what was paid).
 */
export function buildRefundBody(config: VnpayConfig, request: RefundRequest & { partial?: boolean }): Record<string, string> {
  const body: Record<string, string> = {
    vnp_RequestId: request.requestId,
    vnp_Version: VNPAY_VERSION,
    vnp_Command: 'refund',
    vnp_TmnCode: config.tmnCode,
    vnp_TransactionType: request.partial ? '03' : '02',
    vnp_TxnRef: request.txnRef,
    vnp_Amount: String(request.amountVnd * 100),
    vnp_OrderInfo: request.orderInfo,
    vnp_TransactionNo: request.transactionNo,
    vnp_TransactionDate: request.transactionDate,
    vnp_CreateBy: request.createBy,
    vnp_CreateDate: request.createDate,
    vnp_IpAddr: request.ipAddr,
  };
  const data = [body.vnp_RequestId, body.vnp_Version, body.vnp_Command, body.vnp_TmnCode, body.vnp_TransactionType,
    body.vnp_TxnRef, body.vnp_Amount, body.vnp_TransactionNo, body.vnp_TransactionDate, body.vnp_CreateBy,
    body.vnp_CreateDate, body.vnp_IpAddr, body.vnp_OrderInfo].join('|');
  return { ...body, vnp_SecureHash: hmacSha512(config.hashSecret, data) };
}

/** Checks the checksum of a refund reply. */
export function verifyRefundReply(hashSecret: string, reply: Record<string, unknown>): boolean {
  const data = ['vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message', 'vnp_TmnCode', 'vnp_TxnRef',
    'vnp_Amount', 'vnp_BankCode', 'vnp_PayDate', 'vnp_TransactionNo', 'vnp_TransactionType', 'vnp_TransactionStatus',
    'vnp_OrderInfo'].map((key) => field(reply, key)).join('|');
  const given = field(reply, 'vnp_SecureHash');
  return /^[0-9a-fA-F]{128}$/.test(given) && sameHex(hmacSha512(hashSecret, data), given);
}

/** IPN replies of the docs (PHP sample). VNPay stops calling after 00 or 02. */
export const IPN_REPLIES = {
  ok: { RspCode: '00', Message: 'Confirm Success' },
  notFound: { RspCode: '01', Message: 'Order not found' },
  alreadyConfirmed: { RspCode: '02', Message: 'Order already confirmed' },
  invalidAmount: { RspCode: '04', Message: 'invalid amount' },
  invalidSignature: { RspCode: '97', Message: 'Invalid signature' },
  unknown: { RspCode: '99', Message: 'Unknow error' },
} as const;
export type IpnReply = (typeof IPN_REPLIES)[keyof typeof IPN_REPLIES];
