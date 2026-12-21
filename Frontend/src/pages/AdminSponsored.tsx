import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AdminCampaign, CampaignAdvert, AdminSponsor, AdminSponsoredProduct, adminSponsoredApi, AdminSponsoredProductList, SponsoredKind,
  sponsorImageUrl,
} from '../api/endpoints';
import { NUTRIENT_NAMES } from '../healthSummary';
import { num, t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { AdminBack, AdminMoneyNav } from './AdminMoneyNav';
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
/** Ch.142: the Backend refuses more than 512 KB and anything but JPEG, PNG or WebP; the page says so before sending. */
const MAX_IMAGE_BYTES = 512 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Ch.138 (A7): sponsors, products, campaigns and statistics. The system matches products; administrators never pick per person. */
export function AdminSponsoredPage() {
  return (
    <section>
      <AdminBack />
      <PageTitle>{t('Sponsored products')}</PageTitle>
      <AdminMoneyNav />
      <p className="muted">
        {t('The system matches products to each meal plan by fixed rules after the allergy, health-condition and upper-limit checks; administrators never choose a product for a person, and what a sponsor pays never changes the order. Free accounts always see them under meal plans; Premium only on the Offers page.')}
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
      {stats.isPending && <p className="muted" role="status">{t('Loading…')}</p>}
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

/** The audit reason, the same in every form. */
function ReasonField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="wide">
      {t('Reason for the audit log')}
      <input required minLength={3} maxLength={200} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** A button on a card that opens a small form (extra fields + reason), then runs the change behind a step-up. */
function RowAction({ label, onRun, fields, ready = true, testId }: {
  label: string; onRun: (reason: string) => Promise<unknown>; fields?: ReactNode; ready?: boolean; testId?: string;
}) {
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
        <form className="sp-form sp-row-form" onSubmit={submit}>
          {fields}
          <ReasonField value={reason} onChange={setReason} />
          <div className="wide"><ErrorBox error={run.error} /></div>
          <div className="row wide">
            <button type="submit" className="primary" disabled={run.isPending || !ready}>{label}</button>
            <button type="button" className="link" onClick={() => setOpen(false)}>{t('Cancel')}</button>
          </div>
        </form>
      )}
      {stepUp.prompt}
    </>
  );
}

/** The old name of RowAction without fields (turn on/off, stop). */
function ReasonButton(props: { label: string; onRun: (reason: string) => Promise<unknown>; testId?: string }) {
  return <RowAction {...props} />;
}

/** A picture or an empty frame of the same size. */
function Thumb({ imageId, alt }: { imageId: string | null; alt: string }) {
  return imageId
    ? <img className="sp-thumb" src={sponsorImageUrl(imageId)} alt={alt} loading="lazy" />
    : <span className="sp-thumb empty" aria-hidden="true">{t('No picture')}</span>;
}

/** A picture to send: JPEG, PNG or WebP, at most 512 KB, with a preview. */
function ImageField({ file, onChange, label }: { file: File | null; onChange: (file: File | null) => void; label: string }) {
  const [problem, setProblem] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setPreview(null); return undefined; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const pick = (picked: File | undefined) => {
    setProblem('');
    if (!picked) { onChange(null); return; }
    if (!IMAGE_TYPES.includes(picked.type)) { setProblem(t('The picture must be a JPEG, PNG or WebP file.')); onChange(null); return; }
    if (picked.size > MAX_IMAGE_BYTES) { setProblem(t('The picture is larger than 512 KB.')); onChange(null); return; }
    onChange(picked);
  };
  return (
    <div className="wide sp-image-field">
      {preview ? <img className="sp-thumb" src={preview} alt="" /> : <span className="sp-thumb empty" aria-hidden="true">{t('No picture')}</span>}
      <label>
        {label}
        <input type="file" accept={IMAGE_TYPES.join(',')} onChange={(e) => pick(e.target.files?.[0])} />
        <span className="muted small">{t('JPEG, PNG or WebP, at most 512 KB.')}</span>
      </label>
      {problem && <p className="error small" role="alert">{problem}</p>}
    </div>
  );
}

/** A heading with the button that opens the form to add one. */
function SectionHead({ title, addLabel, open, onToggle, children }: {
  title: string; addLabel: string; open: boolean; onToggle: () => void; children?: ReactNode;
}) {
  return (
    <div className="sp-head">
      <h2>{title}</h2>
      <button type="button" className={open ? '' : 'primary'} aria-expanded={open} onClick={onToggle}>
        {open ? t('Close the form') : addLabel}
      </button>
      {children}
    </div>
  );
}

