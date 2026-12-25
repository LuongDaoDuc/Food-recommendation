import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sub = vi.hoisted(() => ({ mine: vi.fn(), cancel: vi.fn(), plans: vi.fn() }));
const admin = vi.hoisted(() => ({
  servicePlans: vi.fn(), discountCodes: vi.fn(), updateServicePlan: vi.fn(), payments: vi.fn(), revenue: vi.fn(), refundPayment: vi.fn(), settleRefund: vi.fn(),
}));
const pay = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn(), create: vi.fn(), confirmReturn: vi.fn(), check: vi.fn() }));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return {
    ...real, subscriptionApi: { ...real.subscriptionApi, ...sub }, adminApi: { ...real.adminApi, ...admin },
    paymentApi: { ...real.paymentApi, ...pay },
  };
});

import type { MySubscription, Payment } from './api/endpoints';
import { PaymentResultPage } from './pages/PaymentResult';
import { ERROR_TEXT, errorText } from './errors';
import { ApiError } from './api/client';
import { setLang } from './i18n';
import { AdminPlansPage } from './pages/AdminPlans';
import { PLAN_NAME, PlanAllowance, premiumEndsSoon, ServicePlanCard } from './premium';

afterEach(() => { cleanup(); vi.clearAllMocks(); act(() => setLang('en')); });

const PRICES = [{ code: 'premium_month' as const, months: 1, priceVnd: 49000 }, { code: 'premium_year' as const, months: 12, priceVnd: 490000 }];
const free = (used: number): MySubscription => ({
  freeMonthlyPlans: 8, freeMaxPlanDays: 7, premiumMaxPlanDays: 14, yearMaxPlanDays: 28, maxPlanDays: 7, freePlansAvoided: 2, premiumPlansAvoided: 5, plans: PRICES, paymentsOpen: false, tier: 'free', current: null,
  usedThisMonth: used, remaining: Math.max(0, 8 - used), resetsOn: '2027-01-01', history: [],
});
const PERIOD = {
  id: 's1', planCode: 'premium_year' as const, priceVnd: 490000, startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2027-12-01T00:00:00.000Z', cancelledAt: null, refundedAt: null,
};
const premium: MySubscription = { ...free(12), tier: 'premium', maxPlanDays: 28, remaining: null, current: PERIOD, history: [PERIOD] };

function renderWith(node: React.ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>{node}</MemoryRouter></QueryClientProvider>);
}
const PAYMENT: Payment = {
  id: 'p1', planCode: 'premium_month', months: 1, listPriceVnd: 49000, discountPercent: 0, amountVnd: 49000, status: 'pending',
  txnRef: 'abcdef0123456789', bankCode: null, createdAt: '2026-12-20T08:00:00.000Z', expiresAt: '2026-12-20T08:15:00.000Z',
  paidAt: null, refundedAt: null, premiumUntil: null, refundAmountVnd: null,
};

