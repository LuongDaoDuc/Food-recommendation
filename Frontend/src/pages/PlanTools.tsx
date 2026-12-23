/**
 * Ch.124, ch.125 (accounts): what can be done with a whole plan: name and note,
 * keep some dishes and rebuild the rest, use it again with a new date. One panel
 * is open at a time, so the page never shows two forms.
 */
import { FormEvent, ReactNode, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { mealPlanApi, MealPlan, MySubscription, profileApi, RebuiltMealPlan, ReplacedDish, ReusedMealPlan } from '../api/endpoints';
import { DoctorConsent, DoctorWarning, useDoctorGate } from '../conditions';
import { num, t } from '../i18n';
import { SUBSCRIPTION_KEY } from '../premium';
import { ErrorBox, Field, label, todayIso } from '../ui';

export type PlanTool = 'describe' | 'rebuild' | 'reuse';

/** Must match DescribeMealPlanDto in the Backend. */
const NAME_MAX = 80;
const NOTE_MAX = 1000;

/**
 * Ch.169: rebuilding and reusing count as a new plan, so they keep to the plan length of the tier now
 * (ch.158, ch.168). A plan made on a longer tier says so before anything is pressed; null when it fits.
 */
export function planTooLongNote(days: number, sub: MySubscription | undefined): string | null {
  if (!sub || days <= sub.maxPlanDays) return null;
  const tier = sub.tier === 'free'
    ? t('Free meal plans can have at most {n} days. Premium plans can have up to {m}, or {y} with the 12-month plan.', {
      n: num(sub.maxPlanDays), m: num(sub.premiumMaxPlanDays), y: num(sub.yearMaxPlanDays),
    })
    : t('Your Premium plan makes meal plans of up to {n} days. With the 12-month plan they can have up to {y}.', {
      n: num(sub.maxPlanDays), y: num(sub.yearMaxPlanDays),
    });
  return `${t('This plan has {d} days, more than your service plan allows now: it can’t be rebuilt or used again, but you can still swap dishes and change servings.', { d: num(days) })} ${tier}`;
}

function TooLongNote({ text }: { text: string | null }) {
  return text ? <p className="warn" role="note" data-plan-too-long>{text}</p> : null;
}

export function PlanToolbar({ open, onOpen, canRebuild }: {
  open: PlanTool | null; onOpen: (tool: PlanTool | null) => void; canRebuild: boolean;
}) {
  const tools: Array<[PlanTool, string]> = [
    ...(canRebuild ? [['rebuild', t('Keep some dishes, rebuild the rest')] as [PlanTool, string]] : []),
    ['reuse', t('Use again with a new date')],
    ['describe', t('Name and note')],
  ];
  return (
    <div className="plan-toolbar" role="group" aria-label={t('This meal plan')}>
      {tools.map(([tool, text]) => (
        <button key={tool} type="button" className={open === tool ? 'on' : undefined} aria-expanded={open === tool}
          data-plan-tool={tool} onClick={() => onOpen(open === tool ? null : tool)}>{text}</button>
      ))}
    </div>
  );
}

function Panel({ title, children, onSubmit, name }: {
  title: string; children: ReactNode; onSubmit: () => void; name: PlanTool;
}) {
  return (
    <form className="plan-panel" aria-label={title} data-plan-panel={name}
      onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(); }}>
      <h2>{title}</h2>
      {children}
    </form>
  );
}

