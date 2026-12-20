import { FormEvent, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  AdminCampaign, AdminSponsor, AdminSponsoredProduct, adminSponsoredApi, AdminSponsoredProductList, SponsoredKind,
} from '../api/endpoints';
import { NUTRIENT_NAMES } from '../healthSummary';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { vnd } from '../premium';
import { useStepUp } from '../stepUp';
import { ErrorBox } from '../ui';

const KEY = ['admin', 'sponsored'] as const;
const CAMPAIGN_STATE_TEXT = { scheduled: 'Scheduled', running: 'Running', ended: 'Ended', disabled: 'Stopped' } as const;
const KIND_TEXT: Record<SponsoredKind, string> = { food: 'Food', supplement: 'Supplement' };
const DIETARY_TEXT: Record<string, string> = {
  vegetarian: 'Vegetarian', vegan: 'Vegan', gluten_free: 'Gluten-free', dairy_free: 'Dairy-free', nut_free: 'Nut-free',
};
const STATS_DAYS = [7, 30, 90, 365] as const;

/** Ch.138 (A7): sponsors, products, campaigns and statistics. The system matches products; administrators never pick per person. */
export function AdminSponsoredPage() {
  return (
    <section>
      <p className="back"><Link to="/admin">{t('Admin')}</Link></p>
      <PageTitle>{t('Sponsored products')}</PageTitle>
      <p className="muted">
        {t('The system matches products to each meal plan by fixed rules after the allergy, health-condition and upper-limit checks; administrators never choose a product for a person, and what a sponsor pays never changes the order. Free accounts see them only when turned on; Premium only on the Offers page.')}
      </p>
      <StatsPanel />
      <Sponsors />
      <Products />
      <Campaigns />
    </section>
  );
}

