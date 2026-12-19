import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';

const privacy = vi.hoisted(() => ({ sharing: vi.fn(), grant: vi.fn(), withdraw: vi.fn(), views: vi.fn(), exportData: vi.fn() }));
const admin = vi.hoisted(() => ({ healthOverview: vi.fn(), planNutrients: vi.fn(), viewHealth: vi.fn() }));
const stepUp = vi.hoisted(() => vi.fn());
const download = vi.hoisted(() => vi.fn());
vi.mock('../api/endpoints', () => ({ privacyApi: privacy, adminApi: admin, authApi: { stepUp } }));
vi.mock('../planExport', () => ({ download }));

import { AdminHealthPage, PersonHealth } from './AdminHealth';
import { PrivacyPage, SECTIONS } from './PrivacyPage';
import { CONSENT_TEXT_VERSION, HealthSharing, MyData } from './PrivacySettings';

const show = (element: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{element}</MemoryRouter>
  </QueryClientProvider>,
);
const off = { sharing: false, since: null, textVersion: CONSENT_TEXT_VERSION };
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(() => {
  vi.resetAllMocks();
  privacy.sharing.mockResolvedValue(off);
  privacy.views.mockResolvedValue({ items: [], page: 1, limit: 10, total: 0 });
});
afterEach(cleanup);

