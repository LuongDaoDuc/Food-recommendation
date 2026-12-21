/**
 * Chapter 138 (U10, user decisions 2026-12-20): sponsored products, sample data only.
 * Free accounts: up to three products under a meal plan; always on since Ch.163 (2026-12-21, user decision: no switch).
 * Premium accounts: never inside a plan; an "Offers from sponsors" page they open themselves. Guests: nothing.
 * Allergy, health-condition and upper-limit checks come first (Backend sponsored.ts); money never changes the order.
 * Wording speaks about the plan, never "you lack": the app does not know what was eaten.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { SponsoredItem, sponsoredApi, sponsorImageUrl } from './api/endpoints';
import { NUTRIENT_NAMES } from './healthSummary';
import { num, t } from './i18n';
import { vnd } from './premium';
import { ErrorBox } from './ui';

export const SPONSORED_SETTINGS_KEY = ['sponsored', 'settings'] as const;

/** A view is counted once per product, page and day in this browser tab (sessionStorage; best effort). */
function countViewOnce(item: SponsoredItem, placement: 'plan' | 'offers', page: string): void {
  const key = `frs_sponsored_view:${new Date().toISOString().slice(0, 10)}:${placement}:${page}:${item.productId}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch {
    // Storage blocked: count anyway.
  }
  void sponsoredApi.event({ productId: item.productId, campaignId: item.campaignId, placement, kind: 'view' }).catch(() => undefined);
}

function amountText(value: number): string {
  return num(Math.round(value * 10) / 10);
}

/** One product: label, sponsor, why it is shown, details on request (a click is counted once). */
export function SponsoredCard({ item, placement, page }: { item: SponsoredItem; placement: 'plan' | 'offers'; page: string }) {
  const [open, setOpen] = useState(false);
  const [clicked, setClicked] = useState(false);
  useEffect(() => { countViewOnce(item, placement, page); }, [item, placement, page]);
  /** A click is counted once per card: opening the details or following a link of the sponsor. */
  const countClick = () => {
    if (clicked) return;
    setClicked(true);
    void sponsoredApi.event({ productId: item.productId, campaignId: item.campaignId, placement, kind: 'click' }).catch(() => undefined);
  };
  const toggle = () => {
    if (!open) countClick();
    setOpen(!open);
  };
  const [copied, setCopied] = useState(false);
  const copy = (code: string) => {
    countClick();
    void navigator.clipboard?.writeText(code).then(() => setCopied(true), () => undefined);
  };
  const link = (url: string, text: string) => (
    <a href={url} target="_blank" rel="sponsored noopener noreferrer" onClick={countClick}>{text}</a>
  );
  return (
    <li className={item.imageId ? 'card sponsored-item with-image' : 'card sponsored-item'} data-sponsored-product={item.productId} data-kind={item.kind}>
      {item.imageId && <img className="sponsored-image" src={sponsorImageUrl(item.imageId)} alt={item.name} loading="lazy" />}
      <div className="sponsored-body">
      <p className="sponsored-sponsor">
        <span className="pill closed">{t('Sponsored')}</span>{' '}
        {item.sponsorLogoId && <img className="sponsored-logo" src={sponsorImageUrl(item.sponsorLogoId)} alt="" />}
        <span className="muted small">{item.sponsorName}</span>
      </p>
      {item.headline && <p className="sponsored-headline">{item.headline}</p>}
      <p>
        <strong>{item.name}</strong>
        {/* Ch.148 (round 2): one word per card; the sentence once under the list (SampleNote).
            Ch.154: beside the product name, so it sits in the same place on every card. */}
        {item.sample && <span className="sample-tag" data-sample>{t('Sample')}</span>}
        {item.priceVnd !== null && <span className="muted small sponsored-price">{t('Reference price {amount}', { amount: vnd(item.priceVnd) })}</span>}
        {/* Ch.164: Premium only; worked out by the Backend from the price and the percentage of this account's coupon. */}
        {item.priceWithCouponVnd !== null && item.couponCode && (
          <span className="sponsored-price with-coupon" data-price-with-coupon>
            {t('{amount} with the code (-{percent}%)', { amount: vnd(item.priceWithCouponVnd), percent: num(item.couponPercent ?? 0) })}
          </span>
        )}
      </p>
      {item.body && <p className="small">{item.body}</p>}
      {item.couponCode && (
        <div className="sponsored-coupon" data-coupon={item.couponForYear ? 'year' : 'standard'}>
          {item.couponForYear && <span className="pill ok">{t('12-month plan')}</span>}
          <span className="small">{item.couponText}</span>{' '}
          <code>{item.couponCode}</code>{' '}
          <button type="button" className="link" onClick={() => copy(item.couponCode as string)}>{copied ? t('Copied') : t('Copy code')}</button>
          <span className="muted small"> {t('Valid until {date}.', { date: item.endsOn })}</span>
        </div>
      )}
      <ul className="small">
        {item.reasons.slice(0, 3).map((reason) => (
          <li key={reason.nutrient}>
            {t('{nutrient}: {amount} {unit} in {portion}, {percent}% of the daily need.', {
              nutrient: t(NUTRIENT_NAMES[reason.nutrient] ?? reason.nutrient), amount: amountText(reason.amount), unit: reason.unit,
              portion: item.portion, percent: num(reason.percentOfNeed),
            })}
            {reason.planBelowNeed && ` ${t("The plan's estimate is below this need on at least one day.")}`}
            {reason.forCondition && ` ${t('A health condition you ticked prefers it.')}`}
          </li>
        ))}
      </ul>
      {item.kind === 'supplement' && (
        <p className="supplement-note small" data-supplement-note>
          {t('This product is not a medicine and does not replace medicines that treat disease. Ask your doctor before taking a supplement.')}
        </p>
      )}
      <div className="row">
        <button type="button" className="link" aria-expanded={open} onClick={toggle}>{open ? t('Hide details') : t('Details')}</button>
        {item.productUrl && link(item.productUrl, t('View the product'))}
        {item.sponsorUrl && link(item.sponsorUrl, t('About {sponsor}', { sponsor: item.sponsorName }))}
      </div>
      {open && (
        <div className="small" data-sponsored-details>
          {item.description && <p>{item.description}</p>}
          {item.sponsorDescription && <p className="muted">{item.sponsorName}: {item.sponsorDescription}</p>}
          <p>
            {item.kind === 'food'
              ? t('One portion: {portion}, about {kcal} kcal. Amounts from USDA FoodData Central for this kind of food.', {
                portion: item.portion, kcal: num(item.calories),
              })
              : t('One dose: {portion}. Amounts as stated by the sponsor.', { portion: item.portion })}
          </p>
          {item.kind === 'food' && <p className="muted">{t('The meal plan was checked without this product; adding it adds its energy to the day.')}</p>}
        </div>
      )}
      </div>
    </li>
  );
}

/** Said once for a list, not on every card. */
export function SampleNote({ items }: { items: { sample: boolean }[] }) {
  if (!items.some((item) => item.sample)) return null;
  return <p className="muted small" data-sample-note>{t('Products marked “sample” were made for this project; they are not real brands or offers.')}</p>;
}

const ABOUT = 'Sponsors are shown because they support the service. They never change the meal plan or the order here: allergy, health-condition and safe upper-limit checks come first.';

/** Under a meal plan: Free accounts that turned it on. Nothing at all otherwise (no teaser, no empty box). */
export function SponsoredPlanBlock({ planId }: { planId: string }) {
  const block = useQuery({ queryKey: ['sponsored', 'plan', planId], queryFn: () => sponsoredApi.forPlan(planId), retry: false });
  const data = block.data;
  if (!data || data.status !== 'shown') return null;
  return (
    <section className="sponsored-block" aria-labelledby="sponsored-title" data-sponsored-block>
      <h2 id="sponsored-title">{t('Sponsored products that may suit this plan')}</h2>
      <p className="muted small">{t(ABOUT)}</p>
      <ul className="report-list">
        {data.items.map((item) => <SponsoredCard key={item.productId} item={item} placement="plan" page={planId} />)}
      </ul>
      <SampleNote items={data.items} />
      {/* Ch.163: no switch on Free; Premium is the way to plans without sponsored products. */}
      <p className="muted small"><Link to="/pricing">{t('Premium meal plans have no sponsored products')}</Link></p>
    </section>
  );
}

/** The card of the Account page. Ch.163: no switch; Free accounts always see the block under meal plans. */
export function SponsoredSettingsCard() {
  const settings = useQuery({ queryKey: SPONSORED_SETTINGS_KEY, queryFn: sponsoredApi.settings });
  const data = settings.data;
  return (
    <div className="card" id="sponsored" data-sponsored-settings={data?.tier}>
      <h2>{t('Sponsored suggestions')}</h2>
      <ErrorBox error={settings.error} />
      {data?.tier === 'premium' && (
        <p>
          {t('Premium: meal plans never show sponsored products.')}{' '}
          <Link to="/offers">{t('Open offers from sponsors')}</Link>
        </p>
      )}
      {data?.tier === 'free' && (
        <>
          <p className="small">{t('On Free, up to three sponsored foods or supplements are shown under each meal plan. They are checked against your allergies, excluded ingredients, health conditions and safe upper limits first, and they never change the plan. They support the free service and cannot be turned off.')}</p>
          <p className="small"><Link to="/pricing">{t('Premium meal plans have no sponsored products')}</Link></p>
          <p className="muted small">{t('Sponsors only receive totals of views and clicks, never anything about you.')}</p>
        </>
      )}
    </div>
  );
}