function StatsPanel() {
  const [days, setDays] = useState<number>(30);
  const stats = useQuery({ queryKey: [...KEY, 'stats', days], queryFn: () => adminSponsoredApi.stats(days), placeholderData: keepPreviousData });
  const data = stats.data;
  return (
    <>
      <h2>{t('Views and clicks')}</h2>
      <label className="inline">
        {t('Period')}{' '}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {STATS_DAYS.map((n) => <option key={n} value={n}>{t('Last {n} days', { n: num(n) })}</option>)}
        </select>
      </label>
      <ErrorBox error={stats.error} />
      {data && (
        <div className="card" data-sponsor-stats>
          <p>
            {t('{views} views, {clicks} clicks, estimated commission {amount}.', {
              views: num(data.views), clicks: num(data.clicks), amount: vnd(data.estimatedCommissionVnd),
            })}
          </p>
          <p className="muted small">
            {t('From {from} to {to}. Counts only: nothing links them to a person. The commission is clicks times the rate of the campaign; no money moves.', { from: data.from, to: data.to })}
          </p>
          <table className="table small">
            <thead>
              <tr>
                <th scope="col">{t('Campaign')}</th><th scope="col">{t('Free: views / clicks')}</th>
                <th scope="col">{t('Premium: views / clicks')}</th><th scope="col">{t('Estimated commission')}</th>
              </tr>
            </thead>
            <tbody>
              {data.campaigns.map((c) => (
                <tr key={c.campaignId}>
                  <td>{c.campaignName} <span className="muted">({c.sponsorName})</span></td>
                  <td>{num(c.free.views)} / {num(c.free.clicks)}</td>
                  <td>{num(c.premium.views)} / {num(c.premium.clicks)}</td>
                  <td>{vnd(c.estimatedCommissionVnd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** A button that asks for the audit reason, then runs the change behind a step-up. */
function ReasonButton({ label, onRun, testId }: { label: string; onRun: (reason: string) => Promise<unknown>; testId?: string }) {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const run = useMutation({
    mutationFn: () => stepUp.run(() => onRun(reason.trim())),
    onSuccess: () => { setOpen(false); setReason(''); void queryClient.invalidateQueries({ queryKey: KEY }); },
  });
  const submit = (event: FormEvent) => { event.preventDefault(); run.mutate(); };
  return (
    <>
      {!open && <button type="button" data-action={testId} onClick={() => setOpen(true)}>{label}</button>}
      {open && (
        <form className="report-form" onSubmit={submit}>
          <label>
            {t('Reason for the audit log')}
            <input required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <ErrorBox error={run.error} />
          <div className="row">
            <button type="submit" className="primary" disabled={run.isPending}>{label}</button>
            <button type="button" className="link" onClick={() => setOpen(false)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
      {stepUp.prompt}
    </>
  );
}

function useSponsors() {
  return useQuery({ queryKey: [...KEY, 'sponsors'], queryFn: adminSponsoredApi.sponsors });
}

function Sponsors() {
  const list = useSponsors();
  return (
    <>
      <h2>{t('Sponsors')}</h2>
      <ErrorBox error={list.error} />
      <ul className="report-list">
        {list.data?.items.map((sponsor) => <SponsorRow key={sponsor.id} sponsor={sponsor} />)}
      </ul>
      <SponsorForm />
    </>
  );
}

function SampleMark({ sample }: { sample: boolean }) {
  return sample ? <span className="muted small"> {t('(sample data)')}</span> : null;
}

function SponsorRow({ sponsor }: { sponsor: AdminSponsor }) {
  return (
    <li className="card" data-sponsor={sponsor.id}>
      <p>
        <span className={sponsor.active ? 'pill ok' : 'pill closed'}>{sponsor.active ? t('On') : t('Off')}</span>{' '}
        <strong>{sponsor.name}</strong><SampleMark sample={sponsor.sample} />{' '}
        <span className="muted small">{t('{n} products', { n: num(sponsor.products) })}</span>
      </p>
      <div className="row">
        <ReasonButton label={sponsor.active ? t('Turn off') : t('Turn on')}
          onRun={(reason) => adminSponsoredApi.updateSponsor(sponsor.id, { active: !sponsor.active, reason })} />
      </div>
    </li>
  );
}

function SponsorForm() {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const create = useMutation({
    mutationFn: () => stepUp.run(() => adminSponsoredApi.createSponsor({ name: name.trim(), reason: reason.trim() })),
    onSuccess: () => { setName(''); setReason(''); void queryClient.invalidateQueries({ queryKey: KEY }); },
  });
  const submit = (event: FormEvent) => { event.preventDefault(); create.mutate(); };
  return (
    <>
      <form className="card report-form" onSubmit={submit} data-sponsor-form>
        <h3>{t('New sponsor')}</h3>
        <label>{t('Name')}<input required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>{t('Reason for the audit log')}<input required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <ErrorBox error={create.error} />
        <div className="row"><button type="submit" className="primary" disabled={create.isPending}>{t('Add sponsor')}</button></div>
      </form>
      {stepUp.prompt}
    </>
  );
}

function amountsText(amounts: Record<string, number>, max = 4): string {
  return Object.entries(amounts)
    .sort((a, b) => b[1] - a[1]).slice(0, max)
    .map(([key, value]) => `${t(NUTRIENT_NAMES[key] ?? key)} ${num(Math.round(value * 10) / 10)}`).join(', ');
}

function Products() {
  const list = useQuery({ queryKey: [...KEY, 'products'], queryFn: adminSponsoredApi.products });
  return (
    <>
      <h2>{t('Products')}</h2>
      <p className="muted small">
        {t('A food takes the amounts of a USDA side food; a supplement states its amounts per dose. Vitamin K supplements are not accepted: the app does not ask about medicines such as warfarin.')}
      </p>
      <ErrorBox error={list.error} />
      <ul className="report-list">
        {list.data?.items.map((product) => <ProductRow key={product.id} product={product} />)}
      </ul>
      {list.data && <ProductForm options={list.data} />}
    </>
  );
}

function ProductRow({ product }: { product: AdminSponsoredProduct }) {
  return (
    <li className="card" data-sponsored-product-row={product.id}>
      <p>
        <span className={product.active ? 'pill ok' : 'pill closed'}>{product.active ? t('On') : t('Off')}</span>{' '}
        <strong>{product.name}</strong> <span className="muted small">({product.sponsorName}, {t(KIND_TEXT[product.kind])})</span>
        <SampleMark sample={product.sample} />
      </p>
      <p className="muted small">{product.portion}: {amountsText(product.amounts)}</p>
      <div className="row">
        <ReasonButton label={product.active ? t('Turn off') : t('Turn on')}
          onRun={(reason) => adminSponsoredApi.updateProduct(product.id, { active: !product.active, reason })} />
      </div>
    </li>
  );
}

function ProductForm({ options }: { options: AdminSponsoredProductList }) {
  const sponsors = useSponsors();
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const empty = { sponsorId: '', name: '', kind: 'food' as SponsoredKind, sideFoodKey: '', portion: '1 tablet', words: '', reason: '' };
  const [form, setForm] = useState(empty);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [dietary, setDietary] = useState<string[]>([]);
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const create = useMutation({
    mutationFn: () => stepUp.run(() => adminSponsoredApi.createProduct({
      sponsorId: form.sponsorId, name: form.name.trim(), kind: form.kind, reason: form.reason.trim(),
      ...(form.kind === 'food'
        ? { sideFoodKey: form.sideFoodKey }
        : {
          portion: form.portion.trim(), dietary,
          words: form.words.split(',').map((w) => w.trim()).filter(Boolean),
          amounts: Object.fromEntries(Object.entries(amounts).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])),
        }),
    })),
    onSuccess: () => { setForm(empty); setAmounts({}); setDietary([]); void queryClient.invalidateQueries({ queryKey: KEY }); },
  });
  const submit = (event: FormEvent) => { event.preventDefault(); create.mutate(); };
  return (
    <>
      <form className="card report-form" onSubmit={submit} data-product-form>
        <h3>{t('New product')}</h3>
        <div className="row">
          <label>
            {t('Sponsor')}
            <select required value={form.sponsorId} onChange={set('sponsorId')}>
              <option value="">{t('Choose…')}</option>
              {sponsors.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label>{t('Name')}<input required minLength={2} maxLength={120} value={form.name} onChange={set('name')} /></label>
          <label>
            {t('Kind')}
            <select value={form.kind} onChange={set('kind')}>
              <option value="food">{t('Food')}</option>
              <option value="supplement">{t('Supplement')}</option>
            </select>
          </label>
        </div>
        {form.kind === 'food' && (
          <label>
            {t('USDA side food it is (its amounts are used)')}
            <select required value={form.sideFoodKey} onChange={set('sideFoodKey')}>
              <option value="">{t('Choose…')}</option>
              {options.sideFoods.map((f) => <option key={f.key} value={f.key}>{f.name} ({f.portion})</option>)}
            </select>
          </label>
        )}
        {form.kind === 'supplement' && (
          <>
            <label>{t('One dose')}<input required maxLength={60} value={form.portion} onChange={set('portion')} /></label>
            <fieldset>
              <legend>{t('Amounts per dose (empty: none)')}</legend>
              <div className="row">
                {options.supplementNutrients.map((n) => (
                  <label key={n}>
                    {t(NUTRIENT_NAMES[n] ?? n)}
                    <input type="number" min={0} max={5000} step="any" value={amounts[n] ?? ''}
                      onChange={(e) => setAmounts({ ...amounts, [n]: e.target.value })} />
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>{t('Suitable for')}</legend>
              {Object.keys(DIETARY_TEXT).map((flag) => (
                <label key={flag} className="inline">
                  <input type="checkbox" checked={dietary.includes(flag)}
                    onChange={(e) => setDietary(e.target.checked ? [...dietary, flag] : dietary.filter((f) => f !== flag))} />{' '}
                  {t(DIETARY_TEXT[flag])}
                </label>
              ))}
            </fieldset>
            <label>{t('Ingredients, separated by commas (matched against excluded ingredients)')}<input maxLength={600} value={form.words} onChange={set('words')} /></label>
          </>
        )}
        <label>{t('Reason for the audit log')}<input required minLength={3} maxLength={200} value={form.reason} onChange={set('reason')} /></label>
        <ErrorBox error={create.error} />
        <div className="row"><button type="submit" className="primary" disabled={create.isPending}>{t('Add product')}</button></div>
      </form>
      {stepUp.prompt}
    </>
  );
}

function Campaigns() {
  const list = useQuery({ queryKey: [...KEY, 'campaigns'], queryFn: adminSponsoredApi.campaigns });
  return (
    <>
      <h2>{t('Campaigns')}</h2>
      <p className="muted small">{t('A product is suggested only while one of its campaigns runs and its sponsor and the product are on.')}</p>
      <ErrorBox error={list.error} />
      <ul className="report-list">
        {list.data?.items.map((campaign) => <CampaignRow key={campaign.id} campaign={campaign} />)}
      </ul>
      <CampaignForm />
    </>
  );
}

function CampaignRow({ campaign }: { campaign: AdminCampaign }) {
  return (
    <li className="card" data-campaign={campaign.id}>
      <p>
        <span className={campaign.state === 'running' ? 'pill ok' : 'pill closed'}>{t(CAMPAIGN_STATE_TEXT[campaign.state])}</span>{' '}
        <strong>{campaign.name}</strong> <span className="muted small">({campaign.sponsorName})</span>
      </p>
      <p className="muted small">
        {t('{from} to {to}; {n} products; {rate} per click (estimate).', {
          from: campaign.startsOn, to: campaign.endsOn, n: num(campaign.productIds.length), rate: vnd(campaign.clickRateVnd),
        })}
      </p>
      {campaign.state !== 'disabled' && campaign.state !== 'ended' && (
        <div className="row">
          <ReasonButton label={t('Stop campaign')} onRun={(reason) => adminSponsoredApi.disableCampaign(campaign.id, reason)} />
        </div>
      )}
    </li>
  );
}

function CampaignForm() {
  const sponsors = useSponsors();
  const products = useQuery({ queryKey: [...KEY, 'products'], queryFn: adminSponsoredApi.products });
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const empty = { sponsorId: '', name: '', startsOn: '', endsOn: '', clickRateVnd: '0', reason: '' };
  const [form, setForm] = useState(empty);
  const [picked, setPicked] = useState<string[]>([]);
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const own = products.data?.items.filter((p) => p.sponsorId === form.sponsorId) ?? [];
  const create = useMutation({
    mutationFn: () => stepUp.run(() => adminSponsoredApi.createCampaign({
      sponsorId: form.sponsorId, name: form.name.trim(), startsOn: form.startsOn, endsOn: form.endsOn,
      clickRateVnd: Number(form.clickRateVnd), productIds: picked, reason: form.reason.trim(),
    })),
    onSuccess: () => { setForm(empty); setPicked([]); void queryClient.invalidateQueries({ queryKey: KEY }); },
  });
  const submit = (event: FormEvent) => { event.preventDefault(); create.mutate(); };
  return (
    <>
      <form className="card report-form" onSubmit={submit} data-campaign-form>
        <h3>{t('New campaign')}</h3>
        <div className="row">
          <label>
            {t('Sponsor')}
            <select required value={form.sponsorId} onChange={(e) => { setPicked([]); set('sponsorId')(e); }}>
              <option value="">{t('Choose…')}</option>
              {sponsors.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label>{t('Name')}<input required minLength={2} maxLength={80} value={form.name} onChange={set('name')} /></label>
          <label>{t('First day')}<input type="date" required value={form.startsOn} onChange={set('startsOn')} /></label>
          <label>{t('Last day')}<input type="date" required min={form.startsOn || undefined} value={form.endsOn} onChange={set('endsOn')} /></label>
          <label>
            {t('Estimated commission per click (VND)')}
            <input type="number" required min={0} max={100000} step={100} value={form.clickRateVnd} onChange={set('clickRateVnd')} />
          </label>
        </div>
        {form.sponsorId && (
          <fieldset>
            <legend>{t('Products')}</legend>
            {own.length === 0 && <p className="muted small">{t('This sponsor has no product yet.')}</p>}
            {own.map((p) => (
              <label key={p.id} className="inline">
                <input type="checkbox" checked={picked.includes(p.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))} />{' '}
                {p.name}
              </label>
            ))}
          </fieldset>
        )}
        <label>{t('Reason for the audit log')}<input required minLength={3} maxLength={200} value={form.reason} onChange={set('reason')} /></label>
        <ErrorBox error={create.error} />
        <div className="row"><button type="submit" className="primary" disabled={create.isPending || picked.length === 0}>{t('Add campaign')}</button></div>
      </form>
      {stepUp.prompt}
    </>
  );
}
