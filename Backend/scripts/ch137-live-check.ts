/**
 * Live check of chapter 137 (paying for Premium through the VNPay SANDBOX, refunds, revenue) against a SCRATCH
 * PostgreSQL database, through a freshly built Backend that loads the VNPay sandbox settings from Backend/.env itself
 * (this script never reads .env). The VNPay payment page is filled in a headless browser (Playwright from Frontend)
 * with the VNPay sandbox test card; the browser stops at the return URL (the web client is not running) and the
 * parameters are handed to POST /payments/vnpay/return exactly as the web client does.
 *
 *   DATABASE_URL=... SMOKE_BASE_URL=http://127.0.0.1:3137/api/v1 OUTPUT_NAME=ch137_live_check.json \
 *     npx ts-node --transpile-only scripts/ch137-live-check.ts
 *
 * MODE=explore only prints the text and fields of each VNPay page (no file is written).
 * OUTPUT_NAME is required and an existing file is never overwritten. Every account of this run (demo.user.*,
 * demo.admin.*) is deleted at the end; payments stay without an account (as after an account deletion).
 * Sandbox card (VNPay sandbox, public test data): NCB 9704198526191432198, NGUYEN VAN A, 07/15, OTP 123456.
 */
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { chromium } = require(join(__dirname, '..', '..', 'Frontend', 'node_modules', 'playwright')) as { chromium: any };
/** Playwright is installed in Frontend only; its types are not available here. */
type Page = any;

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3137/api/v1';
const MODE = process.env.MODE ?? 'check';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!process.env.DATABASE_URL || !new URL(process.env.DATABASE_URL).pathname.includes('scratch')) {
  throw new Error('Set DATABASE_URL to a scratch database.');
}
if (MODE !== 'explore' && (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME)) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME ?? 'none');
if (MODE !== 'explore' && existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const RUN = Date.now().toString(36);
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const CARD = { bank: 'NCB', number: '9704198526191432198', name: 'NGUYEN VAN A', date: '07/15', otp: '123456' };

type Who = { bearer?: string };
async function call(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (who.bearer) headers.Authorization = `Bearer ${who.bearer}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json: any = text ? JSON.parse(text) : null;
  return { status: res.status, code: json?.error?.code ?? json?.code ?? null, json, text };
}
async function must(status: number, method: string, path: string, who: Who, body?: unknown) {
  const reply = await call(method, path, who, body);
  if (reply.status !== status) throw new Error(`${method} ${path}: ${reply.status} ${reply.code ?? ''} ${reply.text.slice(0, 300)}`);
  return reply;
}
const checks: Array<{ name: string; ok: boolean; seen?: unknown }> = [];
const check = (name: string, ok: boolean, seen?: unknown) => {
  checks.push({ name, ok, ...(seen === undefined ? {} : { seen }) });
  console.log(ok ? 'ok  ' : 'FAIL', name, seen === undefined ? '' : JSON.stringify(seen));
};

/** Text and fields of the page, for MODE=explore and for failure notes. */
async function describe(page: Page) {
  const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 1500);
  const fields = await page.$$eval('input, select, button, a', (els: Element[]) => els
    .filter((el: Element) => (el as HTMLElement).offsetParent !== null)
    .map((el: Element) => `${el.tagName.toLowerCase()}#${el.id}.${(el as HTMLElement).className}[name=${el.getAttribute('name')}] "${(el as HTMLElement).innerText?.trim().slice(0, 40) ?? ''}" ${el.getAttribute('data-bank') ?? ''}`)
    .slice(0, 60));
  return { url: page.url().slice(0, 120), text, fields };
}