function useSponsors() {
  return useQuery({ queryKey: [...KEY, 'sponsors'], queryFn: adminSponsoredApi.sponsors });
}

function Sponsors() {
  const list = useSponsors();
  const [adding, setAdding] = useState(false);
  return (
    <section className="sp-section">
      <SectionHead title={t('Sponsors')} addLabel={t('New sponsor')} open={adding} onToggle={() => setAdding(!adding)} />
      {adding && <SponsorForm onDone={() => setAdding(false)} />}
      <ErrorBox error={list.error} />
      <ListState pending={list.isPending} empty={list.data?.items.length === 0} text="No sponsor yet." />
      <ul className="sp-list">
        {list.data?.items.map((sponsor) => <SponsorRow key={sponsor.id} sponsor={sponsor} />)}
      </ul>
    </section>
  );
}

/** Ch.145 (UI review): a list says it is loading or empty instead of showing nothing. */
function ListState({ pending, empty, text }: { pending: boolean; empty: boolean; text: string }) {
  if (pending) return <p className="muted" role="status">{t('Loading…')}</p>;
  return empty ? <p className="muted">{t(text)}</p> : null;
}

function SampleMark({ sample }: { sample: boolean }) {
  return sample ? <span className="muted small"> {t('(sample data)')}</span> : null;
}

function OnOff({ on }: { on: boolean }) {
  return <span className={on ? 'pill ok' : 'pill closed'}>{on ? t('On') : t('Off')}</span>;
}

/** Opens in a new tab; "sponsored" tells search engines it is a paid link. */
export function SponsorLink({ url, children }: { url: string; children: ReactNode }) {
  return <a href={url} target="_blank" rel="sponsored noopener noreferrer">{children}</a>;
}

type Texts = Record<string, string>;
/** Text fields as typed: only the changed ones are sent (an empty one clears the value). */
function changedTexts(start: Texts, now: Texts): Texts {
  return Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v.trim()]).filter(([k, v]) => v !== (start[k] ?? '').trim()));
}
/** Text fields to create: empty ones are left out. */
function filledTexts(now: Texts): Texts {
  return Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ''));
}

type FieldSpec = { key: string; label: string; type?: 'text' | 'url' | 'email' | 'tel' | 'number' | 'textarea'; max: number; min?: number; step?: number; wide?: boolean; placeholder?: string };

/** A set of text inputs laid out in the grid of the form. */
function TextFields({ specs, values, onChange }: { specs: FieldSpec[]; values: Texts; onChange: (values: Texts) => void }) {
  return (
    <>
      {specs.map((f) => (
        <label key={f.key} className={f.wide || f.type === 'textarea' ? 'wide' : undefined}>
          {f.label}
          {f.type === 'textarea'
            ? <textarea rows={2} maxLength={f.max} value={values[f.key] ?? ''} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} />
            : (
              <input type={f.type ?? 'text'} maxLength={f.type === 'number' ? undefined : f.max} max={f.type === 'number' ? f.max : undefined}
                min={f.type === 'number' ? f.min ?? 0 : undefined} step={f.type === 'number' ? f.step ?? 1000 : undefined} placeholder={f.placeholder}
                value={values[f.key] ?? ''} onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} />
            )}
        </label>
      ))}
    </>
  );
}

const SPONSOR_PUBLIC: FieldSpec[] = [
  { key: 'websiteUrl', label: 'Website, for readers to learn more', type: 'url', max: 300, placeholder: 'https://' },
  { key: 'description', label: 'Short description (shown to people)', type: 'textarea', max: 300 },
];
const SPONSOR_CONTACT: FieldSpec[] = [
  { key: 'contactName', label: 'Contact person', max: 80 },
  { key: 'contactEmail', label: 'Contact email', type: 'email', max: 254 },
  { key: 'contactPhone', label: 'Contact phone', type: 'tel', max: 20 },
  { key: 'notes', label: 'Notes (contract, terms)', type: 'textarea', max: 500 },
];
const sponsorTexts = (s?: AdminSponsor): Texts => ({
  websiteUrl: s?.websiteUrl ?? '', description: s?.description ?? '', contactName: s?.contactName ?? '',
  contactEmail: s?.contactEmail ?? '', contactPhone: s?.contactPhone ?? '', notes: s?.notes ?? '',
});
const translated = (specs: FieldSpec[]) => specs.map((f) => ({ ...f, label: t(f.label) }));