describe('sharing health data (ch.130)', () => {
  it('is off, and needs the unticked box to be ticked first', async () => {
    show(<HealthSharing />);
    const box = await screen.findByRole<HTMLInputElement>('checkbox');
    expect(box.checked).toBe(false);
    expect(button('Start sharing').disabled).toBe(true);
    fireEvent.click(box);
    privacy.grant.mockResolvedValue({});
    privacy.sharing.mockResolvedValue({ ...off, sharing: true, since: '2026-12-19T08:00:00Z' });
    fireEvent.click(button('Start sharing'));
    await screen.findByRole('button', { name: 'Stop sharing' });
    expect(privacy.grant).toHaveBeenCalledWith(CONSENT_TEXT_VERSION);
    expect(screen.getByRole('status').textContent).toBe('Administrators can now view your health data.');
  });

  it('stops with one click and starts again from an unticked box', async () => {
    privacy.sharing.mockResolvedValueOnce({ ...off, sharing: true, since: '2026-12-19T08:00:00Z' });
    privacy.withdraw.mockResolvedValue(undefined);
    show(<HealthSharing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop sharing' }));
    expect((await screen.findByRole<HTMLInputElement>('checkbox')).checked).toBe(false);
    expect(privacy.withdraw).toHaveBeenCalledTimes(1);
  });

  it('lists who looked, when and why, also while sharing is off', async () => {
    privacy.views.mockResolvedValue({
      items: [
        { id: 'a', viewedAt: '2026-12-19T08:00:00Z', viewerEmail: 'admin@example.com', reason: 'plan check' },
        { id: 'b', viewedAt: '2026-12-18T08:00:00Z', viewerEmail: null, reason: 'older check' },
      ],
      page: 1, limit: 10, total: 2,
    });
    show(<HealthSharing />);
    const rows = await screen.findAllByTestId('health-view-row');
    expect(rows[0].textContent).toContain('admin@example.com');
    expect(rows[0].textContent).toContain('plan check');
    expect(rows[1].textContent).toContain('Deleted account');
  });
});

it('downloads the data as a JSON file', async () => {
  privacy.exportData.mockResolvedValue({ format: 1, account: { email: 'a@example.com' } });
  show(<MyData />);
  fireEvent.click(button('Download my data'));
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
  const [name, content, type] = download.mock.calls[0];
  expect(name).toMatch(/^my-data-\d{4}-\d{2}-\d{2}\.json$/);
  expect(JSON.parse(content)).toEqual({ format: 1, account: { email: 'a@example.com' } });
  expect(type).toBe('application/json');
});

describe('health overview for administrators (ch.130)', () => {
  const overview = {
    minGroup: 5, profiles: 20,
    bmi: [{ key: 'Underweight', count: null }, { key: 'Normal', count: 10 }, { key: 'Overweight', count: 5 }, { key: 'Obese', count: null }],
    withCondition: 8, withoutCondition: 12, conditions: [{ key: 'gout', count: null }, { key: 'hypertension', count: 6 }],
  };

  it('shows counts and shares, and "Hidden" without a number for small groups', async () => {
    admin.healthOverview.mockResolvedValue(overview);
    admin.planNutrients.mockResolvedValue({ minGroup: 5, accounts: 9, nutrients: [{ nutrient: 'vitaminD', accounts: 8, oftenShort: 6 }] });
    show(<AdminHealthPage />);
    const row = async (name: RegExp) => (await screen.findByRole('row', { name })).textContent;
    expect(await row(/^Normal/)).toBe('Normal (BMI 18.5–24.9)1050%');
    expect(await row(/^Underweight/)).toBe('Underweight (BMI below 18.5)Hidden—');
    expect(await row(/^Gout/)).toBe('GoutHidden—');
    expect(await row(/^Vitamin D/)).toBe('Vitamin D6 of 875%');
  });

  it('keeps the counts when the recommendation service is down', async () => {
    admin.healthOverview.mockResolvedValue(overview);
    admin.planNutrients.mockRejectedValue(new ApiError(503, 'ml_unavailable', 'x'));
    show(<AdminHealthPage />);
    await screen.findByRole('alert');
    expect(screen.getByRole('row', { name: /^High blood pressure/ }).textContent).toContain('30%');
  });

  it('shows nothing but a sentence with too few profiles', async () => {
    admin.healthOverview.mockResolvedValue({ ...overview, profiles: null });
    admin.planNutrients.mockResolvedValue({ minGroup: 5, accounts: null, nutrients: [] });
    show(<AdminHealthPage />);
    await screen.findByText('Fewer than 5 accounts have a health profile, so nothing is shown yet.');
    await screen.findByText('There are not enough meal plans with estimates yet.');
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('one person for administrators (ch.130)', () => {
  const data = {
    viewedAt: '2026-12-19T08:00:00Z',
    health: {
      gender: 'female', age: 30, heightCm: 160, weightKg: 60, bmi: 23.44, bmiCategory: 'Normal', activityLevel: 'light',
      goal: 'maintain', targetDailyCalories: 1800, conditions: ['gout'], potassiumLimitMg: null, updatedAt: '2026-12-19T08:00:00Z',
    },
    excludedIngredients: ['shrimp'],
    plans: [{ startDate: '2026-12-18', days: 3, targetDailyCalories: 1800, daysOnTarget: 2 }],
    shortNutrients: null,
  };

  it('has no button when the person does not share', () => {
    show(<PersonHealth userId="u" shares={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    screen.getByText('This person does not share their health data with administrators.');
  });

  it('asks for a reason and the password, shows the data, and drops it on Hide', async () => {
    admin.viewHealth.mockRejectedValueOnce(new ApiError(403, 'step_up_required', 'x')).mockResolvedValueOnce(data);
    stepUp.mockResolvedValue({});
    show(<PersonHealth userId="u" shares />);
    expect(screen.getByLabelText<HTMLInputElement>('Reason for viewing').required).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason for viewing'), { target: { value: ' plan check ' } });
    fireEvent.click(button('View health data'));
    fireEvent.change(await screen.findByLabelText('Your password'), { target: { value: 'secret' } });
    fireEvent.click(button('Confirm password'));
    await screen.findByText('Gout');
    expect(admin.viewHealth).toHaveBeenLastCalledWith('u', 'plan check');
    screen.getByText('160 cm, 60 kg');
    screen.getByText(/2 of 3 days meet all targets/);
    screen.getByText('Not available: the recommendation service does not answer.');
    fireEvent.click(button('Hide'));
    await waitFor(() => expect(screen.queryByText('Gout')).toBeNull());
  });

  it('says so when the person stopped sharing meanwhile', async () => {
    admin.viewHealth.mockRejectedValue(new ApiError(403, 'health_not_shared', 'x'));
    show(<PersonHealth userId="u" shares />);
    fireEvent.change(screen.getByLabelText('Reason for viewing'), { target: { value: 'plan check' } });
    fireEvent.click(button('View health data'));
    expect((await screen.findByRole('alert')).textContent).toBe('This person does not share their health data with administrators.');
  });
});

it('the privacy page has every section and links to it', () => {
  show(<PrivacyPage />);
  for (const section of SECTIONS) {
    expect(screen.getByRole('link', { name: section.title }).getAttribute('href')).toBe(`#${section.id}`);
    expect(screen.getByRole('heading', { level: 2, name: section.title })).toBeTruthy();
  }
});
