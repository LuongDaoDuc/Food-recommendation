import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sponsored = vi.hoisted(() => ({ settings: vi.fn(), forPlan: vi.fn(), offers: vi.fn(), event: vi.fn() }));
const admin = vi.hoisted(() => ({
  sponsors: vi.fn(), products: vi.fn(), campaigns: vi.fn(), stats: vi.fn(),
  createSponsor: vi.fn(), updateSponsor: vi.fn(), createProduct: vi.fn(), updateProduct: vi.fn(), createCampaign: vi.fn(), disableCampaign: vi.fn(),
  setSponsorLogo: vi.fn(), setProductImage: vi.fn(), setCampaignImage: vi.fn(), updateCampaign: vi.fn(),
}));
vi.mock('./api/endpoints', async (importOriginal) => {
  const real = await importOriginal<typeof import('./api/endpoints')>();
  return { ...real, sponsoredApi: { ...real.sponsoredApi, ...sponsored }, adminSponsoredApi: { ...real.adminSponsoredApi, ...admin } };
});

import type { SponsoredItem } from './api/endpoints';
import { ERROR_TEXT } from './errors';
import { loadVietnamese, setLang } from './i18n';
import { AdminSponsoredPage } from './pages/AdminSponsored';
import { OffersPage } from './pages/OffersPage';
import { SponsoredPlanBlock, SponsoredSettingsCard } from './sponsored';

afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); act(() => setLang('en')); });

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
}

const MILK: SponsoredItem = {
  productId: 'p1', campaignId: 'c1', sponsorName: 'Sample Dairy Co.', name: 'Calcium-added skim milk', kind: 'food',
  portion: '1 cup', calories: 86, description: null, sample: true,
  sponsorUrl: null, sponsorDescription: null, sponsorLogoId: null, imageId: null, productUrl: null, priceVnd: null,
  headline: null, body: null, couponCode: null, couponText: null, endsOn: '2027-12-31',
  couponPercent: null, couponForYear: false, yearCouponExists: false, priceWithCouponVnd: null,
  reasons: [{ nutrient: 'calcium', amount: 502, unit: 'mg', percentOfNeed: 50, planBelowNeed: true, forCondition: true }],
};
const TABLET: SponsoredItem = {
  ...MILK, productId: 'p8', campaignId: 'c3', sponsorName: 'Sample Supplements Co.', name: 'Calcium and vitamin D tablet',
  kind: 'supplement', portion: '1 tablet', calories: 0,
  reasons: [{ nutrient: 'vitaminD', amount: 10, unit: 'µg', percentOfNeed: 67, planBelowNeed: false, forCondition: false }],
};