/** The administrators-only part, as a titled group. */
function ContactGroup({ values, onChange }: { values: Texts; onChange: (values: Texts) => void }) {
  return (
    <fieldset className="wide">
      <legend>{t('Contact at the sponsor (administrators only)')}</legend>
      <div className="sp-form inner"><TextFields specs={translated(SPONSOR_CONTACT)} values={values} onChange={onChange} /></div>
    </fieldset>
  );
}

function SponsorRow({ sponsor }: { sponsor: AdminSponsor }) {
  const start = sponsorTexts(sponsor);
  const [values, setValues] = useState<Texts>({ name: sponsor.name, ...start });
  const contact = [sponsor.contactName, sponsor.contactEmail, sponsor.contactPhone].filter(Boolean).join(', ');
  return (
    <li className="card sp-item" data-sponsor={sponsor.id}>
      <Thumb imageId={sponsor.logoImageId} alt={t('Logo of {name}', { name: sponsor.name })} />
      <div className="sp-body">
        <p className="sp-title">
          <OnOff on={sponsor.active} /> <strong>{sponsor.name}</strong><SampleMark sample={sponsor.sample} />
        </p>
        {sponsor.description && <p className="small">{sponsor.description}</p>}
        <p className="muted small">
          {t('{n} products', { n: num(sponsor.products) })}
          {'; '}
          {sponsor.websiteUrl ? <SponsorLink url={sponsor.websiteUrl}>{sponsor.websiteUrl}</SponsorLink> : t('No website yet')}
        </p>
        {contact && <p className="muted small" data-contact>{t('Contact: {contact}', { contact })}</p>}
        {sponsor.notes && <p className="muted small">{t('Notes: {notes}', { notes: sponsor.notes })}</p>}
        <div className="row">
          <ReasonButton label={sponsor.active ? t('Turn off') : t('Turn on')}
            onRun={(reason) => adminSponsoredApi.updateSponsor(sponsor.id, { active: !sponsor.active, reason })} />
          <RowAction label={t('Edit')} testId="edit"
            onRun={(reason) => adminSponsoredApi.updateSponsor(sponsor.id, {
              ...changedTexts({ name: sponsor.name, ...start }, values), reason,
            })}
            fields={(
              <>
                <label>{t('Name')}<input required minLength={2} maxLength={80} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} /></label>
                <TextFields specs={translated(SPONSOR_PUBLIC)} values={values} onChange={setValues} />
                <ContactGroup values={values} onChange={setValues} />
              </>
            )} />
          <ImageAction label={t('Change logo')}
            onRun={(file, reason) => adminSponsoredApi.setSponsorLogo(sponsor.id, file, reason)} />
        </div>
      </div>
    </li>
  );
}

function SponsorForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [values, setValues] = useState<Texts>(sponsorTexts());
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const { mutation: create, imageError, prompt } = useCreateWithImage(
    () => adminSponsoredApi.createSponsor({ name: name.trim(), reason: reason.trim(), ...filledTexts(values) }),
    adminSponsoredApi.setSponsorLogo, file, reason.trim(), (imageFailed) => {
      setName(''); setValues(sponsorTexts()); setReason(''); setFile(null);
      if (!imageFailed) onDone();
    },
  );
  const submit = (event: FormEvent) => { event.preventDefault(); create.mutate(); };
  return (
    <>
      <form className="card sp-form" onSubmit={submit} data-sponsor-form>
        <h3 className="wide">{t('New sponsor')}</h3>
        <label>{t('Name')}<input required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <TextFields specs={translated(SPONSOR_PUBLIC)} values={values} onChange={setValues} />
        <ImageField file={file} onChange={setFile} label={t('Logo (optional)')} />
        <ContactGroup values={values} onChange={setValues} />
        <ReasonField value={reason} onChange={setReason} />
        <div className="wide">
          <ErrorBox error={create.error} />
          {imageError ? <><p className="small">{t('The sponsor was added, but its logo was not; use Change logo on its card.')}</p><ErrorBox error={imageError} /></> : null}
        </div>
        <div className="row wide"><button type="submit" className="primary" disabled={create.isPending}>{t('Add sponsor')}</button></div>
      </form>
      {prompt}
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
  const [adding, setAdding] = useState(false);
  return (
    <section className="sp-section">
      <SectionHead title={t('Products')} addLabel={t('New product')} open={adding} onToggle={() => setAdding(!adding)} />
      <p className="muted small">
        {t('A food takes the amounts of a USDA side food; a supplement states its amounts per dose. Vitamin K supplements are not accepted: the app does not ask about medicines such as warfarin.')}
      </p>
      {adding && list.data && <ProductForm options={list.data} onDone={() => setAdding(false)} />}
      <ErrorBox error={list.error} />
      <ListState pending={list.isPending} empty={list.data?.items.length === 0} text="No product yet." />
      <ul className="sp-list">
        {list.data?.items.map((product) => <ProductRow key={product.id} product={product} />)}
      </ul>
    </section>
  );
}

