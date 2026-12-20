import { Link } from 'react-router';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { PriceCards, usePlans } from '../pricing';
import { ErrorBox } from '../ui';
import { Comparison } from './HomePage';

/** Ch.140: /pricing, open to visitors, Guests and accounts (an Admin is sent to /admin). */
export function PricingPage() {
  const plans = usePlans();
  return (
    <section className="pricing-page">
      <PageTitle>{t('Plans and prices')}</PageTitle>
      <p className="lead">{t('Start free. Premium adds longer and more varied meal plans with no monthly limit; safety and nutrition features are the same on both.')}</p>
      <ErrorBox error={plans.error} />
      {plans.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {plans.data && <PriceCards data={plans.data} />}
      <p className="muted small">
        {t('Allergy and health-condition filters, safe upper limits, nutrient targets and the Excel download are the same on Free and Premium.')}
      </p>
      <Comparison title={t('Compare Guest, Free and Premium')} />
      {/* Ch.147 */}
      <p className="links small"><Link to="/terms">{t('Terms of use')}</Link> <Link to="/refunds">{t('Refund policy')}</Link></p>
    </section>
  );
}