describe('chapter 138: sponsored suggestions setting (U10)', () => {
  it('ch.163 Free: no switch; says it cannot be turned off and points to Premium', async () => {
    sponsored.settings.mockResolvedValue({ tier: 'free' });
    renderWith(<SponsoredSettingsCard />);
    expect(await screen.findByText(/cannot be turned off/)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('link', { name: 'Premium meal plans have no sponsored products' }).getAttribute('href')).toBe('/pricing');
  });

  it('Premium: no switch, a link to the Offers page instead', async () => {
    sponsored.settings.mockResolvedValue({ tier: 'premium' });
    renderWith(<SponsoredSettingsCard />);
    expect(await screen.findByText(/Premium: meal plans never show sponsored products\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open offers from sponsors' }).getAttribute('href')).toBe('/offers');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('chapter 138: block under a meal plan', () => {
  it('draws nothing unless the Backend shows products (off, Premium, none)', async () => {
    for (const status of ['premium', 'none', 'unavailable'] as const) {
      sponsored.forPlan.mockResolvedValueOnce({ status, items: [] });
      renderWith(<SponsoredPlanBlock planId="plan-1" />);
      await waitFor(() => expect(sponsored.forPlan).toHaveBeenCalled());
      expect(document.querySelector('[data-sponsored-block]')).toBeNull();
      cleanup();
      sponsored.forPlan.mockClear();
    }
  });

  it('labels each product, says why (about the plan), counts one view and one click', async () => {
    sponsored.forPlan.mockResolvedValue({ status: 'shown', items: [MILK, TABLET] });
    sponsored.event.mockResolvedValue(undefined);
    renderWith(<SponsoredPlanBlock planId="plan-1" />);
    expect(await screen.findByText('Calcium-added skim milk')).toBeTruthy();
    expect(screen.getAllByText('Sponsored')).toHaveLength(2);
    expect(screen.getByText(/Calcium: 502 mg in 1 cup, 50% of the daily need\. The plan's estimate is below this need on at least one day\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/you lack|deficien/i);
    expect(document.querySelectorAll('[data-supplement-note]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-sample]')).toHaveLength(2);
    expect(screen.getAllByText(/were made for this project/)).toHaveLength(1);
    await waitFor(() => expect(sponsored.event).toHaveBeenCalledTimes(2));
    expect(sponsored.event).toHaveBeenCalledWith({ productId: 'p1', campaignId: 'c1', placement: 'plan', kind: 'view' });
    const details = screen.getAllByRole('button', { name: 'Details' })[0];
    fireEvent.click(details);
    fireEvent.click(screen.getByRole('button', { name: 'Hide details' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]);
    expect(sponsored.event.mock.calls.filter(([e]) => e.kind === 'click')).toHaveLength(1);
    expect(screen.getByText(/One portion: 1 cup, about 86 kcal/)).toBeTruthy();
  });

  it('a view is not counted twice on the same page', async () => {
    sponsored.forPlan.mockResolvedValue({ status: 'shown', items: [MILK] });
    sponsored.event.mockResolvedValue(undefined);
    renderWith(<SponsoredPlanBlock planId="plan-1" />);
    await screen.findByText('Calcium-added skim milk');
    cleanup();
    renderWith(<SponsoredPlanBlock planId="plan-1" />);
    await screen.findByText('Calcium-added skim milk');
    expect(sponsored.event).toHaveBeenCalledTimes(1);
  });

  it('Vietnamese: label, "not a medicine" sentence of Decree 15/2018', async () => {
    await loadVietnamese();
    act(() => setLang('vi'));
    sponsored.forPlan.mockResolvedValue({ status: 'shown', items: [TABLET] });
    sponsored.event.mockResolvedValue(undefined);
    renderWith(<SponsoredPlanBlock planId="plan-1" />);
    expect(await screen.findByText('Được tài trợ')).toBeTruthy();
    expect(screen.getByText(/Thực phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh\./)).toBeTruthy();
  });
});

describe('chapter 138: Offers page', () => {
  it('Free is pointed to the switch; Premium sees products and how many were left out', async () => {
    sponsored.offers.mockResolvedValueOnce({ status: 'free', items: [], leftOut: 0 });
    renderWith(<OffersPage />);
    expect(await screen.findByText(/This page is part of Premium\./)).toBeTruthy();
    cleanup();
    sponsored.offers.mockResolvedValueOnce({ status: 'shown', items: [MILK], leftOut: 4 });
    sponsored.event.mockResolvedValue(undefined);
    renderWith(<OffersPage />);
    expect(await screen.findByText('Calcium-added skim milk')).toBeTruthy();
    expect(screen.getByText('4 products were left out by the allergy, health-condition and upper-limit checks.')).toBeTruthy();
    await waitFor(() => expect(sponsored.event).toHaveBeenCalledWith(expect.objectContaining({ placement: 'offers', kind: 'view' })));
  });
});

describe('chapter 164: the coupon of each plan', () => {
  const show = async (over: Partial<SponsoredItem>) => {
    sponsored.offers.mockResolvedValueOnce({ status: 'shown', items: [{ ...MILK, priceVnd: 25000, ...over }], leftOut: 0 });
    sponsored.event.mockResolvedValue(undefined);
    renderWith(<OffersPage />);
    await screen.findByText('Calcium-added skim milk');
  };
  it('monthly: price with the ordinary code, and one line about the deeper coupons with a link to the plans', async () => {
    await show({ couponCode: 'M5', couponText: '5% off', couponPercent: 5, priceWithCouponVnd: 23750, yearCouponExists: true });
    expect(screen.getByText('23,750 VND with the code (-5%)')).toBeTruthy();
    expect(screen.queryByText('12-month plan')).toBeNull();
    const line = document.querySelector('[data-year-coupons]') as HTMLElement;
    expect(line.textContent).toContain('deeper coupon for 1 of these products');
    expect(within(line).getByRole('link').getAttribute('href')).toBe('/pricing');
  });
  it('12 months: the deeper code is marked, and there is no line to upgrade', async () => {
    await show({ couponCode: 'Y20', couponText: '20% off', couponPercent: 20, priceWithCouponVnd: 20000, couponForYear: true });
    expect(screen.getByText('20,000 VND with the code (-20%)')).toBeTruthy();
    expect(screen.getByText('12-month plan')).toBeTruthy();
    expect(document.querySelector('[data-year-coupons]')).toBeNull();
  });
});

describe('chapter 138: Admin sponsored products (A7)', () => {
  it('shows totals, Free and Premium apart, and sample marks', async () => {
    admin.stats.mockResolvedValue({
      days: 30, from: '2026-11-21', to: '2026-12-20', timeZone: 'Asia/Ho_Chi_Minh', views: 14, clicks: 3, estimatedCommissionVnd: 3000,
      campaigns: [{
        campaignId: 'c1', campaignName: 'Dairy sample campaign', sponsorName: 'Sample Dairy Co.', clickRateVnd: 1000, views: 14, clicks: 3,
        estimatedCommissionVnd: 3000, free: { views: 10, clicks: 2 }, premium: { views: 4, clicks: 1 }, products: [],
      }],
    });
    admin.sponsors.mockResolvedValue({ items: [{ id: 's1', name: 'Sample Dairy Co.', sample: true, active: true, products: 3, createdAt: '2026-12-20T00:00:00.000Z' }] });
    admin.products.mockResolvedValue({ items: [], sideFoods: [{ key: 'tofu', name: 'Tofu', portion: '1/2 cup' }], supplementNutrients: ['calcium'] });
    admin.campaigns.mockResolvedValue({ items: [] });
    renderWith(<AdminSponsoredPage />);
    expect(await screen.findByText(/14 views, 3 clicks, estimated commission/)).toBeTruthy();
    expect(screen.getByText('10 / 2')).toBeTruthy();
    expect(screen.getByText('4 / 1')).toBeTruthy();
    expect(await screen.findByText('(sample data)')).toBeTruthy();
  });

  it('every new error code has an English text', () => {
    for (const code of [
      'sponsor_not_found', 'sponsored_product_not_found', 'sponsor_campaign_not_found', 'sponsored_no_change',
      'sponsored_product_food_unknown', 'sponsored_product_amounts_invalid', 'sponsor_campaign_dates_invalid',
      'sponsor_campaign_products_invalid', 'sponsor_campaign_already_disabled',
      'sponsored_placement_not_allowed', 'sponsored_offer_not_running',
      'sponsor_image_missing', 'sponsor_image_too_large', 'sponsor_image_type_invalid', 'sponsor_image_not_found', 'sponsor_coupon_incomplete', 'sponsor_year_coupon_not_deeper',
    ]) expect(ERROR_TEXT[code]).toBeTruthy();
  });
});

describe('chapter 142: the advert, pictures, contact and coupon', () => {
  const SPONSOR = {
    id: 's1', name: 'Sample Dairy Co.', websiteUrl: 'https://example.com/d', description: 'Milk from a sample farm.', logoImageId: null,
    contactName: 'An', contactEmail: 'an@example.com', contactPhone: '+84 90 000 0000', notes: null,
    sample: true, active: true, products: 1, createdAt: '2026-12-20T00:00:00.000Z',
  };
  const PRODUCT = {
    id: 'p1', sponsorId: 's1', sponsorName: 'Sample Dairy Co.', name: 'Milk', kind: 'food' as const, sideFoodKey: 'tofu', portion: '1 cup',
    amounts: { calcium: 300 }, dietary: [], description: 'Old text', sample: false, active: true, imageId: 'img-1',
    productUrl: null, priceVnd: 25000,
  };
  const adminData = () => {
    admin.stats.mockResolvedValue({ days: 30, from: 'a', to: 'b', timeZone: 'UTC', views: 0, clicks: 0, estimatedCommissionVnd: 0, campaigns: [] });
    admin.sponsors.mockResolvedValue({ items: [SPONSOR] });
    admin.products.mockResolvedValue({ items: [PRODUCT], sideFoods: [{ key: 'tofu', name: 'Tofu', portion: '1/2 cup' }], supplementNutrients: ['calcium'] });
    admin.campaigns.mockResolvedValue({ items: [] });
  };

  it('a card shows the picture, coupon and links of the sponsor; following a link counts one click', async () => {
    sponsored.forPlan.mockResolvedValue({ status: 'shown', items: [{
      ...MILK, imageId: 'img-1', headline: 'Strong bones', couponCode: 'MILK10', couponText: '10 % off', productUrl: 'https://example.com/milk',
      sponsorUrl: 'https://example.com/d', priceVnd: 25000,
    }] });
    sponsored.event.mockResolvedValue(undefined);
    renderWith(<SponsoredPlanBlock planId="plan-1" />);
    const image = await screen.findByRole('img', { name: 'Calcium-added skim milk' });
    expect(image.getAttribute('src')).toBe('/api/v1/sponsored/images/img-1');
    expect(screen.getByText('Strong bones')).toBeTruthy();
    expect(screen.getByText('MILK10')).toBeTruthy();
    expect(screen.getByText(/Valid until 2027-12-31/)).toBeTruthy();
    const product = screen.getByRole('link', { name: 'View the product' });
    expect(product.getAttribute('rel')).toContain('sponsored');
    expect(product.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('link', { name: 'About Sample Dairy Co.' }).getAttribute('href')).toBe('https://example.com/d');
    product.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(product);
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    await waitFor(() => expect(sponsored.event.mock.calls.filter(([e]) => e.kind === 'click')).toHaveLength(1));
  });

  it('a new sponsor: the form opens from a button, sends only filled fields, then the logo with the new id', async () => {
    adminData();
    admin.createSponsor.mockResolvedValue({ items: [SPONSOR], createdId: 's2' });
    admin.setSponsorLogo.mockResolvedValue({ items: [SPONSOR] });
    renderWith(<AdminSponsoredPage />);
    expect(await screen.findByText('Contact: An, an@example.com, +84 90 000 0000')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New sponsor' }));
    const form = document.querySelector('[data-sponsor-form]') as HTMLElement;
    const field = (name: string) => within(form).getByLabelText(name, { exact: false });
    fireEvent.change(field('Name'), { target: { value: 'Fresh Co.' } });
    fireEvent.change(field('Website, for readers to learn more'), { target: { value: 'https://example.com/fresh' } });
    fireEvent.change(field('Contact email'), { target: { value: 'sales@example.com' } });
    fireEvent.change(field('Reason for the audit log'), { target: { value: 'new contract' } });
    const logo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'logo.jpg', { type: 'image/jpeg' });
    fireEvent.change(field('Logo (optional)'), { target: { files: [logo] } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add sponsor' }));
    await waitFor(() => expect(admin.setSponsorLogo).toHaveBeenCalledWith('s2', logo, 'new contract'));
    expect(admin.createSponsor).toHaveBeenCalledWith({
      name: 'Fresh Co.', reason: 'new contract', websiteUrl: 'https://example.com/fresh', contactEmail: 'sales@example.com',
    });
  });

  it('a picture over 512 KB or of another type is refused before sending', async () => {
    adminData();
    renderWith(<AdminSponsoredPage />);
    const card = await screen.findByText('Milk').then((el) => el.closest('[data-sponsored-product-row]') as HTMLElement);
    fireEvent.click(within(card).getByRole('button', { name: 'Change picture' }));
    const input = within(card).getByLabelText('Picture', { exact: false });
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(512 * 1024 + 1)], 'big.jpg', { type: 'image/jpeg' })] } });
    expect(within(card).getByText('The picture is larger than 512 KB.')).toBeTruthy();
    fireEvent.change(input, { target: { files: [new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })] } });
    expect(within(card).getByText('The picture must be a JPEG, PNG or WebP file.')).toBeTruthy();
    expect((within(card).getByRole('button', { name: 'Change picture' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('editing a product sends only the changed fields; an emptied price clears it', async () => {
    adminData();
    admin.updateProduct.mockResolvedValue({ items: [PRODUCT], sideFoods: [], supplementNutrients: [] });
    renderWith(<AdminSponsoredPage />);
    const card = await screen.findByText('Milk').then((el) => el.closest('[data-sponsored-product-row]') as HTMLElement);
    expect(within(card).getByRole('img', { name: 'Milk' }).getAttribute('src')).toBe('/api/v1/sponsored/images/img-1');
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(card).getByLabelText('Description (shown to people)'), { target: { value: 'New text' } });
    fireEvent.change(within(card).getByLabelText('Reference price (VND, optional)'), { target: { value: '' } });
    fireEvent.change(within(card).getByLabelText('Reason for the audit log'), { target: { value: 'sponsor asked' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(admin.updateProduct).toHaveBeenCalledWith('p1', { description: 'New text', priceVnd: null, reason: 'sponsor asked' }));
  });
  it('ch.165: an administrator changes the percentages; a plain "20% off" follows, a text of their own stays', async () => {
    adminData();
    const campaign = {
      id: 'c1', sponsorId: 's1', sponsorName: 'Sample Dairy Co.', name: 'Dairy', startsOn: '2026-12-01', endsOn: '2027-12-31', clickRateVnd: 1000,
      productIds: ['p1'], disabledAt: null, state: 'running', imageId: null, headline: null, body: null,
      couponCode: 'M5', couponText: 'Buy one, save 5%', couponPercent: 5, yearCouponCode: 'Y20', yearCouponText: '20% off', yearCouponPercent: 20,
    };
    admin.campaigns.mockResolvedValue({ items: [campaign] });
    admin.updateCampaign.mockResolvedValue({ items: [campaign] });
    renderWith(<AdminSponsoredPage />);
    const card = await waitFor(() => {
      const el = document.querySelector('[data-campaign="c1"]') as HTMLElement;
      expect(el).toBeTruthy();
      return el;
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(card).getByLabelText('Percent off with this coupon'), { target: { value: '10' } });
    fireEvent.change(within(card).getByLabelText('Percent off with the deeper code'), { target: { value: '25' } });
    fireEvent.change(within(card).getByLabelText('Reason for the audit log'), { target: { value: 'new deal' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(admin.updateCampaign).toHaveBeenCalledWith('c1', {
      couponPercent: 10, yearCouponPercent: 25, yearCouponText: '25% off', reason: 'new deal',
    }));
  });
});