/** "Change picture" on a card. */
function ImageAction({ onRun, label }: { onRun: (file: File, reason: string) => Promise<unknown>; label?: string }) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <RowAction label={label ?? t('Change picture')} testId="picture" ready={file !== null}
      onRun={(reason) => onRun(file as File, reason)}
      fields={<ImageField file={file} onChange={setFile} label={t('Picture')} />} />
  );
}

const PRODUCT_PUBLIC: FieldSpec[] = [
  { key: 'description', label: 'Description (shown to people)', type: 'textarea', max: 300 },
  { key: 'productUrl', label: 'Product page at the sponsor', type: 'url', max: 300, placeholder: 'https://' },
  { key: 'priceVnd', label: 'Reference price (VND, optional)', type: 'number', max: 100_000_000 },
];
const productTexts = (p?: AdminSponsoredProduct): Texts => ({
  description: p?.description ?? '', productUrl: p?.productUrl ?? '', priceVnd: p?.priceVnd == null ? '' : String(p.priceVnd),
});
/** priceVnd is a number (null clears); the rest are text. */
function productInput(texts: Texts) {
  const { priceVnd, ...rest } = texts;
  return priceVnd === undefined ? rest : { ...rest, priceVnd: priceVnd === '' ? null : Number(priceVnd) };
}

function ProductRow({ product }: { product: AdminSponsoredProduct }) {
  const start = { name: product.name, ...productTexts(product) };
  const [values, setValues] = useState<Texts>(start);
  return (
    <li className="card sp-item" data-sponsored-product-row={product.id}>
      <Thumb imageId={product.imageId} alt={product.name} />
      <div className="sp-body">
        <p className="sp-title">
          <OnOff on={product.active} /> <strong>{product.name}</strong>
          <SampleMark sample={product.sample} />
        </p>
        <p className="muted small">{product.sponsorName}, {t(KIND_TEXT[product.kind])}</p>
        <p className="muted small" data-amounts>{product.portion}: {amountsText(product.amounts)}</p>
        {product.description && <p className="small">{product.description}</p>}
        {(product.priceVnd !== null || product.productUrl) && (
          <p className="muted small">
            {product.priceVnd !== null && t('Reference price {amount}', { amount: vnd(product.priceVnd) })}
            {product.priceVnd !== null && product.productUrl && '; '}
            {product.productUrl && <SponsorLink url={product.productUrl}>{t('Product page')}</SponsorLink>}
          </p>
        )}
        <div className="row">
          <ReasonButton label={product.active ? t('Turn off') : t('Turn on')}
            onRun={(reason) => adminSponsoredApi.updateProduct(product.id, { active: !product.active, reason })} />
          <RowAction label={t('Edit')} testId="edit"
            onRun={(reason) => adminSponsoredApi.updateProduct(product.id, { ...productInput(changedTexts(start, values)), reason })}
            fields={(
              <>
                <label className="wide">{t('Name')}<input required minLength={2} maxLength={120} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} /></label>
                <TextFields specs={translated(PRODUCT_PUBLIC)} values={values} onChange={setValues} />
              </>
            )} />
          <ImageAction onRun={(file, reason) => adminSponsoredApi.setProductImage(product.id, file, reason)} />
        </div>
      </div>
    </li>
  );
}

