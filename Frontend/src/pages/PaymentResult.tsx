import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { paymentApi } from '../api/endpoints';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { PAYMENTS_KEY, PaymentSummary, SUBSCRIPTION_KEY } from '../premium';
import { dateTime, ErrorBox } from '../ui';

/**
 * Ch.137: VNPay sends the browser back here (VNPAY_RETURN_URL). The Backend checks the signature, asks VNPay again
 * (querydr) and records the result; this page only shows it.
 */
export function PaymentResultPage() {
  const { search } = useLocation();
  const queryClient = useQueryClient();
  const params = Object.fromEntries(new URLSearchParams(search));
  const hasResult = typeof params.vnp_TxnRef === 'string' && typeof params.vnp_SecureHash === 'string';
  const result = useQuery({
    queryKey: ['payment-return', search],
    queryFn: () => paymentApi.confirmReturn(params),
    enabled: hasResult, retry: false, staleTime: Infinity, refetchOnWindowFocus: false,
  });
  const check = useMutation({
    mutationFn: (id: string) => paymentApi.check(id),
    onSuccess: (payment) => queryClient.setQueryData(['payment-return', search], payment),
  });
  const payment = result.data;
  useEffect(() => {
    if (!payment) return;
    void queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
    void queryClient.invalidateQueries({ queryKey: PAYMENTS_KEY });
  }, [payment, queryClient]);
  const waiting = payment && (payment.status === 'pending' || payment.status === 'expired');
  return (
    <section className="narrow">
      <PageTitle>{t('Payment result')}</PageTitle>
      {!hasResult && <p className="muted">{t('No payment result in this address.')}</p>}
      {result.isLoading && <p className="muted" role="status">{t('Checking the payment with VNPay…')}</p>}
      <ErrorBox error={result.error} />
      {payment && (
        <div className="card" data-payment-result={payment.status}>
          <p><PaymentSummary payment={payment} /></p>
          {payment.status === 'paid' && (
            <p>{payment.premiumUntil
              ? t('Payment received. Premium until {date}.', { date: dateTime(payment.premiumUntil) })
              : t('Payment received.')}</p>
          )}
          {payment.status === 'failed' && <p>{t('The payment was not completed; nothing was charged for Premium.')}</p>}
          {waiting && <p>{t('VNPay has not confirmed this payment yet.')}</p>}
          <p className="muted small">{t('Order {ref}.', { ref: payment.txnRef })}</p>
          {waiting && (
            <div className="row">
              <button type="button" disabled={check.isPending} onClick={() => check.mutate(payment.id)}>{t('Check with VNPay')}</button>
            </div>
          )}
          <ErrorBox error={check.error} />
        </div>
      )}
      <p><Link to="/account#service-plan">{t('Back to your account')}</Link></p>
    </section>
  );
}
