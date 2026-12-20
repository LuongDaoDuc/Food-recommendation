import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sponsored = vi.hoisted(() => ({ settings: vi.fn(), update: vi.fn(), forPlan: vi.fn(), offers: vi.fn(), event: vi.fn() }));
const admin = vi.hoisted(() => ({
  sponsors: vi.fn(), products: vi.fn(), campaigns: vi.fn(), stats: vi.fn(),
  createSponsor: vi.fn(), updateSponsor: vi.fn(), createProduct: vi.fn(), updateProduct: vi.fn(), createCampaign: vi.fn(), disableCampaign: vi.fn(),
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
  reasons: [{ nutrient: 'calcium', amount: 502, unit: 'mg', percentOfNeed: 50, planBelowNeed: true, forCondition: true }],
};
const TABLET: SponsoredItem = {
  ...MILK, productId: 'p8', campaignId: 'c3', sponsorName: 'Sample Supplements Co.', name: 'Calcium and vitamin D tablet',
  kind: 'supplement', portion: '1 tablet', calories: 0,
  reasons: [{ nutrient: 'vitaminD', amount: 10, unit: 'µg', percentOfNeed: 67, planBelowNeed: false, forCondition: false }],
};

describe('chapter 138: sponsored suggestions setting (U10)', () => {
  it('Free: off by default, separate switch; turning it on calls the API', async () => {
    sponsored.settings.mockResolvedValue({ enabled: false, enabledAt: null, tier: 'free' });
    sponsored.update.mockResolvedValue({ enabled: true, enabledAt: '2026-12-20T10:00:00.000Z', tier: 'free' });
    renderWith(<SponsoredSettingsCard />);
    const box = await screen.findByRole('checkbox', { name: 'Show sponsored suggestions under my meal plans' });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(sponsored.update).toHaveBeenCalledWith(true));
    expect(await screen.findByText(/Turned on/)).toBeTruthy();
  });

  it('Premium: no switch, a link to the Offers page instead', async () => {
    sponsored.settings.mockResolvedValue({ enabled: false, enabledAt: null, tier: 'premium' });
    renderWith(<SponsoredSettingsCard />);
    expect(await screen.findByText(/Premium: meal plans never show sponsored products\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open offers from sponsors' }).getAttribute('href')).toBe('/offers');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('chapter 138: block under a meal plan', () => {
  it('draws nothing unless the Backend shows products (off, Premium, none)', async () => {
    for (const status of ['off', 'premium', 'none', 'unavailable'] as const) {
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
    expect(screen.getByText(/Calcium: 502 mg in 1 cup, 50 % of the daily need\. The plan's estimate is below this need on at least one day\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/you lack|deficien/i);
    expect(document.querySelectorAll('[data-supplement-note]')).toHaveLength(1);
    expect(screen.getAllByText(/Sample product made for this project/)).toHaveLength(2);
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
      'sponsor_campaign_products_invalid', 'sponsor_campaign_already_disabled', 'sponsored_not_enabled',
      'sponsored_placement_not_allowed', 'sponsored_offer_not_running',
    ]) expect(ERROR_TEXT[code]).toBeTruthy();
  });
});