describe('chapter 136: plans left this month (U11)', () => {
  it('says how many plans were made, and when more can be made once all 8 are used', () => {
    renderWith(<PlanAllowance data={free(3)} />);
    expect(screen.getByText('3 of 8 meal plans made this month.')).toBeTruthy();
    cleanup();
    renderWith(<PlanAllowance data={free(8)} />);
    expect(screen.getByText(/8 of 8 meal plans made this month\. You can make more from 1 Jan 2027\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See Premium' }).getAttribute('href')).toBe('/pricing');
    cleanup();
    renderWith(<PlanAllowance data={premium} />);
    // Ch.145: the variety perk is said where the plan is made, with the number from the API.
    expect(document.querySelector('[data-plan-allowance="premium"]')!.textContent)
      .toBe('Premium: no monthly limit on meal plans. New plans avoid the dishes of your 5 latest plans.');
  });

  it('ch.144: warns from 2 plans left, with a link to the prices; 3 left stays quiet', () => {
    renderWith(<PlanAllowance data={free(5)} />);
    expect(document.querySelector('[data-plan-allowance="free"]')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'See Premium' })).toBeNull();
    cleanup();
    renderWith(<PlanAllowance data={free(6)} />);
    expect(screen.getByText(/6 of 8 meal plans made this month\. 2 plans left until 1 Jan 2027\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See Premium' }).getAttribute('href')).toBe('/pricing');
    cleanup();
    renderWith(<PlanAllowance data={free(7)} />);
    expect(screen.getByText(/1 plan left until 1 Jan 2027\./)).toBeTruthy();
    cleanup();
    act(() => setLang('vi'));
    renderWith(<PlanAllowance data={free(7)} />);
    expect(document.querySelector('[data-plan-allowance="few"]')?.textContent).not.toMatch(/plan left|See Premium/);
  });

  it('ch.144: the limit error gives the number and the date from the Backend, not a number of the web', () => {
    const error = new ApiError(403, 'plan_limit_reached', 'x', { limit: 5, resetsOn: '2027-01-01' });
    expect(errorText(error)).toBe('Free accounts can make 5 meal plans a month. You can make more from 1 Jan 2027; swapping a dish still works. Premium has no monthly limit.');
    expect(errorText(new ApiError(403, 'plan_limit_reached', 'x'))).not.toMatch(/\d/);
  });

  it('ch.144: Premium "ends soon" within 7 days of the end only', () => {
    const now = new Date('2026-12-20T08:00:00.000Z');
    expect(premiumEndsSoon('2026-12-27T08:00:00.000Z', now)).toBe(true);
    expect(premiumEndsSoon('2026-12-27T08:00:01.000Z', now)).toBe(false);
    expect(premiumEndsSoon('2026-12-20T07:00:00.000Z', now)).toBe(false);
    expect(premiumEndsSoon(null, now)).toBe(false);
  });

  it('the account card shows Free with prices when payment is not set up, in Vietnamese too', async () => {
    sub.mine.mockResolvedValue(free(5));
    pay.mine.mockResolvedValue({ items: [] });
    act(() => setLang('vi'));
    renderWith(<ServicePlanCard />);
    expect(await screen.findByText(/Tháng này đã lập 5\/8 thực đơn/)).toBeTruthy();
    expect(screen.getByText('Máy chủ này chưa bán Premium: chưa cấu hình thanh toán.')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Giá Premium' }).textContent).toContain('490.000 đ');
    expect(screen.queryByRole('button', { name: 'Thanh toán qua VNPay' })).toBeNull();
  });

  it('Premium shows until when (the latest period bought) and that it does not renew by itself', async () => {
    const next = { ...PERIOD, id: 's2', startsAt: PERIOD.endsAt, endsAt: '2028-12-01T00:00:00.000Z' };
    sub.mine.mockResolvedValue({ ...premium, paymentsOpen: true, history: [next, PERIOD] });
    pay.mine.mockResolvedValue({ items: [] });
    renderWith(<ServicePlanCard />);
    expect(await screen.findByText('No monthly limit on meal plans.')).toBeTruthy();
    expect(document.querySelector('[data-premium-until]')!.textContent).toMatch(/2028.*does not renew by itself/);
    expect(screen.queryByRole('button', { name: 'Stop renewal' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Add a Premium period' })).toBeTruthy();
  });
});

describe('chapter 137: paying through VNPay', () => {
  it('applies a discount code, then sends the browser to the VNPay address', async () => {
    sub.mine.mockResolvedValue({ ...free(8), paymentsOpen: true });
    pay.mine.mockResolvedValue({ items: [] });
    pay.quote.mockResolvedValue({ planCode: 'premium_year', months: 12, listPriceVnd: 490000, discountCode: 'TET2027', discountPercent: 20, amountVnd: 392000 });
    pay.create.mockResolvedValue({ ...PAYMENT, paymentUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?x=1' });
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    renderWith(<ServicePlanCard />);
    fireEvent.click(await screen.findByLabelText(/Premium, 12 months/));
    fireEvent.change(screen.getByLabelText('Discount code (optional)'), { target: { value: 'tet2027' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply code' }));
    expect(await screen.findByText('20 % off: you pay 392,000 VND instead of 490,000 VND.')).toBeTruthy();
    expect(pay.quote).toHaveBeenCalledWith({ planCode: 'premium_year', discountCode: 'TET2027' });
    fireEvent.click(screen.getByRole('button', { name: 'Pay with VNPay' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?x=1'));
    expect(pay.create).toHaveBeenCalledWith({ planCode: 'premium_year', discountCode: 'TET2027', language: 'en' });
    vi.unstubAllGlobals();
  });

  it('lists payments and checks a waiting one with VNPay again', async () => {
    sub.mine.mockResolvedValue({ ...free(1), paymentsOpen: true });
    pay.mine.mockResolvedValue({ items: [PAYMENT, { ...PAYMENT, id: 'p2', status: 'paid', premiumUntil: '2027-01-20T08:00:00.000Z' }] });
    pay.check.mockResolvedValue({ ...PAYMENT, status: 'failed' });
    renderWith(<ServicePlanCard />);
    expect(await screen.findByText('Payments (2)')).toBeTruthy();
    expect(screen.getByText('Waiting for payment')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check with VNPay' }));
    await waitFor(() => expect(pay.check).toHaveBeenCalledWith('p1'));
  });

  it('ch.173: only a paid payment whose period is not over links to the refund request, with its order code', async () => {
    const paid: Payment = { ...PAYMENT, status: 'paid', premiumUntil: '2099-01-20T08:00:00.000Z' };
    sub.mine.mockResolvedValue({ ...free(1), paymentsOpen: true });
    pay.mine.mockResolvedValue({ items: [
      PAYMENT, { ...paid, id: 'p2', txnRef: 'paid000000000001' }, { ...paid, id: 'p3', premiumUntil: '2026-01-20T08:00:00.000Z' },
      { ...paid, id: 'p4', status: 'refunded' }, { ...paid, id: 'p5', status: 'refunding' },
    ] });
    renderWith(<ServicePlanCard />);
    expect(await screen.findByText('Payments (5)')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Ask for a refund' }).map((a) => a.getAttribute('href')))
      .toEqual(['/support?refund=paid000000000001']);
    const history = () => document.querySelector<HTMLDetailsElement>('[data-payment-history]')!;
    expect(history().open).toBe(true);
    cleanup();
    pay.mine.mockResolvedValue({ items: [PAYMENT] });
    renderWith(<ServicePlanCard />);
    await screen.findByText('Payments (1)');
    expect(history().open).toBe(false);
    cleanup();
    pay.mine.mockResolvedValue({ items: [{ ...paid, status: 'refunding', premiumUntil: null, refundAmountVnd: 30000 }] });
    renderWith(<ServicePlanCard />);
    expect(await screen.findByText(/A refund of 30,000 VND is not settled yet/)).toBeTruthy();
    expect(history().open).toBe(true);
  });

  it('the return page sends the VNPay parameters to the Backend once and shows the result', async () => {
    pay.confirmReturn.mockResolvedValue({ ...PAYMENT, status: 'paid', premiumUntil: '2027-01-20T08:00:00.000Z' });
    renderWith(<PaymentResultPage />, '/account/payment-result?vnp_Amount=4900000&vnp_TxnRef=abcdef0123456789&vnp_OrderInfo=Premium+1+month&vnp_SecureHash=ab');
    expect(await screen.findByText(/Payment received\. Premium until/)).toBeTruthy();
    expect(pay.confirmReturn).toHaveBeenCalledTimes(1);
    expect(pay.confirmReturn).toHaveBeenCalledWith({
      vnp_Amount: '4900000', vnp_TxnRef: 'abcdef0123456789', vnp_OrderInfo: 'Premium 1 month', vnp_SecureHash: 'ab',
    });
    cleanup();
    renderWith(<PaymentResultPage />, '/account/payment-result');
    expect(screen.getByText('No payment result in this address.')).toBeTruthy();
  });

  it('every new error and status has a Vietnamese version', async () => {
    const { VI } = await import('./locales/vi');
    const { PAYMENT_STATUS_TEXT } = await import('./premium');
    const codes = ['payments_closed', 'payment_too_many_pending', 'payment_amount_too_low', 'payment_signature_invalid',
      'payment_not_found', 'payment_gateway_unavailable', 'payment_not_refundable', 'payment_refund_failed',
      'discount_code_invalid', 'discount_code_already_used', 'service_plan_not_on_sale',
      'payment_refund_unknown', 'payment_not_refunding', 'payment_refund_in_progress'] as const;
    const texts = [...Object.values(PAYMENT_STATUS_TEXT), ...codes.map((code) => ERROR_TEXT[code])];
    expect(texts.every(Boolean)).toBe(true);
    expect(texts.filter((text) => !(text in VI))).toEqual([]);
  });

  it('every plan name and new error has a Vietnamese version', async () => {
    const { VI } = await import('./locales/vi');
    const codes = ['plan_limit_reached', 'guest_plan_limit_reached', 'account_delete_payment_pending', 'service_plan_not_found',
      'service_plan_no_change', 'discount_code_exists', 'discount_code_not_found', 'discount_code_not_active'] as const;
    const texts = [...Object.values(PLAN_NAME), ...codes.map((code) => ERROR_TEXT[code])];
    expect(texts.every(Boolean)).toBe(true);
    expect(texts.filter((text) => !(text in VI))).toEqual([]);
  });
});

describe('chapter 136: plans and prices for the administrators (A8)', () => {
  it('lists the plans and codes; Save stays off until something changes', async () => {
    admin.servicePlans.mockResolvedValue({
      freeMonthlyPlans: 8, paymentsOpen: false,
      items: PRICES.map((p, i) => ({ ...p, active: i === 0, updatedAt: '2026-12-20T08:00:00.000Z', activeSubscribers: i })),
    });
    admin.discountCodes.mockResolvedValue({
      page: 1, limit: 20, total: 1,
      items: [{ id: 'c1', code: 'TET2027', percent: 20, maxUses: 100, usedCount: 3, expiresAt: null, disabledAt: null, createdAt: '2026-12-20T08:00:00.000Z', state: 'active' }],
    });
    admin.payments.mockResolvedValue({ items: [], page: 1, limit: 20, total: 0, paymentsOpen: true });
    admin.revenue.mockResolvedValue({
      from: '2026-11-21', to: '2026-12-20', paidVnd: 0, refundedVnd: 0, netVnd: 0, discountVnd: 0, paidCount: 0,
      refundedCount: 0, failedCount: 0, pendingCount: 0, byPlan: [], days: [], sandbox: true,
    });
    renderWith(<AdminPlansPage />);
    const month = (await screen.findByText('Premium, 1 month')).closest('li')!;
    expect(month.textContent).toContain('On sale');
    expect(month.textContent).toContain('49,000 VND');
    expect(screen.getByText('Premium, 12 months').closest('li')!.textContent).toContain('Off sale');
    expect((await screen.findByText('TET2027')).closest('li')!.textContent).toContain('Used 3 of 100 times.');
    fireEvent.click(month.querySelector('button')!);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Price \(VND/), { target: { value: '59000' } });
    expect(save.disabled).toBe(false);
  });
});

describe('chapter 137: payments, refunds and revenue for the administrators (A8)', () => {
  it('shows revenue and refunds a paid payment with a reason', async () => {
    admin.servicePlans.mockResolvedValue({ freeMonthlyPlans: 8, paymentsOpen: true, items: [] });
    admin.discountCodes.mockResolvedValue({ page: 1, limit: 20, total: 0, items: [] });
    admin.revenue.mockResolvedValue({
      from: '2026-11-21', to: '2026-12-20', paidVnd: 539000, refundedVnd: 490000, netVnd: 49000, discountVnd: 0, paidCount: 2,
      refundedCount: 1, failedCount: 1, pendingCount: 0, sandbox: true,
      byPlan: [{ planCode: 'premium_month', payments: 1, paidVnd: 49000 }, { planCode: 'premium_year', payments: 1, paidVnd: 490000 }],
      days: [{ day: '2026-12-20', paidVnd: 539000, refundedVnd: 490000, payments: 2 }],
    });
    admin.payments.mockResolvedValue({
      page: 1, limit: 20, total: 1, paymentsOpen: true,
      items: [{
        ...PAYMENT, status: 'paid', email: 'a@example.com', discountCode: null, gatewayTxnNo: '14000001', responseCode: '00/00',
        refundQuote: { periodDays: 31, usedDays: 28, suggestedVnd: 4741 },
      }],
    });
    admin.refundPayment.mockResolvedValue({});
    renderWith(<AdminPlansPage />);
    expect((await screen.findByText(/Paid 539,000 VND, refunded 490,000 VND, net 49,000 VND\./))).toBeTruthy();
    expect(screen.getByText('VNPay test environment: these amounts are not real money.')).toBeTruthy();
    const row = (await screen.findByText(/VNPay transaction 14000001/)).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Refund' }));
    // Ch.170: the unused part is suggested and can be changed.
    expect(row.querySelector('[data-refund-quote]')?.textContent).toMatch(/^Used 28 of 31 days, so 3 days are unused: 4,741 VND of /);
    const amount = within(row).getByLabelText('Amount to refund (VND)') as HTMLInputElement;
    expect(amount.value).toBe('4741');
    fireEvent.change(within(row).getByLabelText('Reason for the audit log'), { target: { value: 'customer asked' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Refund this amount' }));
    await waitFor(() => expect(admin.refundPayment).toHaveBeenCalledWith('p1', 'customer asked', 4741));
    fireEvent.click(within(row).getByRole('button', { name: 'Refund' }));
    fireEvent.change(within(row).getByLabelText('Amount to refund (VND)'), { target: { value: '10000' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Refund this amount' }));
    await waitFor(() => expect(admin.refundPayment).toHaveBeenLastCalledWith('p1', 'customer asked', 10000));
  });

  it('ch.170: a period that is over suggests nothing, and a partial refund shows its amount', async () => {
    admin.servicePlans.mockResolvedValue({ freeMonthlyPlans: 4, paymentsOpen: true, items: [] });
    admin.discountCodes.mockResolvedValue({ page: 1, limit: 20, total: 0, items: [] });
    admin.revenue.mockResolvedValue({
      from: '2026-11-21', to: '2026-12-20', paidVnd: 0, refundedVnd: 0, netVnd: 0, discountVnd: 0, paidCount: 0,
      refundedCount: 0, failedCount: 0, pendingCount: 0, sandbox: true, byPlan: [], days: [],
    });
    const base = { ...PAYMENT, email: 'a@example.com', discountCode: null, responseCode: '00/00' };
    admin.payments.mockResolvedValue({
      page: 1, limit: 20, total: 2, paymentsOpen: true,
      items: [
        { ...base, id: 'p1', status: 'paid', gatewayTxnNo: '14000001', refundQuote: { periodDays: 30, usedDays: 30, suggestedVnd: 0 } },
        {
          ...base, id: 'p2', status: 'refunded', gatewayTxnNo: '14000002', refundQuote: null,
          refundedAt: '2026-12-20T03:00:00.000Z', refundAmountVnd: 3161,
        },
      ],
    });
    renderWith(<AdminPlansPage />);
    const over = (await screen.findByText(/VNPay transaction 14000001/)).closest('li')!;
    fireEvent.click(within(over).getByRole('button', { name: 'Refund' }));
    expect(within(over).getByText(/no day is unused/)).toBeTruthy();
    expect((within(over).getByLabelText('Amount to refund (VND)') as HTMLInputElement).value).toBe('');
    const refunded = (await screen.findByText(/VNPay transaction 14000002/)).closest('li')!;
    expect(refunded.textContent).toMatch(/Refunded 3,161 VND on /);
  });

  it('ch.159: a payment left "refunding" is settled by hand, with the VNPay refund number when refunded', async () => {
    admin.servicePlans.mockResolvedValue({ freeMonthlyPlans: 4, paymentsOpen: true, items: [] });
    admin.discountCodes.mockResolvedValue({ page: 1, limit: 20, total: 0, items: [] });
    admin.revenue.mockResolvedValue({
      from: '2026-11-21', to: '2026-12-20', paidVnd: 0, refundedVnd: 0, netVnd: 0, discountVnd: 0, paidCount: 0,
      refundedCount: 0, failedCount: 0, pendingCount: 0, sandbox: true, byPlan: [], days: [],
    });
    admin.payments.mockResolvedValue({
      page: 1, limit: 20, total: 1, paymentsOpen: true,
      items: [{ ...PAYMENT, status: 'refunding', email: 'a@example.com', discountCode: null, gatewayTxnNo: '14000001', responseCode: '00/00' }],
    });
    admin.settleRefund.mockResolvedValue({});
    renderWith(<AdminPlansPage />);
    const row = (await screen.findByText(/VNPay transaction 14000001/)).closest('li')!;
    expect(within(row).queryByRole('button', { name: 'Refund' })).toBeNull();
    expect(row.textContent).toContain('VNPay gave no reliable answer to this refund.');
    fireEvent.click(within(row).getByRole('button', { name: 'VNPay refunded it' }));
    fireEvent.change(within(row).getByLabelText('Reason for the audit log'), { target: { value: 'seen in portal' } });
    fireEvent.change(within(row).getByLabelText('VNPay refund number (optional)'), { target: { value: 'R123' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Record as refunded' }));
    await waitFor(() => expect(admin.settleRefund).toHaveBeenCalledWith('p1', 'refunded', 'seen in portal', 'R123'));
  });
});
