import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { sponsoredApi } from '../api/endpoints';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { SampleNote, SponsoredCard } from '../sponsored';
import { ErrorBox } from '../ui';

/** Ch.138 (U10): offers from sponsors for Premium accounts, who never see sponsored products inside a plan. */
export function OffersPage() {
  const offers = useQuery({ queryKey: ['sponsored', 'offers'], queryFn: sponsoredApi.offers });
  const data = offers.data;
  return (
    <section>
      <p className="back"><Link to="/account">{t('Account')}</Link></p>
      <PageTitle>{t('Offers from sponsors')}</PageTitle>
      <p className="muted">
        {t('Premium meal plans never show sponsored products; this page shows them only when you open it. Products are checked against your allergies, excluded ingredients, health conditions and safe upper limits first, and the order never depends on what a sponsor pays.')}
      </p>
      <ErrorBox error={offers.error} />
      {offers.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {data?.status === 'free' && (
        <p data-offers-status="free">
          {t('This page is part of Premium. On Free, sponsored suggestions are shown under meal plans.')}{' '}
          <Link to="/account#sponsored">{t('Sponsored suggestions')}</Link>
        </p>
      )}
      {data?.status === 'no_health_profile' && (
        <p data-offers-status="no_health_profile">
          {t('Fill in your health profile first: upper limits depend on age and sex.')} <Link to="/profile">{t('Profile')}</Link>
        </p>
      )}
      {data?.status === 'shown' && (
        <>
          {data.items.length === 0 && <p>{t('No offer suits your profile right now.')}</p>}
          <ul className="report-list offers-list" data-offers-status="shown">
            {data.items.map((item) => <SponsoredCard key={item.productId} item={item} placement="offers" page="offers" />)}
          </ul>
          {/* Ch.164: said once, not on every card. */}
          {data.items.some((item) => item.yearCouponExists) && (
            <p className="small" data-year-coupons>
              {t('The 12-month plan has a deeper coupon for {n} of these products.', { n: num(data.items.filter((item) => item.yearCouponExists).length) })}{' '}
              <Link to="/pricing">{t('Compare the plans')}</Link>
            </p>
          )}
          <SampleNote items={data.items} />
          {data.leftOut > 0 && (
            <p className="muted small">{t('{n} products were left out by the allergy, health-condition and upper-limit checks.', { n: num(data.leftOut) })}</p>
          )}
        </>
      )}
    </section>
  );
}