/** Pays on the VNPay sandbox page with the test card; resolves with the return URL VNPay sends the browser to. */
async function payOnVnpay(paymentUrl: string, returnPrefix: string): Promise<{ returnUrl: string | null; steps: string[] }> {
  const browser = await chromium.launch();
  const steps: string[] = [];
  try {
    const page = await browser.newPage({ locale: 'vi-VN' });
    let returnUrl: string | null = null;
    // The web client is not running: stop at the return URL and keep it.
    page.on('request', (request: { url(): string }) => {
      if (request.url().startsWith(returnPrefix)) returnUrl = request.url();
    });
    await page.route((url: URL) => url.href.startsWith(returnPrefix), async (route: any) => {
      returnUrl = route.request().url();
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<p>return reached</p>' });
    });
    await page.goto(paymentUrl, { waitUntil: 'networkidle', timeout: 60_000 });
    if (MODE === 'explore') { console.log('PAGE 1', JSON.stringify(await describe(page), null, 1)); }
    steps.push('payment page opened');
    // 1. Domestic card and bank account.
    await page.getByText(/Thẻ nội địa và tài khoản ngân hàng|Domestic card/i).first().click();
    steps.push('domestic card chosen');
    await page.waitForTimeout(1500);
    if (MODE === 'explore') { console.log('PAGE 2', JSON.stringify(await describe(page), null, 1)); }
    // 2. NCB.
    await page.locator('#search').fill('NCB').catch(() => undefined);
    await page.locator('[id="NCB"], img[alt*="NCB" i], div[data-bank="NCB"], span:text-is("NCB")').first().click({ timeout: 15_000 })
      .catch(async () => page.getByText('NCB', { exact: false }).first().click());
    steps.push('NCB chosen');
    await page.waitForLoadState('networkidle');
    if (MODE === 'explore') { console.log('PAGE 3', JSON.stringify(await describe(page), null, 1)); }
    // 3. Card details.
    await page.locator('#card_number_mask, input[name="card_number"], #cardNumber').first().fill(CARD.number);
    await page.locator('#cardHolder, input[name="card_holder"], #card_holder').first().fill(CARD.name);
    await page.locator('#cardDate, input[name="card_date"], #card_date').first().fill(CARD.date);
    steps.push('card filled');
    await page.locator('#btnContinue, button:has-text("Tiếp tục"), button:has-text("Continue")').first().click();
    await page.waitForTimeout(1500);
    if (MODE === 'explore') { console.log('PAGE 4', JSON.stringify(await describe(page), null, 1)); }
    // 4. Terms, then OTP.
    await page.locator('#btnAgree, button:has-text("Đồng ý"), button:has-text("Agree")').first().click({ timeout: 15_000 });
    await page.waitForLoadState('networkidle');
    if (MODE === 'explore') { console.log('PAGE 5', JSON.stringify(await describe(page), null, 1)); }
    await page.locator('#otpvalue, input[name="otp"], input[name="otpvalue"]').first().waitFor({ state: 'visible', timeout: 30_000 });
    if (MODE === 'explore') { console.log('PAGE 5b', JSON.stringify(await describe(page), null, 1)); }
    await page.locator('#otpvalue, input[name="otp"], input[name="otpvalue"]').first().fill(CARD.otp);
    steps.push('OTP filled');
    await page.locator('#btnConfirm, button:has-text("Thanh toán"), button:has-text("Confirm")').first().click();
    for (let i = 0; i < 60 && !returnUrl; i += 1) await page.waitForTimeout(500);
    if (!returnUrl && MODE === 'explore') console.log('PAGE 6', JSON.stringify(await describe(page), null, 1));
    steps.push(returnUrl ? 'return URL reached' : 'return URL NOT reached');
    return { returnUrl, steps };
  } catch (error) {
    steps.push(`stopped: ${(error as Error).message.split('\n')[0]}`);
    return { returnUrl: null, steps };
  } finally {
    await browser.close();
  }
}

