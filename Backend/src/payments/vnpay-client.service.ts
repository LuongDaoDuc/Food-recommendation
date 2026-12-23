import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  GatewayResult, VNPAY_SANDBOX_API_URL, VNPAY_SANDBOX_PAY_URL, VnpayConfig, buildQueryBody, buildRefundBody,
  verifyQueryReply, verifyRefundReply, vnpayDate,
} from './vnpay';

/** VNPay did not answer, answered with a bad checksum or an error code. */
export class VnpayError extends Error {
  constructor(readonly reason: 'network' | 'checksum' | 'gateway', readonly gatewayCode: string | null, message: string) {
    super(message);
  }
}

export interface RefundResult {
  responseCode: string;
  transactionNo: string | null;
  transactionStatus: string;
}

const TIMEOUT_MS = 15_000;
/** The IP VNPay sees for server calls; any valid address is accepted by the docs' samples. */
const SERVER_IP = '127.0.0.1';

/**
 * Chapter 137: calls to the VNPay merchant API (querydr, refund). Payments are open only when VNPAY_TMN_CODE,
 * VNPAY_HASH_SECRET and VNPAY_RETURN_URL are set (and PAYMENTS is not 0); VNPAY_PAY_URL / VNPAY_API_URL default to
 * the sandbox.
 */
@Injectable()
export class VnpayClient {
  private readonly logger = new Logger(VnpayClient.name);
  /** Replaced in tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  constructor(private readonly configService: ConfigService) {}

  config(): VnpayConfig | null {
    if (this.configService.get<string>('PAYMENTS') === '0') return null;
    const tmnCode = this.configService.get<string>('VNPAY_TMN_CODE')?.trim();
    const hashSecret = this.configService.get<string>('VNPAY_HASH_SECRET')?.trim();
    const returnUrl = this.configService.get<string>('VNPAY_RETURN_URL')?.trim();
    if (!tmnCode || !hashSecret || !returnUrl) return null;
    return {
      tmnCode, hashSecret, returnUrl,
      payUrl: this.configService.get<string>('VNPAY_PAY_URL')?.trim() || VNPAY_SANDBOX_PAY_URL,
      apiUrl: this.configService.get<string>('VNPAY_API_URL')?.trim() || VNPAY_SANDBOX_API_URL,
    };
  }

  get open(): boolean {
    return this.config() !== null;
  }

  /** querydr: where the payment stands at VNPay. */
  async query(payment: { txnRef: string; gatewayCreateDate: string; orderInfo: string }, now = new Date()): Promise<GatewayResult> {
    const config = this.require();
    const body = buildQueryBody(config, {
      requestId: randomUUID().replace(/-/g, ''), txnRef: payment.txnRef, orderInfo: payment.orderInfo,
      transactionDate: payment.gatewayCreateDate, createDate: vnpayDate(now), ipAddr: SERVER_IP,
    });
    const reply = await this.post(config, body);
    if (String(reply.vnp_ResponseCode ?? '') !== '00') this.note('querydr', reply);
    if (!verifyQueryReply(config.hashSecret, reply)) {
      throw new VnpayError('checksum', String(reply.vnp_ResponseCode ?? ''), 'querydr reply checksum is invalid');
    }
    const code = String(reply.vnp_ResponseCode ?? '');
    if (code !== '00') throw new VnpayError('gateway', code, `querydr answered ${code}`);
    const amount = Number(reply.vnp_Amount);
    return {
      txnRef: String(reply.vnp_TxnRef ?? ''),
      amountVnd: Number.isFinite(amount) ? amount / 100 : NaN,
      responseCode: code,
      transactionStatus: String(reply.vnp_TransactionStatus ?? ''),
      transactionNo: reply.vnp_TransactionNo ? String(reply.vnp_TransactionNo) : null,
      bankCode: reply.vnp_BankCode ? String(reply.vnp_BankCode) : null,
      payDate: reply.vnp_PayDate ? String(reply.vnp_PayDate) : null,
    };
  }

  /**
   * Refund of a paid payment: `refundVnd` (ch.170) is what goes back; less than `amountVnd` (what was paid) is sent as a
   * partial refund. Left out, the whole payment.
   */
  async refund(
    payment: {
      txnRef: string; amountVnd: number; refundVnd?: number; gatewayTxnNo: string; gatewayCreateDate: string; orderInfo: string;
    },
    createBy: string,
    now = new Date(),
  ): Promise<RefundResult> {
    const config = this.require();
    const refundVnd = payment.refundVnd ?? payment.amountVnd;
    const body = buildRefundBody(config, {
      requestId: randomUUID().replace(/-/g, ''), txnRef: payment.txnRef, amountVnd: refundVnd, partial: refundVnd < payment.amountVnd,
      transactionNo: payment.gatewayTxnNo, transactionDate: payment.gatewayCreateDate, createBy,
      createDate: vnpayDate(now), ipAddr: SERVER_IP, orderInfo: payment.orderInfo,
    });
    const reply = await this.post(config, body);
    if (String(reply.vnp_ResponseCode ?? '') !== '00') this.note('refund', reply);
    if (!verifyRefundReply(config.hashSecret, reply)) {
      throw new VnpayError('checksum', String(reply.vnp_ResponseCode ?? ''), 'refund reply checksum is invalid');
    }
    const code = String(reply.vnp_ResponseCode ?? '');
    if (code !== '00') throw new VnpayError('gateway', code, `refund answered ${code}`);
    return {
      responseCode: code,
      transactionNo: reply.vnp_TransactionNo ? String(reply.vnp_TransactionNo) : null,
      transactionStatus: String(reply.vnp_TransactionStatus ?? ''),
    };
  }

  private require(): VnpayConfig {
    const config = this.config();
    if (!config) throw new VnpayError('network', null, 'VNPay is not configured');
    return config;
  }

  /** The code and message of a reply VNPay refused or did not sign, for the log (no secret in either). */
  private note(command: string, reply: Record<string, unknown>) {
    this.logger.warn(`VNPay ${command}: code ${String(reply.vnp_ResponseCode ?? '')} "${String(reply.vnp_Message ?? '').slice(0, 200)}"`);
  }

  private async post(config: VnpayConfig, body: Record<string, string>): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(config.apiUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn(`VNPay ${body.vnp_Command} failed: ${(error as Error).message}`);
      throw new VnpayError('network', null, 'VNPay did not answer');
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      // Ch.159: the answer was cut off (for example by the timeout while it was read).
      this.logger.warn(`VNPay ${body.vnp_Command}: answer could not be read: ${(error as Error).message}`);
      throw new VnpayError('network', null, 'VNPay answer could not be read');
    }
    try {
      const json = JSON.parse(text) as unknown;
      if (json && typeof json === 'object' && !Array.isArray(json)) return json as Record<string, unknown>;
    } catch {
      // handled below
    }
    this.logger.warn(`VNPay ${body.vnp_Command}: HTTP ${response.status}, not JSON`);
    throw new VnpayError('network', null, `VNPay answered HTTP ${response.status}`);
  }
}