/** Adds the record, then its picture (two requests, both behind the step-up). */
function useCreateWithImage<T extends { createdId?: string }>(
  create: () => Promise<T>, upload: (id: string, file: File, reason: string) => Promise<unknown>, file: File | null, reason: string,
  onDone: (imageFailed: boolean) => void,
) {
  const stepUp = useStepUp();
  const queryClient = useQueryClient();
  const [imageError, setImageError] = useState<unknown>(null);
  const mutation = useMutation({
    mutationFn: async () => {
      setImageError(null);
      const created = await stepUp.run(create);
      let imageFailed = false;
      if (file && created.createdId) {
        const id = created.createdId;
        // The record exists already: a failed upload is reported, not retried as a new record.
        await stepUp.run(() => upload(id, file, reason)).catch((error: unknown) => { imageFailed = true; setImageError(error); });
      }
      return imageFailed;
    },
    onSuccess: (imageFailed) => { void queryClient.invalidateQueries({ queryKey: KEY }); onDone(imageFailed); },
  });
  return { mutation, imageError, prompt: stepUp.prompt };
}

function ProductForm({ options, onDone }: { options: AdminSponsoredProductList; onDone: () => void }) {
  const sponsors = useSponsors();
  const empty = { sponsorId: '', name: '', kind: 'food' as SponsoredKind, sideFoodKey: '', portion: '1 tablet', words: '', reason: '' };
  const [form, setForm] = useState(empty);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [dietary, setDietary] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [texts, setTexts] = useState<Texts>(productTexts());
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const reset = () => { setForm(empty); setAmounts({}); setDietary([]); setFile(null); setTexts(productTexts()); };
  const { mutation: create, imageError, prompt } = useCreateWithImage(
    () => adminSponsoredApi.createProduct({
      sponsorId: form.sponsorId, name: form.name.trim(), kind: form.kind, reason: form.reason.trim(),
      ...(productInput(filledTexts(texts)) as { description?: string; productUrl?: string; priceVnd?: number }),
      ...(form.kind === 'food'
        ? { sideFoodKey: form.sideFoodKey }
        : {
          portion: form.portion.trim(), dietary,
          words: form.words.split(',').map((w) => w.trim()).filter(Boolean),
          amounts: Object.fromEntries(Object.entries(amounts).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])),
        }),
    }),
    adminSponsoredApi.setProductImage, file, form.reason.trim(), (imageFailed) => { reset(); if (!imageFailed) onDone(); },
  );
  const submit = (event: FormEvent) => { event.preventDefault(); create.mutate(); };
  return (
    <>
      <form className="card sp-form" onSubmit={submit} data-product-form>
        <h3 className="wide">{t('New product')}</h3>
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
            <fieldset className="wide">
              <legend>{t('Amounts per dose (empty: none)')}</legend>
              <div className="sp-amounts">
                {options.supplementNutrients.map((n) => (
                  <label key={n}>
                    {t(NUTRIENT_NAMES[n] ?? n)}
                    <input type="number" min={0} max={5000} step="any" value={amounts[n] ?? ''}
                      onChange={(e) => setAmounts({ ...amounts, [n]: e.target.value })} />
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="wide">
              <legend>{t('Suitable for')}</legend>
              <div className="sp-checks">
                {Object.keys(DIETARY_TEXT).map((flag) => (
                  <label key={flag} className="inline">
                    <input type="checkbox" checked={dietary.includes(flag)}
                      onChange={(e) => setDietary(e.target.checked ? [...dietary, flag] : dietary.filter((f) => f !== flag))} />{' '}
                    {t(DIETARY_TEXT[flag])}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="wide">
              {t('Ingredients, separated by commas (matched against excluded ingredients)')}
              <input maxLength={600} value={form.words} onChange={set('words')} />
            </label>
          </>
        )}
        <TextFields specs={translated(PRODUCT_PUBLIC)} values={texts} onChange={setTexts} />
        <ImageField file={file} onChange={setFile} label={t('Product picture (optional)')} />
        <ReasonField value={form.reason} onChange={(reason) => setForm({ ...form, reason })} />
        <div className="wide">
          <ErrorBox error={create.error} />
          {imageError ? <><p className="small">{t('The product was added, but its picture was not; use Change picture on its card.')}</p><ErrorBox error={imageError} /></> : null}
        </div>
        <div className="row wide"><button type="submit" className="primary" disabled={create.isPending}>{t('Add product')}</button></div>
      </form>
      {prompt}
    </>
  );
}

function Campaigns() {
  const list = useQuery({ queryKey: [...KEY, 'campaigns'], queryFn: adminSponsoredApi.campaigns });
  const [adding, setAdding] = useState(false);
  return (
    <section className="sp-section">
      <SectionHead title={t('Campaigns')} addLabel={t('New campaign')} open={adding} onToggle={() => setAdding(!adding)} />
      <p className="muted small">{t('A product is suggested only while one of its campaigns runs and its sponsor and the product are on.')}</p>
      {adding && <CampaignForm onDone={() => setAdding(false)} />}
      <ErrorBox error={list.error} />
      <ListState pending={list.isPending} empty={list.data?.items.length === 0} text="No campaign yet." />
      <ul className="sp-list">
        {list.data?.items.map((campaign) => <CampaignRow key={campaign.id} campaign={campaign} />)}
      </ul>
    </section>
  );
}

const CAMPAIGN_ADVERT: FieldSpec[] = [
  { key: 'headline', label: 'Headline (shown to people)', max: 100, wide: true },
  { key: 'body', label: 'Advert text', type: 'textarea', max: 300 },
  { key: 'couponCode', label: 'Coupon code (optional)', max: 30, placeholder: 'MILK10' },
  { key: 'couponText', label: 'What the coupon gives', max: 120 },
  { key: 'couponPercent', label: 'Percent off with this coupon', type: 'number', min: 1, max: 90, step: 1, wide: true },
  // Ch.164: only accounts with the 12-month plan receive this one.
  { key: 'yearCouponCode', label: 'Deeper code for the 12-month plan (optional)', max: 30, placeholder: 'MILKYEAR20' },
  { key: 'yearCouponText', label: 'What the deeper code gives', max: 120 },
  { key: 'yearCouponPercent', label: 'Percent off with the deeper code', type: 'number', min: 1, max: 90, step: 1, wide: true },
];
const campaignTexts = (c?: AdminCampaign): Texts => ({
  headline: c?.headline ?? '', body: c?.body ?? '', couponCode: c?.couponCode ?? '', couponText: c?.couponText ?? '',
  couponPercent: c?.couponPercent?.toString() ?? '', yearCouponCode: c?.yearCouponCode ?? '', yearCouponText: c?.yearCouponText ?? '',
  yearCouponPercent: c?.yearCouponPercent?.toString() ?? '',
});
/** Ch.165: a plain "20% off" (or an empty text) follows the percentage; a text the administrator wrote stays. */
function followPercent(before: Texts, after: Texts): Texts {
  const next = { ...after };
  for (const [percent, text] of [['couponPercent', 'couponText'], ['yearCouponPercent', 'yearCouponText']]) {
    if (after[percent] !== before[percent] && after[percent] && /^(\d+ ?% off)?$/i.test(after[text].trim())) {
      next[text] = `${after[percent]}% off`;
    }
  }
  return next;
}
/** The API takes percentages as numbers; an emptied one is null. */
function campaignInput(texts: Texts): CampaignAdvert {
  const { couponPercent, yearCouponPercent, ...rest } = texts;
  const percent = (value: string) => (value === '' ? null : Number(value));
  return {
    ...rest,
    ...(couponPercent !== undefined && { couponPercent: percent(couponPercent) }),
    ...(yearCouponPercent !== undefined && { yearCouponPercent: percent(yearCouponPercent) }),
  };
}

function CampaignRow({ campaign }: { campaign: AdminCampaign }) {
  const start = { name: campaign.name, ...campaignTexts(campaign) };
  const [values, setValues] = useState<Texts>(start);
  return (
    <li className="card sp-item" data-campaign={campaign.id}>
      <Thumb imageId={campaign.imageId} alt={campaign.name} />
      <div className="sp-body">
        <p className="sp-title">
          <span className={campaign.state === 'running' ? 'pill ok' : 'pill closed'}>{t(CAMPAIGN_STATE_TEXT[campaign.state])}</span>{' '}
          <strong>{campaign.name}</strong>
        </p>
        <p className="muted small">{campaign.sponsorName}</p>
        <p className="muted small">
          {t('{from} to {to}; {n} products; {rate} per click (estimate).', {
            from: campaign.startsOn, to: campaign.endsOn, n: num(campaign.productIds.length), rate: vnd(campaign.clickRateVnd),
          })}
        </p>
        {campaign.headline && <p className="small"><strong>{campaign.headline}</strong></p>}
        {campaign.body && <p className="small">{campaign.body}</p>}
        {campaign.couponCode && (
          <p className="small" data-coupon>{t('Coupon {code}: {text}', { code: campaign.couponCode, text: campaign.couponText ?? '' })}</p>
        )}
        {campaign.yearCouponCode && (
          <p className="small" data-year-coupon>
            {t('12-month plan only, {code}: {text}', { code: campaign.yearCouponCode, text: campaign.yearCouponText ?? '' })}
          </p>
        )}
        <div className="row">
          <RowAction label={t('Edit')} testId="edit"
            onRun={(reason) => adminSponsoredApi.updateCampaign(campaign.id, { ...campaignInput(changedTexts(start, values)), reason })}
            fields={(
              <>
                <label className="wide">{t('Name')}<input required minLength={2} maxLength={80} value={values.name} onChange={(e) => setValues({ ...values, name: e.target.value })} /></label>
                <TextFields specs={translated(CAMPAIGN_ADVERT)} values={values} onChange={(next) => setValues(followPercent(values, next))} />
                <p className="muted small wide">{t('The Offers page, the price cards and the Account page use the new percentage the next time they load.')}</p>
              </>
            )} />
          {campaign.state !== 'disabled' && campaign.state !== 'ended' && (
            <ReasonButton label={t('Stop campaign')} onRun={(reason) => adminSponsoredApi.disableCampaign(campaign.id, reason)} />
          )}
          <ImageAction onRun={(file, reason) => adminSponsoredApi.setCampaignImage(campaign.id, file, reason)} />
        </div>
      </div>
    </li>
  );
}

function CampaignForm({ onDone }: { onDone: () => void }) {
  const sponsors = useSponsors();
  const products = useQuery({ queryKey: [...KEY, 'products'], queryFn: adminSponsoredApi.products });
  const empty = { sponsorId: '', name: '', startsOn: '', endsOn: '', clickRateVnd: '0', reason: '' };
  const [form, setForm] = useState(empty);
  const [picked, setPicked] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [texts, setTexts] = useState<Texts>(campaignTexts());
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const own = products.data?.items.filter((p) => p.sponsorId === form.sponsorId) ?? [];
  const { mutation: create, imageError, prompt } = useCreateWithImage(
    () => adminSponsoredApi.createCampaign({
      sponsorId: form.sponsorId, name: form.name.trim(), startsOn: form.startsOn, endsOn: form.endsOn,
      clickRateVnd: Number(form.clickRateVnd), productIds: picked, reason: form.reason.trim(), ...campaignInput(filledTexts(texts)),
    }),
    adminSponsoredApi.setCampaignImage, file, form.reason.trim(), (imageFailed) => {
      setForm(empty); setPicked([]); setFile(null); setTexts(campaignTexts());
      if (!imageFailed) onDone();
    },
  );
  const submit = (event: FormEvent) => { event.preventDefault(); create.mutate(); };
  return (
    <>
      <form className="card sp-form" onSubmit={submit} data-campaign-form>
        <h3 className="wide">{t('New campaign')}</h3>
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
        {form.sponsorId && (
          <fieldset className="wide">
            <legend>{t('Products')}</legend>
            {own.length === 0 && <p className="muted small">{t('This sponsor has no product yet.')}</p>}
            <div className="sp-checks">
              {own.map((p) => (
                <label key={p.id} className="inline">
                  <input type="checkbox" checked={picked.includes(p.id)}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))} />{' '}
                  {p.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset className="wide">
          <legend>{t('Advert')}</legend>
          <div className="sp-form inner"><TextFields specs={translated(CAMPAIGN_ADVERT)} values={texts} onChange={(next) => setTexts(followPercent(texts, next))} /></div>
          <p className="muted small">{t('The coupon is valid from the first to the last day of the campaign; its code and text go together.')}</p>
          <p className="muted small">{t('The 12-month code needs its text and a higher percentage than the ordinary coupon. Coupons never change which products are shown or their order.')}</p>
        </fieldset>
        <ImageField file={file} onChange={setFile} label={t('Campaign picture (optional, shown when a product has none)')} />
        <ReasonField value={form.reason} onChange={(reason) => setForm({ ...form, reason })} />
        <div className="wide">
          <ErrorBox error={create.error} />
          {imageError ? <><p className="small">{t('The campaign was added, but its picture was not; use Change picture on its card.')}</p><ErrorBox error={imageError} /></> : null}
        </div>
        <div className="row wide"><button type="submit" className="primary" disabled={create.isPending || picked.length === 0}>{t('Add campaign')}</button></div>
      </form>
      {prompt}
    </>
  );
}