async function main() {
  const prisma = createPrismaClient();
  const emails: string[] = [];
  const provision = async (kind: 'user' | 'admin', n: number) => {
    const email = `demo.${kind}.${RUN}${n}@example.com`;
    emails.push(email);
    await provisionAccount(prisma, (p) => argon2.hash(p), { email, password: PASSWORD, role: kind } as Parameters<typeof provisionAccount>[2]);
    return { id: (await prisma.user.findUniqueOrThrow({ where: { emailNormalized: email }, select: { id: true } })).id, email };
  };
  const signIn = async (email: string) =>
    (await must(200, 'POST', '/auth/login', {}, { email, password: PASSWORD })).json.accessToken as string;
  const started = new Date();
  try {
    const owner = await provision('user', 1);
    const admin = await provision('admin', 2);
    const U = { bearer: await signIn(owner.email) };
    const A = { bearer: await signIn(admin.email) };
    const overview = (await must(200, 'GET', '/service-plans', {})).json;
    check('payments are open: the VNPay sandbox settings are present', overview.paymentsOpen === true);

    if (MODE === 'explore') {
      const created = (await must(201, 'POST', '/payments/vnpay', U, { planCode: 'premium_month', language: 'vi' })).json;
      const returnPrefix = new URL(new URL(created.paymentUrl).searchParams.get('vnp_ReturnUrl')!).origin;
      console.log(await payOnVnpay(created.paymentUrl, returnPrefix));
      return;
    }

    // --- A payment that is started and never paid: the signature is accepted by VNPay, querydr answers.
    const waiting = (await must(201, 'POST', '/payments/vnpay', U, { planCode: 'premium_year', language: 'en' })).json;
    const waitingUrl = new URL(waiting.paymentUrl);
    check('the payment address goes to the VNPay sandbox with amount x100 and version 2.1.0',
      waitingUrl.host === 'sandbox.vnpayment.vn' && waitingUrl.searchParams.get('vnp_Amount') === '49000000'
      && waitingUrl.searchParams.get('vnp_Version') === '2.1.0',
      { host: waitingUrl.host, amount: waitingUrl.searchParams.get('vnp_Amount') });
    // The VNPay sandbox answers querydr with 99 "Unexpected error" and no checksum for every request (seen 2026-12-20,
    // also with a wrong checksum and a wrong terminal code; other projects report the same). The Backend then keeps
    // the payment waiting (check) or uses the signed return parameters (return).
    const checked = await call('POST', `/payments/${waiting.id}/check`, U);
    check('check of a payment not paid yet: the payment stays waiting whatever VNPay answers',
      (checked.status === 200 && checked.json.status === 'pending') || (checked.status === 502 && checked.code === 'payment_gateway_unavailable'),
      { status: checked.status, code: checked.code });
    const stillWaiting = await prisma.payment.findUniqueOrThrow({ where: { id: waiting.id } });
    check('nothing was recorded for the waiting payment', stillWaiting.status === 'pending' && stillWaiting.subscriptionId === null);

    // --- Too low after a discount (5,000 dong minimum) and a 15 % code.
    await prisma.discountCode.create({ data: { id: crypto.randomUUID(), code: `LIVE${RUN.toUpperCase()}`.slice(0, 32), percent: 15, maxUses: 5, createdBy: admin.id } });
    await prisma.discountCode.create({ data: { id: crypto.randomUUID(), code: `BIG${RUN.toUpperCase()}`.slice(0, 32), percent: 90, createdBy: admin.id } });
    const low = await call('POST', '/payments/quote', U, { planCode: 'premium_month', discountCode: `BIG${RUN.toUpperCase()}` });
    check('a price under 5,000 dong after a code is refused before VNPay', low.status === 400 && low.code === 'payment_amount_too_low', low.json?.error?.details);

    // --- The real sandbox payment with the test card.
    const created = (await must(201, 'POST', '/payments/vnpay', U, {
      planCode: 'premium_month', discountCode: `live${RUN}`.slice(0, 32), language: 'vi',
    })).json;
    check('a 15 % code: 49,000 -> 41,650 dong', created.amountVnd === 41650 && created.discountPercent === 15, { amount: created.amountVnd });
    const returnPrefix = new URL(new URL(created.paymentUrl).searchParams.get('vnp_ReturnUrl')!).origin;
    const paid = await payOnVnpay(created.paymentUrl, returnPrefix);
    check('the sandbox page was paid with the test card and sent the browser to the return URL', paid.returnUrl !== null, paid.steps);
    if (paid.returnUrl) {
      const params = Object.fromEntries(new URL(paid.returnUrl).searchParams);
      check('VNPay answered success on the return URL', params.vnp_ResponseCode === '00' && params.vnp_TransactionStatus === '00',
        { responseCode: params.vnp_ResponseCode, transactionStatus: params.vnp_TransactionStatus, bank: params.vnp_BankCode });
      const forged = await call('POST', '/payments/vnpay/return', U, { params: { ...params, vnp_Amount: '100' } });
      check('a changed return is refused (signature)', forged.status === 400 && forged.code === 'payment_signature_invalid');
      const confirmed = (await must(200, 'POST', '/payments/vnpay/return', U, { params })).json;
      check('the return is confirmed and paid: Premium for one month', confirmed.status === 'paid' && confirmed.premiumUntil !== null,
        { status: confirmed.status, premiumUntil: confirmed.premiumUntil });
      const audit = await prisma.auditEvent.findFirst({ where: { eventType: 'payment.paid', targetUserId: owner.id }, orderBy: { occurredAt: 'desc' } });
      // querydr when the sandbox answers it, else the signed return (see above).
      check('settled once, by querydr or the signed return; recorded in the audit', ['querydr', 'return'].includes((audit?.metadata as any)?.settledBy),
        (audit?.metadata as any)?.settledBy);
      const again = (await must(200, 'POST', '/payments/vnpay/return', U, { params })).json;
      const periods = await prisma.subscription.count({ where: { userId: owner.id } });
      check('the same return a second time changes nothing (one Premium period)', again.status === 'paid' && periods === 1, { periods });
      const mine = (await must(200, 'GET', '/subscription', U)).json;
      check('the account is Premium, with no monthly limit', mine.tier === 'premium' && mine.remaining === null);
      const code = await prisma.discountCode.findUnique({ where: { code: `LIVE${RUN.toUpperCase()}`.slice(0, 32) } });
      check('the discount code counts one use', code?.usedCount === 1, code?.usedCount);
      const reuse = await call('POST', '/payments/quote', U, { planCode: 'premium_month', discountCode: `LIVE${RUN.toUpperCase()}` });
      check('the same account cannot use the code again', reuse.code === 'discount_code_already_used', reuse.code);
      const ipnReplay = await call('GET', `/payments/vnpay/ipn?${new URL(paid.returnUrl).searchParams.toString()}`, {});
      check('the IPN with the same signed parameters answers 02 (already confirmed)', ipnReplay.json?.RspCode === '02', ipnReplay.json);
      const ipnForged = await call('GET', `/payments/vnpay/ipn?${new URLSearchParams({ ...params, vnp_Amount: '1' }).toString()}`, {});
      check('a changed IPN answers 97', ipnForged.json?.RspCode === '97', ipnForged.json);

      // Revenue before the refund.
      const before = (await must(200, 'GET', '/admin/revenue?days=7', A)).json;
      check('revenue counts the payment and the discount', before.paidVnd >= 41650 && before.discountVnd >= 7350 && before.sandbox === true,
        { paidVnd: before.paidVnd, discountVnd: before.discountVnd, pendingCount: before.pendingCount });
      const list = (await must(200, 'GET', '/admin/payments?status=paid', A)).json;
      const row = list.items.find((p: any) => p.id === created.id);
      check('the administrator sees the payment with the VNPay transaction number', !!row?.gatewayTxnNo && row.email === owner.email, row?.gatewayTxnNo);

      // Refund through the VNPay sandbox (step-up).
      const stepped = (await must(200, 'POST', '/auth/step-up', A, { currentPassword: PASSWORD })).json.accessToken as string;
      const S = { bearer: stepped };
      const noReason = await call('POST', `/admin/payments/${created.id}/refund`, S, { reason: '' });
      check('a refund needs a reason', noReason.status === 400);
      const refund = await call('POST', `/admin/payments/${created.id}/refund`, S, { reason: 'live check refund' });
      check('VNPay sandbox answered the refund', refund.status === 200 || refund.code === 'payment_refund_failed',
        { status: refund.status, code: refund.code, gatewayCode: refund.json?.error?.details?.gatewayCode, payment: refund.json?.status });
      if (refund.status === 200) {
        const after = (await must(200, 'GET', '/subscription', U)).json;
        check('after the refund the account is Free again', refund.json.status === 'refunded' && after.tier === 'free');
        const twice = await call('POST', `/admin/payments/${created.id}/refund`, S, { reason: 'live check refund' });
        check('a second refund is refused', twice.code === 'payment_not_refundable');
        const revenue = (await must(200, 'GET', '/admin/revenue?days=7', A)).json;
        check('revenue shows the refund and the net', revenue.refundedVnd >= 41650 && revenue.netVnd === revenue.paidVnd - revenue.refundedVnd,
          { paidVnd: revenue.paidVnd, refundedVnd: revenue.refundedVnd, netVnd: revenue.netVnd });
      } else {
        const stored = await prisma.payment.findUniqueOrThrow({ where: { id: created.id } });
        check('a refused refund leaves the payment paid', stored.status === 'paid', stored.status);
      }
    }
    const exported = (await must(200, 'GET', '/me/data-export', U)).json;
    check('the data download lists the payments', Array.isArray(exported.payments) && exported.payments.length >= 2, exported.payments?.length);
  } finally {
    const users = await prisma.user.findMany({ where: { emailNormalized: { in: emails } }, select: { id: true } });
    for (const user of users) {
      await prisma.emailVerificationToken.deleteMany({ where: { userId: user.id } });
      await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
      await prisma.emailOutbox.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
    const left = await prisma.user.count({ where: { emailNormalized: { in: emails } } });
    const orphan = await prisma.payment.count({ where: { userId: null, createdAt: { gte: started } } });
    if (MODE !== 'explore') {
      check('accounts of this run deleted; their payments stay without an account', left === 0 && orphan >= 2, { left, orphan });
      const passed = checks.filter((c) => c.ok).length;
      writeFileSync(FILE, JSON.stringify({
        chapter: 137, run: RUN, startedAt: started.toISOString(), base: BASE, gateway: 'VNPay sandbox',
        passed, total: checks.length, checks,
        limits: [
          'Sandbox only: no real money; the test card is public VNPay sandbox data.',
          'The IPN cannot reach localhost; it was called directly with the signed return parameters.',
          'The VNPay sandbox answered querydr (and possibly refund) with 99 "Unexpected error" without a checksum for every request on 2026-12-20; payments were then confirmed from the signed return.',
        ],
      }, null, 2));
      console.log(`${passed}/${checks.length} -> ${OUTPUT_NAME}`);
    }
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