export function DescribePanel({ plan, onDone }: { plan: MealPlan; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(plan.name ?? '');
  const [note, setNote] = useState(plan.note ?? '');
  const save = useMutation({
    mutationFn: () => mealPlanApi.describe(plan.id, { name: name.trim() || null, note: note.trim() || null }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['meal-plan', plan.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['meal-plans'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      onDone();
    },
  });
  return (
    <Panel name="describe" title={t('Name and note')} onSubmit={() => save.mutate()}>
      <Field label={t('Name')} hint={t('Without a name, the plan is listed by its first day.')}>
        <input maxLength={NAME_MAX} value={name} autoFocus placeholder={t('For example: Week with more fish')}
          onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t('Note')} hint={t('Only you can see it.')}>
        <textarea rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <ErrorBox error={save.error} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={save.isPending}>{t('Save')}</button>
        <button type="button" disabled={save.isPending} onClick={onDone}>{t('Cancel')}</button>
      </div>
    </Panel>
  );
}

/**
 * The dishes to keep are ticked in the day tables below (`kept`); this panel
 * says what will happen to the others and starts it.
 */
export function RebuildPanel({ plan, kept, shownDay, onDone, onCancel, tooLong = null }: {
  plan: MealPlan; kept: readonly string[]; shownDay: number; tooLong?: string | null;
  onDone: (result: RebuiltMealPlan) => void; onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const several = plan.dayPlans.length > 1;
  const [onlyDay, setOnlyDay] = useState(several);
  const days = onlyDay || !several ? plan.dayPlans.filter((day) => day.dayIndex === shownDay) : plan.dayPlans;
  const items = days.flatMap((day) => day.items);
  const keep = items.filter((item) => kept.includes(item.id)).map((item) => item.id);
  const changing = items.length - keep.length;
  const rebuild = useMutation({
    mutationFn: () => mealPlanApi.rebuild(plan.id, keep, onlyDay && several ? shownDay : undefined),
    onSuccess: (result) => {
      // Ch.136: a rebuilt plan counts towards the month.
      void queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
      onDone(result);
    },
  });
  return (
    <Panel name="rebuild" title={t('Keep some dishes, rebuild the rest')} onSubmit={() => { if (!tooLong) rebuild.mutate(); }}>
      <p>
        {t('Tick “Keep” next to the dishes you like. The others are replaced by new ones, and each day still has to meet every target. Side foods of these days are chosen again.')}
      </p>
      {several && (
        <fieldset className="plan-scope">
          <legend>{t('Rebuild')}</legend>
          <label className="inline">
            <input type="radio" name="scope" checked={onlyDay} onChange={() => setOnlyDay(true)} />
            {t('Only day {n}, shown below', { n: shownDay + 1 })}
          </label>
          <label className="inline">
            <input type="radio" name="scope" checked={!onlyDay} onChange={() => setOnlyDay(false)} />
            {t('All {n} days', { n: plan.dayPlans.length })}
          </label>
        </fieldset>
      )}
      <p className="plan-keep-count" aria-live="polite">
        <b>{t('Keeping {kept} of {all} dishes.', { kept: keep.length, all: items.length })}</b>{' '}
        {changing === 0 && t('Leave out at least one dish.')}
      </p>
      <TooLongNote text={tooLong} />
      <ErrorBox error={rebuild.error} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={rebuild.isPending || changing === 0 || tooLong !== null}>
          {rebuild.isPending ? t('Finding new dishes…') : t(changing === 1 ? 'Replace {n} dish' : 'Replace {n} dishes', { n: changing })}
        </button>
        <button type="button" disabled={rebuild.isPending} onClick={onCancel}>{t('Cancel')}</button>
      </div>
    </Panel>
  );
}

/** Kept in the address history of the new plan, so it is still there after a look at a recipe. */
export type ReuseResult = Pick<ReusedMealPlan, 'keptDishes' | 'servingsChanged' | 'replaced'>;

export function ReusePanel({ plan, onCancel, tooLong = null }: { plan: MealPlan; onCancel: () => void; tooLong?: string | null }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [date, setDate] = useState(todayIso());
  // Made for the conditions of today's profile, so it has the same lock as a new plan (ch.127).
  const profile = useQuery({ queryKey: ['health-profile'], queryFn: profileApi.getHealth, retry: false });
  const conditions = profile.data?.conditions ?? [];
  const gate = useDoctorGate(conditions);
  const reuse = useMutation({
    mutationFn: () => mealPlanApi.reuse(plan.id, date),
    onSuccess: ({ plan: made, ...reused }) => {
      queryClient.setQueryData(['meal-plan', made.id], made);
      void queryClient.invalidateQueries({ queryKey: ['meal-plans'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      void queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
      navigate(`/meal-plans/${made.id}`, { state: { reused: reused satisfies ReuseResult } });
    },
  });
  return (
    <Panel name="reuse" title={t('Use again with a new date')} onSubmit={() => { if (!gate.locked && !tooLong) reuse.mutate(); }}>
      <p>
        {t('This makes a new plan from these dishes and checks them against your body metrics, food preferences and “not suggested” list of today. Dishes that no longer fit are replaced. The plan on this page stays as it is.')}
      </p>
      <Field label={t('First day')}>
        <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <DoctorWarning conditions={conditions} />
      <DoctorConsent gate={gate} />
      <TooLongNote text={tooLong} />
      <ErrorBox error={reuse.error} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={reuse.isPending || gate.locked || profile.isLoading || tooLong !== null}>
          {reuse.isPending ? t('Checking the dishes…') : t('Make the new plan')}
        </button>
        <button type="button" disabled={reuse.isPending} onClick={onCancel}>{t('Cancel')}</button>
      </div>
    </Panel>
  );
}

const dayList = (days: readonly number[]) => days.map((day) => day + 1).join(', ');

/** What the rebuild did; days without another solution stay as they were, which must be said. */
export function RebuildNote({ result }: { result: Pick<RebuiltMealPlan, 'changedDays' | 'unchangedDays'> }) {
  const { changedDays: changed, unchangedDays: same } = result;
  return (
    <p className={same.length > 0 ? 'change-note warn' : 'change-note'} role="status" data-rebuild-note>
      {changed.length > 0 && (
        <b>{t(changed.length === 1 ? 'Day {days} has new dishes.' : 'Days {days} have new dishes.', { days: dayList(changed) })}</b>
      )}{' '}
      {same.length > 0 && t(same.length === 1
        ? 'Day {days} stays as it was: no other dishes around the ones you kept meet every target.'
        : 'Days {days} stay as they were: no other dishes around the ones you kept meet every target.', { days: dayList(same) })}
    </p>
  );
}

const REASON_TEXT: Record<ReplacedDish['reason'], string> = {
  restrictions: 'does not fit your food preferences of today',
  blocked: 'is on your “not suggested” list or rated 1–2 stars',
  condition: 'has a food to limit with your health conditions',
  unavailable: 'is no longer in the recipe data',
  targets: 'kept the day from meeting your targets of today',
  hidden: 'was hidden by an administrator after a report',
};

export function ReuseNote({ result }: { result: ReuseResult }) {
  const { keptDishes, servingsChanged, replaced } = result;
  return (
    <div className="change-note" role="status" data-reuse-note>
      <p>
        <b>{t('New plan made from an earlier one.')}</b>{' '}
        {replaced.length === 0
          ? t('All {n} dishes are kept.', { n: keptDishes })
          : t('{kept} of {all} dishes are kept.', { kept: keptDishes, all: keptDishes + replaced.length })}{' '}
        {servingsChanged > 0 && t(servingsChanged === 1
          ? '{n} of them has other servings, to meet your targets of today.'
          : '{n} of them have other servings, to meet your targets of today.', { n: servingsChanged })}
      </p>
      {replaced.length > 0 && (
        <details>
          <summary>{t('Replaced dishes ({n})', { n: replaced.length })}</summary>
          <ul>
            {replaced.map((dish) => (
              <li key={`${dish.dayIndex}-${dish.slot}-${dish.from}`}>
                {t('Day {n}', { n: dish.dayIndex + 1 })}, {label(dish.slot).toLowerCase()}:{' '}
                <span lang="en">{dish.from}</span> {t(REASON_TEXT[dish.reason])}.{' '}
                {t('Now:')} <span lang="en">{dish.to}</span>.
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
