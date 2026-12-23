import { FormEvent, Fragment, ReactNode, useEffect, useRef, useState } from 'react';
import { keepPreviousData, QueryClient, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { BloodTypeNote, DishBloodType } from '../bloodType';
import {
  DishLimitedFoods, DoctorConsent, DoctorWarning, PlanConditions, useDoctorGate,
} from '../conditions';
import {
  BloodTypeFoods,
  CreateMealPlanInput, HealthInput, CuisineMatches, DayFiberSugar, DayPotassium, DishPhoto, ItemNutrition, LimitedFoods, MealPlan, MealPlanDay, mealPlanApi, MealPlanItem, MealPlanItemChoice, MicronutrientNeed, OffTarget, PlanDayMicronutrients, profileApi,
  RebuiltMealPlan, RecipeDetail, recipeApi, SERVING_OPTIONS, sharedPlanApi, SideFood, SideFoodAlternative,
} from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { DishThumb } from '../dishThumb';
import { errorText, planNotes } from '../errors';
import {
  compactPreferences, DEFAULT_HEALTH, EMPTY_PREFERENCES, HealthFields, PreferencesFields, RequiredNumberInput,
} from '../forms';
import { LivePlanBasis, PlanBasis, useLiveMetrics } from '../healthSummary';
import { getLang, num, t } from '../i18n';
import { InfoToggle } from '../info';
import { mealLayoutNote } from '../mealLayout';
import { PageTitle } from '../pageTitle';
import { RecipeMarkButtons } from '../recipeMarks';
import { DayMicronutrients } from '../recipeMicronutrients';
import { SideFoodPhotoCredits, SideFoodThumb } from '../sideFoodPhotos';
import {
  ADJUSTED_PORTIONS_WARNING, adviceText, changedServings, changedServingsText, download, exportFileName, fiberSugarLine, missedTargets, PlanRecipes, PlanTexts, planToText, planToXlsx, shownAdvice,
} from '../planExport';
import { pageFrom, Pager, usePage } from '../paging';
import { planToIcs } from '../planCalendar';
import { ConfirmButton, dateText, dateTime, dayMonthText, ErrorBox, Field, kcal, label, planTitle, rangeText, servingsText, signedPct, todayIso } from '../ui';
import { DishIngredients } from './DishIngredients';
import { PlanFeedbackBox } from '../planFeedback';
import { PlanShareBox } from '../planShare';
import { SponsoredPlanBlock } from '../sponsored';
import { PlanAllowance, SUBSCRIPTION_KEY, useSubscription } from '../premium';
import { DescribePanel, PlanTool, PlanToolbar, planTooLongNote, RebuildNote, RebuildPanel, ReuseNote, ReusePanel, ReuseResult } from './PlanTools';
import { recipeText, RecipeText, useRecipeNames } from '../recipeText';
import { sideText } from '../sideFoodText';

/** Must match GUEST_MAX_PLAN_DAYS in the Backend (guest-session.service.ts, ch.93). */
const GUEST_MAX_PLAN_DAYS = 3;

/** "1 day", "3 days": both forms are keys of the dictionary. */
/** "6 meals = 3 main meals (breakfast, lunch, dinner) + 3 snacks. Order in the day: …" */
const mealsHint = (meals: number): string => {
  const note = mealLayoutNote(meals);
  return note ? `${note.summary} ${note.order}` : t('Choose 3 to 6 meals.');
};
const plural = (n: number, one: string, many: string) => t(n === 1 ? one : many, { n });

function CreatePlanForm() {
  const { role } = useAuth();
  const isGuest = role === 'guest';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [days, setDays] = useState(3);
  const [mealsPerDay, setMealsPerDay] = useState(3);
  const [startDate, setStartDate] = useState(todayIso);
  const [health, setHealth] = useState(DEFAULT_HEALTH);
  const [prefs, setPrefs] = useState(EMPTY_PREFERENCES);

  // Accounts plan from the stored health profile; tell them when it is missing.
  const healthProfile = useQuery({
    queryKey: ['health-profile'],
    queryFn: profileApi.getHealth,
    enabled: !isGuest,
    retry: false,
  });
  const noProfile = !isGuest && healthProfile.error instanceof ApiError && healthProfile.error.status === 404;

  const create = useMutation({
    mutationKey: CREATE_PLAN_KEY,
    mutationFn: () => {
      const input: CreateMealPlanInput = { days, mealsPerDay };
      // Today is the Backend's own default, in the browser's time zone.
      if (startDate !== todayIso()) input.startDate = startDate;
      if (isGuest) {
        input.health = health as HealthInput; // the form's required fields are filled
        input.preferences = compactPreferences(prefs);
      }
      return mealPlanApi.create(input);
    },
    onSuccess: (plan) => {
      void queryClient.invalidateQueries({ queryKey: ['meal-plans'] });
      void queryClient.invalidateQueries({ queryKey: ['guest-session'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      void queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_KEY });
      navigate(`/meal-plans/${plan.id}`);
    },
  });
  // Ch.136: how many plans are left this month (accounts only).
  const allowance = useSubscription(!isGuest);
  // Ch.145: Free plans up to freeMaxPlanDays, Premium up to premiumMaxPlanDays, ch.166: the 12-month plan up to
  // yearMaxPlanDays (all from the Backend; maxPlanDays is this account's).
  const tierData = allowance.data;
  const accountMaxDays = tierData?.maxPlanDays ?? 7;
  const daysHint = isGuest
    ? t('Up to {n} days in the trial, 7 with an account.', { n: GUEST_MAX_PLAN_DAYS })
    : !tierData ? undefined
      : tierData.tier === 'premium'
        ? (accountMaxDays >= tierData.yearMaxPlanDays
          ? t('Up to {n} days with your 12-month plan.', { n: num(accountMaxDays) })
          : t('Up to {n} days with Premium; {m} with the 12-month plan.', { n: num(accountMaxDays), m: num(tierData.yearMaxPlanDays) }))
        : t('Up to {n} days; Premium plans can have up to {m}.', {
          n: num(accountMaxDays), m: num(tierData.premiumMaxPlanDays),
        });

  const live = useLiveMetrics(health, isGuest);
  // The same problem is already shown above the button.
  const createError = live.error && create.error && errorText(live.error) === errorText(create.error)
    ? null : create.error;

  // Ch.127: many conditions, or two that disagree, lock the button until the person agrees to ask a doctor.
  const conditions = (isGuest ? health.conditions : healthProfile.data?.conditions) ?? [];
  const gate = useDoctorGate(conditions);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (gate.locked) return;
    create.mutate();
  };

  return (
    <form className="card" onSubmit={submit}>
      <h2>{t('New meal plan')}</h2>
      <div className="grid">
        <Field label={t('Number of days')} hint={daysHint}>
          <RequiredNumberInput min={1} max={isGuest ? GUEST_MAX_PLAN_DAYS : accountMaxDays} value={days} onChange={setDays} />
        </Field>
        <Field label={t('Meals per day')} hint={mealsHint(mealsPerDay)}>
          <RequiredNumberInput min={3} max={6} value={mealsPerDay} onChange={setMealsPerDay} />
        </Field>
        <Field label={t('First day')}>
          <input type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
      </div>
      {isGuest ? (
        <>
          <HealthFields value={health} needs={live.state === 'ready' ? live.metrics : null}
            bloodType={{ value: prefs.bloodType, onChange: (bloodType) => setPrefs({ ...prefs, bloodType }) }} onChange={(next) => {
            setHealth(next);
            create.reset(); // an error about the earlier details no longer applies
          }} />
          <LivePlanBasis live={live} />
          <PreferencesFields value={prefs} onChange={setPrefs} />
          <p className="muted small">{t('Guest: body metrics are used for this plan only and are not saved.')}</p>
          {/* Ch.158: the trial makes 2 plans (GUEST_MAX_PLANS in the Backend). */}
          <p className="muted small" data-guest-allowance>{t('A trial makes 2 meal plans of up to 3 days. A free account makes 4 a month.')}</p>
        </>
      ) : noProfile ? (
        <p className="warn">
          {t('You do not have a health profile yet.')} <Link to="/profile">{t('Add one')}</Link>{' '}
          {t('so your daily needs can be calculated.')}
        </p>
      ) : healthProfile.data ? (
        <>
          <PlanBasis input={healthProfile.data} metrics={healthProfile.data} />
          <p className="muted small">
            {t('To change these details or your food preferences, edit your')} <Link to="/profile">{t('profile')}</Link>.
          </p>
        </>
      ) : (
        <ErrorBox error={healthProfile.error} />
      )}
      {/* A guest sees the warning next to the conditions, in the form above. */}
      {!isGuest && <DoctorWarning conditions={conditions} />}
      <DoctorConsent gate={gate} />
      <ErrorBox error={createError} />
      <button type="submit" className="primary" disabled={create.isPending || gate.locked || (!isGuest && !healthProfile.data)}>
        {create.isPending ? t('Creating meal plan…') : t('Create meal plan')}
      </button>
      {/* Ch.147: a 14-day plan takes several seconds; the region is always there so screen readers announce the text. */}
      <p className="plan-waiting" role="status">
        {create.isPending && t('Choosing dishes for {days} and checking each day against your targets. A longer plan takes longer; keep this page open.', {
          days: plural(days, '{n} day', '{n} days'),
        })}
      </p>
      {create.isPending && <WaitingClock />}
      {!isGuest && <PlanAllowance data={allowance.data} />}
    </form>
  );
}


/**
 * Ch.148: how long the plan has been in the making, so a long wait visibly moves.
 * No estimate of the time left: there is no measured figure to base it on.
 * Kept out of the status region so it is not read out every second.
 */
function WaitingClock() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="plan-waiting-clock" aria-hidden="true" data-waiting-clock>
      <span className="plan-waiting-bar" />
      <span>{t('{n} s so far', { n: num(seconds) })}</span>
    </div>
  );
}

/** Ch.147: the list below the form knows a plan is being made (no "No meal plans yet" while waiting). */
const CREATE_PLAN_KEY = ['create-meal-plan'];

export function MealPlansPage() {
  const queryClient = useQueryClient();
  const creating = useIsMutating({ mutationKey: CREATE_PLAN_KEY }) > 0;
  // The page is in the address, so Back from a plan returns to the same page.
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['meal-plans', page],
    queryFn: () => mealPlanApi.list(page),
    placeholderData: keepPreviousData,
  });
  const remove = useMutation({
    mutationFn: mealPlanApi.remove,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['meal-plans'] });
      void queryClient.invalidateQueries({ queryKey: ['guest-session'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });
  return (
    <section>
      <PageTitle>{t('Meal plans')}</PageTitle>
      {/* Ch.156: on a phone the list is far below the form; a way straight to it. */}
      {(list.data?.total ?? 0) > 0 && (
        <p className="plans-jump small">
          <a href="#your-meal-plans" onClick={(e) => {
            e.preventDefault();
            const h = document.getElementById('your-meal-plans');
            h?.scrollIntoView({ block: 'start' });
            h?.focus();
          }}>{t('Your meal plans ({n})', { n: list.data?.total ?? 0 })}</a>
        </p>
      )}
      <CreatePlanForm />
      {/* Ch.148: no empty heading under the form while the first plan is being made. */}
      {!(creating && list.data?.total === 0) && <h2 id="your-meal-plans" tabIndex={-1}>{t('Your meal plans')}</h2>}
      <ErrorBox error={list.error ?? remove.error} />
      {list.data?.total === 0 && !creating && <p className="muted">{t('No meal plans yet. Create one with the form above.')}</p>}
      <table className="table plans">
        <tbody>
          {list.data?.items.map((p) => (
            <tr key={p.id}>
              <td><Link to={`/meal-plans/${p.id}`} state={{ listPage: page }}>{planTitle(p)}</Link>
                {p.name && <span className="muted small plan-date">{t('From {date}', { date: dateText(p.startDate) })}</span>}</td>
              <td>{plural(p.days, '{n} day', '{n} days')} × {plural(p.mealsPerDay, '{n} meal', '{n} meals')}</td>
              <td>{kcal(p.targetDailyCalories)}{t('/day')}</td>
              <td className="muted">{dateTime(p.createdAt)}</td>
              <td>
                <ConfirmButton disabled={remove.isPending} question={t('Delete this meal plan?')}
                  confirmLabel={t('Delete')} onConfirm={() => remove.mutate(p.id)}>{t('Delete')}</ConfirmButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pager name={t('Meal plan pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </section>
  );
}

/** "2 of 3 days meet every target", shown first so the result of the plan leads the page. */
function PlanSummary({ plan, onJump }: { plan: MealPlan; onJump?: (index: number) => void }) {
  const all = plan.dayPlans.length;
  const checked = plan.dayPlans.filter((day) => day.nutrition && day.nutrition.withinTargets !== null);
  if (checked.length === 0) {
    // Ch.155: no day could be checked against the nutrient targets; still say how the calories came out, so
    // "within ±5%" in the heading is not read as a result.
    const onCalories = plan.dayPlans.filter((day) => day.withinTolerance).length;
    return (
      <p className={onCalories === all ? 'plan-summary met' : 'plan-summary'} data-plan-summary>
        {t(all === 1 ? '{n} of {all} day within ±5% of the calorie target' : '{n} of {all} days within ±5% of the calorie target', { n: onCalories, all })}
      </p>
    );
  }
  const met = checked.filter((day) => missedTargets(day).length === 0).length;
  // Ch.155: a shortcut to the first day that misses a target (with day tabs only).
  const firstMissed = plan.dayPlans.findIndex((day) => day.nutrition && day.nutrition.withinTargets !== null && missedTargets(day).length > 0);
  return (
    <p className={met === all ? 'plan-summary met' : 'plan-summary'} data-plan-summary>
      {t(all === 1 ? '{met} of {all} day meets all targets' : '{met} of {all} days meet all targets', { met, all })}
      {checked.length < all && ` ${t('({n} could not be checked)', { n: all - checked.length })}`}
      {onJump && firstMissed >= 0 && (
        <>{' '}<button type="button" className="link" data-jump-missed onClick={() => onJump(firstMissed)}>
          {t('Go to day {n}, which misses a target', { n: plan.dayPlans[firstMissed].dayIndex + 1 })}
        </button></>
      )}
    </p>
  );
}

/** "2 × 1 medium red pepper": portions of one USDA portion (food names and portions are English data). */
function sideAmount(food: Pick<SideFood, 'portions' | 'portion'>): string {
  return `${num(food.portions)} × ${sideText(food.portion).text}`;
}

function alternativeText(alt: SideFoodAlternative): string {
  // Ch.115: "Name: amount, kcal"; names often have brackets of their own.
  const text = `${sideText(alt.name).text}: ${sideAmount(alt)}, ${kcal(alt.calories)}`;
  // Ch.112: the alternative also needs more of the day's other side food.
  return alt.adjust
    ? t('{alternative}, with {food} raised to {amount}', {
      alternative: text, food: sideText(alt.adjust.name).text, amount: sideAmount(alt.adjust),
    })
    : text;
}

/**
 * Ch.111: the day's side foods (USDA), counted in the day's totals, with the
 * foods that may be eaten instead (shown only). Ch.114: each has a photo and,
 * when the plan can be changed, a swap button (`replacing` = "side:<day>:<key>").
 */
function SideFoodRows({ foods, dayIndex, columns, replacing, onReplace }: {
  foods: SideFood[]; dayIndex: number; columns: number; replacing: string | null;
  onReplace?: (key: string) => void;
}) {
  return (
    <>
      {foods.map((food) => {
        const busy = replacing === `side:${dayIndex}:${food.key}`;
        return (
          <tr key={food.key} className="side-food" data-side-food={food.key}>
            <td>
              <div className="dish">
                <SideFoodThumb key={food.key} foodKey={food.key} />
                <div>
                  <span className="slot">{t('Side food')}</span>
                  {/* Ch.115: name, amount and the alternatives each on a line of their own. */}
                  <span className="side-food-name" lang={sideText(food.name).lang}>{sideText(food.name).text}</span>
                  <span className="side-food-amount" lang={sideText(food.portion).lang}>{sideAmount(food)}</span>
                  {food.alternatives.length > 0 && (
                    // Ch.148: folded, so a side food is one short row like a dish.
                    <details className="side-food-alternatives muted small" data-side-alternatives>
                      <summary>{t('Or instead ({n})', { n: food.alternatives.length })}</summary>
                      <ul>
                        {food.alternatives.map((alt) => <li key={alt.key} lang={sideText(alt.name).lang}>{alternativeText(alt)}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              </div>
            </td>
            <td>{kcal(food.calories)}</td>
            {onReplace ? (
              <>
                <td>
                  <button type="button" className="link" disabled={replacing !== null} data-swap-side={food.key}
                    onClick={() => onReplace(food.key)}
                    aria-label={busy ? undefined : t('Swap side food: {name}', { name: sideText(food.name).text })}>
                    {busy ? t('Swapping…') : t('Swap side food')}
                  </button>
                </td>
              </>
            ) : columns > 2 && <td colSpan={columns - 2} />}
          </tr>
        );
      })}
    </>
  );
}

/** Ch.121: shown first; the rest of the list (at most 10) after "Show more". */
const CHOICES_SHOWN_FIRST = 5;

/**
 * Ch.121 (user request): "Choose own dish": the dishes that keep the day on
 * target, judged like Swap dish (food restrictions, portion, every target).
 */
function DishChoices({ planId, item, dishName, busy, onChoose }: {
  planId: string; item: MealPlanItem; dishName: string; busy: boolean;
  onChoose: (chosenRecipeId: number) => void;
}) {
  const [all, setAll] = useState(false);
  const list = useQuery({
    queryKey: ['meal-plan-choices', planId, item.id, item.recipeId],
    queryFn: () => mealPlanApi.itemChoices(planId, item.id, item.recipeId),
    retry: false,
    staleTime: 0,
  });
  const choices = list.data?.choices ?? [];
  const shown = all ? choices : choices.slice(0, CHOICES_SHOWN_FIRST);
  // Ch.117: only the dishes on screen are translated.
  const nameVi = useRecipeNames(shown.map((choice) => choice.recipeId));
  if (list.isLoading) return <p className="muted small" role="status">{t('Finding dishes that keep this day on target…')}</p>;
  if (list.error || !list.data) return <ErrorBox error={list.error ?? new Error('No data.')} />;
  if (choices.length === 0) {
    return (
      <p className="small warn" data-dish-choices="empty">
        {t('No other dish keeps this day on every target. Keep {name}, or change servings.', { name: dishName })}
      </p>
    );
  }
  const row = (choice: MealPlanItemChoice) => {
    const vi = nameVi(choice.recipeId, choice.name);
    const name = vi ?? choice.name;
    return (
      <li key={choice.recipeId} className="dish-choice" data-dish-choice={choice.recipeId}>
        <div className="dish">
          <DishThumb key={choice.recipeId} photo={choice} />
          <div>
            <Link to={`/recipes/${choice.recipeId}`} lang={vi === null ? 'en' : 'vi'}
              title={vi === null ? undefined : choice.name}>{name}</Link>
            {choice.servings !== 1 && <span className="servings"> × {servingsText(choice.servings)}</span>}
            <span className="muted small dish-choice-kcal">
              {choice.calories === null ? t('No calorie data') : kcal(choice.calories)}
            </span>
          </div>
        </div>
        <button type="button" className="link" disabled={busy} onClick={() => onChoose(choice.recipeId)}
          aria-label={t('Choose {name}', { name })}>
          {t('Choose')}
        </button>
      </li>
    );
  };
  return (
    <div className="dish-choices" data-dish-choices={choices.length}>
      <p className="small muted">
        {list.data.dayOnTarget
          ? t('Each dish keeps this day on every target with the servings shown. Food restrictions of the plan apply.')
          : t('This day misses a target now. None of these dishes takes it further off. Food restrictions of the plan apply.')}
      </p>
      <ul className="dish-choice-list">{shown.map(row)}</ul>
      {!all && choices.length > CHOICES_SHOWN_FIRST && (
        <button type="button" className="link small" onClick={() => setAll(true)}>
          {t('Show {n} more', { n: choices.length - CHOICES_SHOWN_FIRST })}
        </button>
      )}
    </div>
  );
}

export function DayCard({
  plan, day, photos, micronutrients, micronutrientNeeds, bloodTypeFoods, limitedFoods, onReplace, onChoose, onReplaceSide, replacing, onServings, nameVi, keep, marks = false, readOnly = false,
}: {
  /** Ch.125: while dishes to keep are being picked; it takes the place of the actions of each dish. */
  keep?: { ids: readonly string[]; toggle: (itemId: string) => void };
  /** Ch.124: offer to save a dish or not be suggested it again (accounts). */
  marks?: boolean;
  /** Ch.150: a shared plan: no servings to change and links that do not point back to the plan. */
  readOnly?: boolean;
  /** Ch.122: loaded with the photos; null when the plan was made without a blood type. */
  bloodTypeFoods?: BloodTypeFoods | null;
  limitedFoods?: LimitedFoods[] | null;
  /** Ch.117: a dish name in Vietnamese, or null (English). */
  nameVi?: (recipeId: number, en: string) => string | null;
  plan: MealPlan; day: MealPlanDay; replacing: string | null;
  /** Photos by recipe id; absent when they could not be loaded. */
  photos?: Map<number, DishPhoto>;
  /** Ch.102: loaded with the photos; absent when they could not be loaded. */
  micronutrients?: PlanDayMicronutrients;
  /** Ch.112: the needs the plan was made for (null: older plan). */
  micronutrientNeeds?: MicronutrientNeed[] | null;
  onReplace: (itemId: string, recipeId: number) => void;
  /** Ch.121: swap in a dish the person picked (absent: no "Choose own dish"). */
  onChoose?: (itemId: string, recipeId: number, chosenRecipeId: number) => void;
  /** Ch.114: swap a side food of this day (absent: the plan cannot be changed). */
  onReplaceSide?: (key: string) => void;
  onServings: (itemId: string, servings: number, recipeId: number) => void;
}) {
  const n = day.nutrition;
  const tg = plan.nutritionTargets;
  const off = (nutrient: OffTarget['nutrient']) =>
    n?.offTargets?.find((o) => o.nutrient === nutrient)?.direction;
  const missed = missedTargets(day);
  // Ch.153-154: on a phone the strip above the dishes has the amounts, so the label is folded away (a potassium
  // warning stays) until the strip's button opens it; on wider screens and on paper the label is always whole.
  const [labelOpen, setLabelOpen] = useState(false);
  const labelRef = useRef<HTMLElement>(null);
  const toggleLabel = () => {
    if (labelOpen) { setLabelOpen(false); return; }
    setLabelOpen(true);
    requestAnimationFrame(() => {
      labelRef.current?.scrollIntoView({ block: 'start' });
      labelRef.current?.focus({ preventScroll: true });
    });
  };
  const [open, setOpen] = useState<string[]>([]);
  const toggle = (id: string) =>
    setOpen((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  // Ch.121: the meal whose list of dishes is open (one at a time), with its dish:
  // once the dish is swapped the list closes instead of loading again.
  const [choosingKey, setChoosingKey] = useState<string | null>(null);
  // Ch.124: the dish whose "Save or stop suggesting" row is open.
  const [marking, setMarking] = useState<string | null>(null);
  const choiceKey = (item: MealPlanItem) => `${item.id}:${item.recipeId}`;
  const dishName = (item: MealPlanItem) => nameVi?.(item.recipeId, item.recipeName) ?? item.recipeName;
  // Ch.119: the dishes and side foods that give most of each nutrient, as eaten.
  const top = (pick: (n: ItemNutrition) => number, unit: string) => topSources(day, pick, unit, dishName);
  return (
    <article className="card day">
      <div className="day-layout">
      <div className="day-main">
      <header>
        <h2>{t('Day {n}', { n: day.dayIndex + 1 })} <span className="muted small">{dateText(day.date)}</span></h2>
        <span className={day.withinTolerance ? 'pill ok' : 'pill warn'}>
          {num(Math.round(day.totalCalories))} / {kcal(day.targetCalories)} ({signedPct(day.deviationPct)})
        </span>
        {/* The day's verdict sits with its calories, before the dishes. */}
        {n && n.withinTargets !== null && (missed.length === 0 ? (
          <p className="small ok day-verdict">{t('All targets met')}</p>
        ) : (
          <p className="small warn day-verdict">
            {t('Not all targets met: {targets}.', { targets: missed.join(', ') })}{' '}
            {readOnly ? null : plan.swapAvailable ? t('Swap a dish or change servings.') : t('Change servings.')}
          </p>
        ))}
        {/* Ch.156: on a phone the fibre/sugar advice sits under the verdict, not only in the folded label. */}
        {day.fiberSugar && shownAdvice(day.fiberSugar, tg?.fiberMinG !== undefined).length > 0 && (
          <p className="small muted day-advice" data-day-advice>{adviceText(day.fiberSugar, tg?.fiberMinG !== undefined)}</p>
        )}
        {/* Ch.152: on a phone the nutrition label comes after every dish; the day's amounts in one line here, with a way down. */}
        {n && (
          <div className="day-strip small" data-day-strip>
            {([
              [t('Protein'), n.proteinG, 'g', off('protein')],
              [t('Fat'), n.fatG, 'g', off('fat')],
              [t('Saturated fat'), n.saturatedFatG, 'g', off('saturatedFat')],
              [t('Carbohydrate'), n.carbohydrateG, 'g', off('carbohydrate')],
              [t('Sodium'), n.sodiumMg, 'mg', off('sodium')],
            ] as const).map(([name, value, unit, direction]) => (
              <span key={name} className={direction ? 'warn' : undefined}>
                {name} <b>{num(Math.round(value))} {unit}</b>{direction && ` ${t(direction)}`}
              </span>
            ))}
            <button type="button" className="link" aria-expanded={labelOpen} aria-controls={`day-label-${day.dayIndex}`}
              onClick={toggleLabel}>
              {labelOpen ? t('Hide the nutrition label') : t('Show the nutrition label')}
            </button>
          </div>
        )}
      </header>
      <table className="table">
        <tbody>
          {day.items.map((item) => {
            const vi = nameVi?.(item.recipeId, item.recipeName) ?? null;
            const name = vi ?? item.recipeName;
            return (
            <Fragment key={item.id}>
            <tr>
              <td>
                <div className="dish">
                  {/* Keyed by dish, so a photo that failed is not remembered for the dish that replaces it. */}
                  {photos && <DishThumb key={item.recipeId} photo={photos.get(item.recipeId)} />}
                  <div>
                    <span className="slot">{label(item.slot)}</span>
                    <Link to={`/recipes/${item.recipeId}`}
                      state={readOnly ? undefined : { fromPlan: plan.id, planDay: day.dayIndex + 1, planSlot: item.slot, planServings: item.servings }} lang={vi === null ? 'en' : 'vi'}
                      title={vi === null ? undefined : item.recipeName}>{name}</Link>
                    {item.servings !== 1 && <span className="servings"> × {servingsText(item.servings)}</span>}
                    {item.hiddenByAdmin && (
                      <span className="small warn dish-hidden" data-hidden-dish>
                        {plan.swapAvailable
                          ? t('Hidden by an administrator after a report. You can swap this dish.')
                          : t('Hidden by an administrator after a report.')}
                      </span>
                    )}
                    <span className="dish-links">
                    <button type="button" className="link small show-ingredients" aria-expanded={open.includes(item.id)}
                      aria-label={t(open.includes(item.id) ? 'Hide ingredients: {name}' : 'Show ingredients: {name}', { name })}
                      onClick={() => toggle(item.id)}>
                      {open.includes(item.id) ? t('Hide ingredients') : t('Show ingredients')}
                    </button>
                    {/* About the dish itself, not its place in the plan, so it sits under the name. Ch.155: "More options"
                        (save, do not suggest; on a phone also "Choose own dish"), each named in full once opened. */}
                    {marks && !keep && plan.swapAvailable && (
                      <button type="button" className="link small show-ingredients" aria-expanded={marking === choiceKey(item)}
                        aria-label={t(marking === choiceKey(item) ? 'Close: {name}' : 'More options: {name}', { name })}
                        onClick={() => setMarking((key) => (key === choiceKey(item) ? null : choiceKey(item)))}>
                        {marking === choiceKey(item) ? t('Close') : t('More options')}
                      </button>
                    )}
                    </span>
                    {limitedFoods && <DishLimitedFoods limited={limitedFoods} recipeId={item.recipeId} />}
                    {bloodTypeFoods && <DishBloodType foods={bloodTypeFoods} recipeId={item.recipeId} />}
                  </div>
                </div>
              </td>
              <td title={item.caloriesPerServing !== null ? t('{kcal} per serving', { kcal: kcal(item.caloriesPerServing) }) : undefined}>
                {kcal(item.calories)}
                {(item.fiberG != null || item.sugarG != null) && (
                  <span className="dish-fiber-sugar muted small">
                    {/* Ch.148 (round 3): each nutrient with its value on one line ("sugar / 36.2 g" broke apart). */}
                    {t('Fibre {fiber}, sugar {sugar}', { fiber: gramsText(item.fiberG), sugar: gramsText(item.sugarG) })
                      .split(', ').map((part, i) => <Fragment key={i}>{i > 0 && ', '}<span className="nowrap">{part}</span></Fragment>)}
                  </span>
                )}
                <span className="print-only"> {servingsText(item.servings)}</span>
                {/* Ch.148 (round 2): servings under the calories, so the dish name keeps the width. */}
                {!readOnly && <select aria-label={t('Servings: {name}', { name })} className="servings-select"
                  value={item.servings} disabled={replacing !== null || keep !== undefined}
                  onChange={(e) => onServings(item.id, Number(e.target.value), item.recipeId)}>
                  {SERVING_OPTIONS.map((s) => <option key={s} value={s}>{servingsText(s)}</option>)}
                </select>}
              </td>
              {plan.swapAvailable && (
                <td className="dish-actions-cell">
                  {keep ? (
                    <label className="inline keep-dish">
                      <input type="checkbox" checked={keep.ids.includes(item.id)} onChange={() => keep.toggle(item.id)}
                        aria-label={t('Keep: {name}', { name })} />
                      {t('Keep')}
                    </label>
                  ) : (
                  <div className="dish-actions">
                    <button type="button" className="link" disabled={replacing !== null} onClick={() => onReplace(item.id, item.recipeId)}
                      aria-label={replacing === item.id ? undefined : t('Swap dish: {name}', { name })}>
                      {replacing === item.id ? t('Swapping…') : t('Swap dish')}
                    </button>
                    {/* Ch.156: with "More options" the choice opens from there at every width; this button only closes the list. */}
                    {onChoose && (!marks || choosingKey === choiceKey(item)) && (
                      <button type="button" className="link choose-dish" disabled={replacing !== null}
                        aria-expanded={choosingKey === choiceKey(item)}
                        aria-label={t(choosingKey === choiceKey(item) ? 'Close the list of dishes: {name}' : 'Choose own dish: {name}', { name })}
                        onClick={() => setChoosingKey((key) => (key === choiceKey(item) ? null : choiceKey(item)))}>
                        {choosingKey === choiceKey(item) ? t('Close the list') : t('Choose own dish')}
                      </button>
                    )}
                  </div>
                  )}
                </td>
              )}
            </tr>
            {marks && !keep && marking === choiceKey(item) && (
              <tr className="dish-marks-row">
                <td colSpan={3}>
                  {/* Ch.155/156: "Choose own dish" lives here for accounts, at every width. */}
                  {onChoose && plan.swapAvailable && (
                    <button type="button" className="link more-choose" disabled={replacing !== null}
                      aria-label={t('Choose own dish: {name}', { name })}
                      onClick={() => { setMarking(null); setChoosingKey(choiceKey(item)); }}>
                      {t('Choose own dish')}
                    </button>
                  )}
                  <RecipeMarkButtons recipeId={item.recipeId} />
                </td>
              </tr>
            )}
            {onChoose && !keep && plan.swapAvailable && choosingKey === choiceKey(item) && (
              <tr className="dish-choices-row">
                <td colSpan={3}>
                  <DishChoices planId={plan.id} item={item} dishName={name} busy={replacing !== null}
                    onChoose={(chosenRecipeId) => onChoose(item.id, item.recipeId, chosenRecipeId)} />
                </td>
              </tr>
            )}
            {open.includes(item.id) && (
              <tr className="dish-ingredients">
                <td colSpan={plan.swapAvailable ? 3 : 2}>
                  <DishIngredients recipeId={item.recipeId} name={name} servings={item.servings} />
                </td>
              </tr>
            )}
            </Fragment>
            );
          })}
          {day.sideFoods && day.sideFoods.length > 0 && (
            <SideFoodRows foods={day.sideFoods} dayIndex={day.dayIndex} columns={plan.swapAvailable ? 3 : 2}
              replacing={replacing} onReplace={plan.swapAvailable && !keep ? onReplaceSide : undefined} />
          )}
        </tbody>
      </table>
      {day.sideFoods && day.sideFoods.length > 0 && (
        // Ch.115: one idea per line. Ch.148: what matters to everyone (and the warfarin caution) stays
        // in view; how the foods are counted, the data source and photo credits are folded.
        <div className="small muted side-food-note">
          <ul className="note-list">
            <li>
              {t('Side foods fill about {share}% of the day’s calories and add vitamins and minerals the dishes lack.', {
                share: Math.round((plan.sideFoodShare ?? 0.1) * 100),
              })}
            </li>
            <li>{t('If you take warfarin, keep vitamin K foods steady from week to week, do not eat large amounts of leafy greens and ask your doctor. This app does not count vitamin K.')}</li>
          </ul>
          <details className="side-food-more">
            <summary>{t('About side foods')}</summary>
            <ul className="note-list">
              <li>{t('They are counted in the totals. Foods after “Or instead” give about as much and are not counted.')}</li>
              <li>{t('Values are estimates from USDA FoodData Central.')}</li>
            </ul>
            <p className="photo-credits"><SideFoodPhotoCredits keys={day.sideFoods.map((food) => food.key)} /></p>
          </details>
        </div>
      )}
      <ServingsNote day={day} nameVi={nameVi} />
      </div>
      {/* Ch.119 (D+): the day's numbers as one nutrition label beside the dishes. */}
      <aside className="day-label" id={`day-label-${day.dayIndex}`} tabIndex={-1} ref={labelRef}
        data-folded={labelOpen || !n ? undefined : ''} aria-label={t('Day {n} against your targets', { n: day.dayIndex + 1 })}>
        <p className="day-label-kcal">
          <span>{t('Calories')}</span>
          <b>{num(Math.round(day.totalCalories))}</b>
        </p>
        <p className="day-label-target">{t('Target {kcal}, within ±5%', { kcal: kcal(day.targetCalories) })}</p>
        {n && (
          <dl className="macros">
            <MacroBar name={t('Protein')} value={n.proteinG} unit="g" min={tg?.proteinG.min} max={tg?.proteinG.max}
              upper={tg?.proteinUpperLimitG} off={off('protein')} />
            <MacroBar name={t('Fat')} value={n.fatG} unit="g" min={tg?.fatG.min} max={tg?.fatG.max} off={off('fat')} />
            <MacroBar name={t('Saturated fat')} value={n.saturatedFatG} unit="g" min={tg ? 0 : undefined} max={tg?.saturatedFatMaxG}
              off={off('saturatedFat')} />
            <MacroBar name={t('Carbohydrate')} value={n.carbohydrateG} unit="g" min={tg?.carbohydrateG.min} max={tg?.carbohydrateG.max}
              off={off('carbohydrate')} />
            <MacroBar name={t('Sodium')} value={n.sodiumMg} unit="mg" min={tg ? 0 : undefined} max={tg?.sodiumMaxMg}
              off={off('sodium')} />
          </dl>
        )}
        {/* Ch.148: one list for every nutrient instead of a "Most of it comes from" under each bar. */}
        {n && tg && (
          <details className="macro-top" data-top-sources>
            <summary>{t('Where each nutrient comes from')}</summary>
            <dl>
              {([
                [t('Protein'), top((x) => x.proteinG, 'g')],
                [t('Fat'), top((x) => x.fatG, 'g')],
                [t('Saturated fat'), top((x) => x.saturatedFatG, 'g')],
                [t('Carbohydrate'), top((x) => x.carbohydrateG, 'g')],
                [t('Sodium'), top((x) => x.sodiumMg, 'mg')],
              ] as const).filter(([, sources]) => sources.length > 0).map(([nutrient, sources]) => (
                <div key={nutrient}>
                  <dt>{nutrient}</dt>
                  <dd>
                    {sources.map((source, i) => (
                      <Fragment key={source.name}>
                        {i > 0 && ', '}<span lang={source.lang}>{source.name}</span> <b>{source.amount}</b>
                      </Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        )}
        {!n && (
          <p className="small warn">
            {tg
              ? t('Protein, fat, carbohydrate and sodium totals are not shown because at least one dish has incomplete nutrition data, so this day can’t be checked against your nutrition targets. Calories are counted.')
              : t('Protein, fat, carbohydrate and sodium totals are not shown because at least one dish has incomplete nutrition data. Calories are counted.')}
          </p>
        )}
        {micronutrients?.potassium && <PotassiumDay day={micronutrients.potassium} />}
        {day.fiberSugar && <FiberSugar fs={day.fiberSugar} fiberTarget={tg?.fiberMinG !== undefined} />}
        {micronutrients && <DayMicronutrients day={micronutrients} needs={micronutrientNeeds} />}
      </aside>
      </div>
    </article>
  );
}

/** Ch.114: at most this many recipe details are asked for at once while a file is prepared. */
const EXPORT_CONCURRENCY = 4;

/**
 * Ch.114: the details (ingredients, steps) of every dish of the plan, with the
 * recipe page's query key, so dishes already opened need no new request.
 * A dish that fails is null: the file says so and is still written.
 */
async function loadPlanRecipes(queryClient: QueryClient, plan: MealPlan): Promise<PlanRecipes> {
  const ids = [...new Set(plan.dayPlans.flatMap((day) => day.items.map((item) => item.recipeId)))];
  const recipes = new Map<number, RecipeDetail | null>();
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        recipes.set(id, await queryClient.fetchQuery({
          queryKey: ['recipe', id], queryFn: () => recipeApi.get(id), staleTime: 5 * 60_000,
        }));
      } catch {
        recipes.set(id, null);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(EXPORT_CONCURRENCY, ids.length) }, worker));
  return recipes;
}

/**
 * Ch.117: the Vietnamese text of the plan's dishes that are translated already. Dishes still being
 * translated (or that cannot be) are written in English; a failure leaves the whole file in English.
 */
async function loadPlanTexts(plan: MealPlan): Promise<PlanTexts | undefined> {
  const ids = [...new Set(plan.dayPlans.flatMap((day) => day.items.map((item) => item.recipeId)))];
  if (ids.length === 0) return undefined;
  try {
    const { items } = await recipeApi.translations(ids.slice(0, 60));
    return new Map<number, RecipeText>(items.map((item) => [item.id, recipeText(item)]));
  } catch {
    return undefined;
  }
}

/**
 * Download the plan on screen as Excel or text (ch.94); the same for Guests and accounts.
 * Ch.152: one section for everything that takes the plan off the page. Print and calendar are the
 * common ways, the two files are folded, and the share box (accounts) comes in as `children`.
 */
export function PlanExport({ plan, children }: { plan: MealPlan; children?: ReactNode }) {
  const queryClient = useQueryClient();
  const [preparing, setPreparing] = useState<'xlsx' | 'txt' | 'ics' | null>(null);
  const save = async (kind: 'xlsx' | 'txt' | 'ics') => {
    setPreparing(kind);
    try {
      const texts = getLang() === 'vi' ? await loadPlanTexts(plan) : undefined;
      if (kind === 'ics') {
        // Ch.149 (U22): dish names and times only; no recipe details to load.
        download(`meal-plan-${plan.startDate}.ics`, planToIcs(plan, window.location.origin, texts), 'text/calendar;charset=utf-8');
        return;
      }
      const recipes = await loadPlanRecipes(queryClient, plan);
      if (kind === 'xlsx') {
        download(exportFileName(plan, 'xlsx'), planToXlsx(plan, recipes, texts),
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      } else {
        download(exportFileName(plan, 'txt'), `\uFEFF${planToText(plan, recipes, texts)}`, 'text/plain;charset=utf-8');
      }
    } finally {
      setPreparing(null);
    }
  };
  return (
    <section className="plan-take" aria-labelledby="plan-take-title" data-plan-take>
      <h2 id="plan-take-title">{t('Take this plan with you')}</h2>
      <div className="actions plan-export" aria-busy={preparing !== null}>
        {/* Ch.149 (U22): every day on paper; the page's own print style hides the buttons and the menu. */}
        <button type="button" className="primary" data-print onClick={() => window.print()}>{t('Print')}</button>
        <button type="button" data-export="ics" disabled={preparing !== null} onClick={() => void save('ics')}
          title={t('One event per meal: breakfast 7:00, lunch 12:00, dinner 18:30, snacks 10:00, 15:30 or 20:30')}>
          {preparing === 'ics' ? t('Preparing the file…') : t('Add to calendar (.ics)')}
        </button>
      </div>
      <details className="plan-downloads" data-plan-downloads>
        <summary>{t('Download as a file (Excel or text)')}</summary>
        <div className="actions">
          <button type="button" data-export="xlsx" disabled={preparing !== null} onClick={() => void save('xlsx')}>
            {preparing === 'xlsx' ? t('Preparing the file…') : t('Download Excel (.xlsx)')}
          </button>
          <button type="button" data-export="txt" disabled={preparing !== null} onClick={() => void save('txt')}>
            {preparing === 'txt' ? t('Preparing the file…') : t('Download text (.txt)')}
          </button>
        </div>
      </details>
      {children}
    </section>
  );
}

/**
 * Ch.152: what is known about the plan. The lead (health conditions) and the not-medical-advice line stay in view,
 * first and on paper; how the plan was made and checked is folded.
 */
function AboutPlan({ plan, lead, children }: { plan: MealPlan; lead?: ReactNode; children?: ReactNode }) {
  const notes = planNotes(plan.noteCodes, plan.notes);
  const codes = plan.noteCodes?.length === notes.length ? plan.noteCodes : undefined;
  const kept = notes.filter((_, i) => codes?.[i] === 'not_medical_advice');
  const folded = notes.filter((_, i) => codes?.[i] !== 'not_medical_advice');
  return (
    <div className="plan-notes" data-plan-notes>
      <h2>{t('About this plan')}</h2>
      {lead}
      {kept.length > 0 && <ul className="notes notes-kept">{kept.map((note) => <li key={note}>{note}</li>)}</ul>}
      <details className="plan-notes-more">
        <summary>{t('How this plan was made and checked')}</summary>
        <div className="plan-tools">
          <InfoToggle topic="plan-check" label={t('How each day is checked')} />
          <InfoToggle topic="fiber" label={t('Fibre advice')} />
          <InfoToggle topic="sugar" label={t('Sugar advice')} />
        </div>
        {children}
        {folded.length > 0 && <ul className="notes">{folded.map((note) => <li key={note}>{note}</li>)}</ul>}
      </details>
    </div>
  );
}

/**
 * One nutrient of a day: the shaded band is the target range, the tick is the
 * day's value. The bar is decorative; the same numbers are in the text.
 * Whether the value is off target comes from the Backend (`off`): the amounts
 * here are rounded, and protein may go past its range up to `upper`.
 */
const gramsText = (g: number | null | undefined) => (g == null ? t('no data') : `${num(g)} g`);

/**
 * Ch.98: fibre and sugar of a day. Sugar is advice only. Since ch.99 fibre is a
 * plan target when the plan has fiberMinG: a shortfall is then listed with the
 * other targets (offTargets), not repeated here as advice.
 */
function FiberSugar({ fs, fiberTarget }: { fs: DayFiberSugar; fiberTarget: boolean }) {
  // Plans made before ch.98, or a dish without published values.
  if (fs.fiberG === null && fs.sugarG === null) {
    return <p className="muted small" data-fiber-sugar>{t('Fibre and sugar: no data for this day.')}</p>;
  }
  return (
    <div className="fiber-sugar" data-fiber-sugar>
      <p className="small">
        {fiberSugarLine(fs, fiberTarget, gramsText)}
      </p>
      {/* Ch.148 (round 3): advice, not a target, so not in the warning colour under "All targets met". */}
      {shownAdvice(fs, fiberTarget).length > 0 && (
        <p className="small advice" data-advice>
          {adviceText(fs, fiberTarget)}
          {fs.advice.includes('less_sugar') && ` ${t('Total sugar also counts the natural sugar of fruit and milk.')}`}
        </p>
      )}
    </div>
  );
}

interface Source { name: string; lang: 'en' | 'vi'; amount: string }

/**
 * Ch.119: the (at most) three dishes or side foods of a day that give the most
 * of one nutrient, as eaten. Dishes without complete data (nutrition null) are
 * left out.
 */
export function topSources(
  day: MealPlanDay, pick: (n: ItemNutrition) => number, unit: string,
  nameOf: (item: MealPlanItem) => string,
): Source[] {
  const rows = [
    ...day.items.filter((item) => item.nutrition).map((item) => {
      const name = nameOf(item);
      return { name, lang: (name === item.recipeName ? 'en' : 'vi') as Source['lang'], value: pick(item.nutrition!) };
    }),
    ...(day.sideFoods ?? []).map((side) => ({ name: sideText(side.name).text, lang: sideText(side.name).lang, value: pick(side) })),
  ];
  return rows.filter((row) => row.value > 0).sort((a, b) => b.value - a.value).slice(0, 3)
    .map((row) => ({ name: row.name, lang: row.lang, amount: `${num(Math.round(row.value))} ${unit}` }));
}

/** Ch.129: the day against the limit a doctor gave. Whether it is kept comes from the API. */
function PotassiumDay({ day }: { day: DayPotassium }) {
  return (
    <div data-potassium={day.status}>
      <dl className="macros">
        <MacroBar name={t('Potassium')} value={day.mg} unit="mg" min={0} max={day.limitMg}
          off={day.status === 'above' ? 'above' : undefined} />
      </dl>
      <p className={day.status === 'within' ? 'small muted' : 'small warn'}>
        {day.status === 'above' && `${t('This day is above the limit from your doctor. Swap a dish, or ask your doctor before you follow it.')} `}
        {day.dishesWithoutFigure > 0 && `${plural(day.dishesWithoutFigure,
          '{n} dish has no figure for potassium, so the day has more than this.',
          '{n} dishes have no figure for potassium, so the day has more than this.')} `}
        {t('The limit is from your doctor, and the amounts are estimates.')}
      </p>
    </div>
  );
}

function MacroBar({ name, value, unit, min, max, upper, off }: {
  name: string; value: number; unit: string; min?: number; max?: number;
  upper?: number; off?: OffTarget['direction'];
}) {
  const hasTarget = min !== undefined && max !== undefined;
  const out = hasTarget && off !== undefined;
  const aboveRange = hasTarget && upper !== undefined && upper > max && value > max;
  const limit = off === 'below' ? min : aboveRange ? upper : max;
  const scale = Math.max(hasTarget ? max * 1.3 : 1, value * 1.05, 1);
  const pct = (x: number) => `${Math.min(100, (x / scale) * 100)}%`;
  return (
    <div className={out ? 'macro out' : 'macro'}>
      <dt>{name} <b>{num(value)} {unit}</b></dt>
      <dd>
        {/* Without a target range (older plans with custom calories) a bar would say nothing: show the number only. */}
        {hasTarget && (
          <div className="bar" aria-hidden="true">
            <span className="band" style={{ left: pct(min), width: `calc(${pct(max)} - ${pct(min)})` }} />
            <span className="mark" style={{ left: pct(value) }} />
          </div>
        )}
        {hasTarget && (
          <span className="range">
            {/* Ch.115: worded and capitalised like the vitamin and mineral bars. */}
            {min === 0 ? t('Limit {max} {unit}', { max: num(max), unit }) : t('Target {range}', { range: rangeText(min, max, unit) })}
            {aboveRange && `, ${t('up to {upper} {unit} is fine', { upper: num(upper ?? 0), unit })}`}
            {/* A rounded amount can equal the limit it is past. */}
            {out && `, ${t(value !== limit ? off ?? '' : off === 'below' ? 'just below' : 'just above')}`}
          </span>
        )}
      </dd>
    </div>
  );
}

/** "middle_eastern" -> "Middle Eastern" (English) or its Vietnamese name. */
const cuisineName = (cuisine: string) => label(cuisine);

/** Says how many dishes match the favourite cuisines and where there were too few. */
export function CuisineSummary({ matches }: { matches: CuisineMatches }) {
  const missing = matches.cuisines.filter((c) => c.dishes === 0).map((c) => cuisineName(c.cuisine));
  const short = matches.slots.filter((s) => s.matching < s.dishes);
  return (
    <div className="small" data-cuisine-summary>
      <p>
        {t('Favourite cuisines in this plan:')}{' '}
        {matches.cuisines.map((c) => `${cuisineName(c.cuisine)} ${plural(c.dishes, '{n} dish', '{n} dishes')}`).join(', ')}.
        {matches.cuisines.length > 1 && ` ${t('A dish can count for more than one cuisine.')}`}
      </p>
      {(missing.length > 0 || short.length > 0) && (
        <p className="warn">
          {missing.length > 0 && `${t('No dishes: {cuisines}.', { cuisines: missing.join(', ') })} `}
          {short.length > 0 && `${t('Dishes from other cuisines: {slots}.', {
            slots: short.map((s) => `${label(s.slot)} ${t('{n} of {total}', { n: s.dishes - s.matching, total: s.dishes })}`).join(', '),
          })} `}
          {t('Either too few recipes fit, or other dishes were needed for your calorie and nutrition targets.')}
        </p>
      )}
    </div>
  );
}

/**
 * What an account's ratings did to this plan (ch.93). The Backend marks the
 * strategy "+liked" when it favoured recipes similar to 4-5 star ratings;
 * recipes rated 1-2 stars are always left out of account plans.
 */
export function RatingsNote({ strategy }: { strategy: string }) {
  return strategy.includes('+liked') ? (
    <p className="small" data-ratings-note>
      {t('Personalised: this plan favours recipes similar to the ones you rated 4–5 stars and leaves out recipes you rated 1–2 stars.')}
    </p>
  ) : (
    <p className="muted small" data-ratings-note>
      {t('Not personalised yet: rate recipes you like 4–5 stars and new meal plans will favour similar ones. Recipes you rate 1–2 stars are left out.')}{' '}
      <Link to="/recipes">{t('Find recipes')}</Link>
    </p>
  );
}

/** Shown in the day itself and gone once every dish is back to its suggested servings (ch.108). */
export function ServingsNote({ day, nameVi }: { day: MealPlanDay; nameVi?: (recipeId: number, en: string) => string | null }) {
  if (changedServings(day).length === 0) return null;
  return (
    <div className="small servings-note" data-adjustment>
      <p>
        {t('Servings changed from the suggestion:')}{' '}
        {changedServingsText(day, (item) => nameVi?.(item.recipeId, item.recipeName) ?? item.recipeName)}.
      </p>
      <p className="warn">{t(ADJUSTED_PORTIONS_WARNING)}</p>
    </div>
  );
}

/** Ch.119: the short result of a day, for its tab. */
export function dayState(day: MealPlanDay): { text: string; ok: boolean | null } {
  if (!day.nutrition || day.nutrition.withinTargets === null) {
    return day.withinTolerance
      ? { text: t('Calories on target'), ok: null }
      : { text: t('Off target: {targets}', { targets: missedTargets(day).join(', ') }), ok: false };
  }
  const missed = missedTargets(day);
  return missed.length === 0
    ? { text: t('All targets met'), ok: true }
    : { text: t('Off target: {targets}', { targets: missed.join(', ') }), ok: false };
}

/**
 * Ch.119 (D+): one tab per day with its calories and result, so a long plan
 * shows one day at a time. Arrow keys move between tabs (WAI-ARIA tabs pattern).
 */
/** Ch.154-155: show one day from its tab: select it, bring the tabs into view and focus the tab. */
function showDay(days: MealPlanDay[], index: number, onSelect: (index: number) => void) {
  onSelect(index);
  requestAnimationFrame(() => {
    const tab = document.getElementById(`day-tab-${days[index].dayIndex}`);
    tab?.closest('.day-tabs')?.scrollIntoView?.({ block: 'start' });
    tab?.focus({ preventScroll: true });
  });
}

/**
 * Ch.154: the day before and the day after at the end of a day, so a long plan read on a phone needs no
 * scrolling back up to the tabs. Moving shows the new day from its tab, which gets the focus.
 */
export function DayPager({ days, index, onSelect }: {
  days: MealPlanDay[]; index: number; onSelect: (index: number) => void;
}) {
  const go = (next: number) => showDay(days, next, onSelect);
  return (
    <nav className="day-pager" aria-label={t('Other days')} data-day-pager>
      {index > 0 && (
        <button type="button" className="link" onClick={() => go(index - 1)}>
          <span aria-hidden="true">← </span>{t('Day {n}', { n: days[index - 1].dayIndex + 1 })}
        </button>
      )}
      {index < days.length - 1 && (
        <button type="button" className="link day-pager-next" onClick={() => go(index + 1)}>
          {t('Day {n}', { n: days[index + 1].dayIndex + 1 })}<span aria-hidden="true"> →</span>
        </button>
      )}
    </nav>
  );
}

/** Ch.166: above this many days the tabs are grouped by week (up to 14, all of them are shown as before). */
const WEEKS_FROM_DAYS = 14;

/** Ch.166: the weeks of a long plan, counted from its first day; choosing one shows that week's first day. */
function WeekPicker({ days, week, onSelect }: { days: MealPlanDay[]; week: number; onSelect: (index: number) => void }) {
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, i) => days.slice(i * 7, i * 7 + 7));
  return (
    <div className="week-picker" role="group" aria-label={t('Weeks of the plan')} data-week-picker>
      {weeks.map((list, i) => {
        const missed = list.filter((day) => dayState(day).ok === false).length;
        return (
          <button key={list[0].dayIndex} type="button" aria-pressed={i === week} className={i === week ? 'week selected' : 'week'}
            onClick={() => { if (i !== week) onSelect(i * 7); }}>
            <b>{t('Week {n}', { n: i + 1 })}</b>{' '}
            <span>
              {list.length === 1
                ? t('Day {n}', { n: list[0].dayIndex + 1 })
                : t('Days {from}–{to}', { from: list[0].dayIndex + 1, to: list[list.length - 1].dayIndex + 1 })}
            </span>
            {missed > 0 && <span className="day-tab-state warn">{t('{n} off target', { n: missed })}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function DayTabs({ days, selected, onSelect }: {
  days: MealPlanDay[]; selected: number; onSelect: (index: number) => void;
}) {
  const move = (index: number) => {
    const next = (index + days.length) % days.length;
    onSelect(next);
    const tabId = `day-tab-${days[next].dayIndex}`;
    const tab = document.getElementById(tabId);
    if (tab) tab.focus();
    else requestAnimationFrame(() => document.getElementById(tabId)?.focus()); // Ch.166: a day of another week
  };
  // Ch.166: a plan longer than two weeks shows the tabs of one week; the weeks are chosen above them.
  const byWeek = days.length > WEEKS_FROM_DAYS;
  const week = byWeek ? Math.floor(selected / 7) : 0;
  const shown = byWeek ? days.slice(week * 7, week * 7 + 7) : days;
  // Ch.145: on a phone the tabs scroll sideways; keep the chosen day in view (also when opened from a link).
  const selectedIndex = days[selected]?.dayIndex;
  useEffect(() => {
    // Only the strip scrolls, never the page (scrollIntoView could move the page down on opening).
    const tab = document.getElementById(`day-tab-${selectedIndex}`);
    const strip = tab?.parentElement;
    if (!tab || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect();
    const own = tab.getBoundingClientRect();
    if (own.left < box.left || own.right > box.right) {
      strip.scrollLeft += own.left - box.left - (box.width - own.width) / 2;
    }
  }, [selectedIndex]);
  // Ch.155: N and P move to the next and previous day (not while typing, not in a dialog).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
      const key = e.key.toLowerCase();
      if (key !== 'n' && key !== 'p') return;
      const target = e.target instanceof Element ? e.target : null;
      // Ch.156 (WCAG 2.1.4): only while focus is on a day tab or in a day, so a single key never acts elsewhere.
      if (!target?.closest('[role="tablist"], .day-panel')) return;
      if (target.closest('input, select, textarea, [contenteditable="true"], [role="dialog"]')) return;
      if (document.body.classList.contains('cooking-open')) return;
      const next = key === 'n' ? selected + 1 : selected - 1;
      if (next < 0 || next >= days.length) return;
      e.preventDefault();
      showDay(days, next, onSelect);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [days, selected, onSelect]);
  // Ch.148 (round 2): whether the strip scrolls and is at its end, for the fade at its edge.
  const stripRef = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ scrolls: false, atEnd: false });
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => setEdge({
      scrolls: strip.scrollWidth > strip.clientWidth + 1,
      atEnd: strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4,
    });
    measure();
    strip.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => { strip.removeEventListener('scroll', measure); window.removeEventListener('resize', measure); };
  }, [days.length, week]);
  return (
    <>
    {byWeek && <WeekPicker days={days} week={week} onSelect={onSelect} />}
    {days.length > 3 && (
      <p className="day-position" aria-hidden="true">{t('Day {n} of {all}', { n: selected + 1, all: days.length })}</p>
    )}
    <div ref={stripRef} className={`day-tabs${byWeek ? ' by-week' : ''}${edge.scrolls ? ' scrolls' : ''}${edge.atEnd ? ' at-end' : ''}`}
      role="tablist" aria-label={t('Days of the plan')}>
      {shown.map((day, k) => {
        const i = week * 7 + k;
        const state = dayState(day);
        return (
          <button key={day.dayIndex} type="button" role="tab" id={`day-tab-${day.dayIndex}`}
            aria-controls={`day-panel-${day.dayIndex}`} aria-selected={i === selected} tabIndex={i === selected ? 0 : -1}
            className={i === selected ? 'day-tab selected' : 'day-tab'} title={state.text} onClick={() => onSelect(i)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') { e.preventDefault(); move(i + 1); }
              else if (e.key === 'ArrowLeft') { e.preventDefault(); move(i - 1); }
              else if (e.key === 'Home') { e.preventDefault(); move(0); }
              else if (e.key === 'End') { e.preventDefault(); move(days.length - 1); }
            }}>
            <span className="day-tab-head">
              <b>{t('Day {n}', { n: day.dayIndex + 1 })}</b>
              <span>{kcal(Math.round(day.totalCalories))}</span>
            </span>
            {/* Ch.147: a short word fits a phone tab; the day itself says which targets were missed. */}
            <span className={state.ok === false ? 'day-tab-state warn' : 'day-tab-state ok'}>
              {state.ok === false ? t('Off target') : state.ok ? t('On target') : state.text}
            </span>
          </button>
        );
      })}
    </div>
    {/* Ch.155: the keys, for a keyboard; not shown on touch screens (CSS). */}
    <p className="day-keys small muted" data-day-keys>{t('Keys on a day or its tab: N next day, P previous day.')}</p>
    </>
  );
}

/**
 * Ch.147: a long plan at a glance, one row per day, so the weak days of 14 can be found without opening every tab.
 * Folded by default; a row's button opens that day.
 */
export function PlanGlance({ days, onSelect }: { days: MealPlanDay[]; onSelect: (index: number) => void }) {
  return (
    <details className="plan-glance">
      <summary>{t('All {n} days at a glance', { n: days.length })}</summary>
      <table className="table glance">
        <thead><tr><th scope="col">{t('Day')}</th><th scope="col">{t('Calories')}</th><th scope="col">{t('Result')}</th></tr></thead>
        <tbody>
          {days.map((day, i) => {
            const state = dayState(day);
            return (
              <tr key={day.dayIndex}>
                <td>
                  <button type="button" className="link" onClick={() => onSelect(i)}>{t('Day {n}', { n: day.dayIndex + 1 })}</button>
                  <span className="muted small"> {dayMonthText(day.date)}</span>
                </td>
                <td className="num">{kcal(Math.round(day.totalCalories))}</td>
                {/* Ch.148: the full words on a wide screen, one short word on a phone. */}
                <td className={state.ok === false ? 'warn' : undefined}>
                  <span className="glance-long">{state.text}</span>
                  <span className="glance-short" aria-hidden="true">
                    {state.ok === false ? t('Off target') : state.ok ? t('Met') : t('Calories on target')}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

/** Ch.119: what the last change did, kept until the next change. */
export interface PlanChange {
  kind: 'dish' | 'side' | 'servings';
  dayIndex: number;
  /** Ch.148: the item that was swapped, so the swap can be undone. */
  itemId?: string;
  /** Dish swapped: recipe ids and English names before and after. */
  from?: { recipeId: number; name: string };
  to?: { recipeId: number; name: string };
  /** Side food swapped: names (English data, shown through sideText). */
  sideFrom?: string;
  sideTo?: string;
  kcalBefore: number;
}

const dayOfItem = (plan: MealPlan, itemId: string) =>
  plan.dayPlans.find((day) => day.items.some((item) => item.id === itemId))?.dayIndex ?? 0;

export function planChange(kind: PlanChange['kind'], before: MealPlan, after: MealPlan, dayIndex: number, ref: string): PlanChange | null {
  const old = before.dayPlans.find((day) => day.dayIndex === dayIndex);
  const now = after.dayPlans.find((day) => day.dayIndex === dayIndex);
  if (!old || !now) return null;
  const change: PlanChange = { kind, dayIndex, kcalBefore: old.totalCalories };
  if (kind === 'dish') {
    const a = old.items.find((item) => item.id === ref);
    const b = now.items.find((item) => item.id === ref);
    if (a && b) {
      change.itemId = ref;
      change.from = { recipeId: a.recipeId, name: a.recipeName };
      change.to = { recipeId: b.recipeId, name: b.recipeName };
    }
  } else if (kind === 'side') {
    const keys = new Set((old.sideFoods ?? []).map((side) => side.key));
    change.sideFrom = old.sideFoods?.find((side) => side.key === ref)?.name;
    change.sideTo = now.sideFoods?.find((side) => !keys.has(side.key))?.name;
  }
  return change;
}

/** "Day 2: Chicken curry replaced by Lentil curry. Day total 2,066 → 2,056 kcal. Every target met." */
export function ChangeNote({ change, plan, nameVi, onUndo, busy = false }: {
  change: PlanChange; plan: MealPlan; nameVi?: (recipeId: number, en: string) => string | null;
  /** Ch.148: puts the earlier dish back (dish swaps only). */
  onUndo?: () => void;
  busy?: boolean;
}) {
  const day = plan.dayPlans.find((d) => d.dayIndex === change.dayIndex);
  if (!day) return null;
  const dish = (d: { recipeId: number; name: string }) => nameVi?.(d.recipeId, d.name) ?? d.name;
  const n = change.dayIndex + 1;
  const what = change.kind === 'dish' && change.from && change.to
    ? t('Day {n}: {dish} replaced by {other}.', { n, dish: dish(change.from), other: dish(change.to) })
    : change.kind === 'side' && change.sideFrom && change.sideTo
      ? t('Day {n}: side food {dish} replaced by {other}.', { n, dish: sideText(change.sideFrom).text, other: sideText(change.sideTo).text })
      : t('Day {n}: servings changed.', { n });
  const state = dayState(day);
  return (
    <p className={state.ok === false ? 'change-note warn' : 'change-note'} role="status" data-change-note>
      <b>{what}</b>{' '}
      {t('Day total {before} → {after}.', { before: kcal(Math.round(change.kcalBefore)), after: kcal(Math.round(day.totalCalories)) })}{' '}
      {state.text}.
      {onUndo && change.kind === 'dish' && change.from && change.to && (
        <>
          {' '}
          <button type="button" className="link undo" disabled={busy} onClick={onUndo} data-undo-swap
            aria-label={t('Undo: put {dish} back', { dish: dish(change.from) })}>
            {t('Undo')}
          </button>
        </>
      )}
    </p>
  );
}

export function MealPlanDetailPage() {
  const id = useParams().id ?? '';
  // "Use again" (ch.125) goes from one plan to another: the open tool and the day shown belong to one plan.
  return <PlanDetail key={id} id={id} />;
}

function PlanDetail({ id }: { id: string }) {
  const { role } = useAuth();
  const isAccount = role === 'user' || role === 'admin';
  // Ch.169: the plan length of the tier now, so rebuild and reuse can say before a click that this plan is too long.
  const subscription = useSubscription(role === 'user');
  const queryClient = useQueryClient();
  // Set by the list's links and kept in the browser history; a new plan or a direct visit has none (page 1).
  const navState = useLocation().state as { listPage?: unknown; reused?: ReuseResult } | null;
  const listPage = pageFrom(String(navState?.listPage ?? ''));
  const plan = useQuery({ queryKey: ['meal-plan', id], queryFn: () => mealPlanApi.get(id) });
  // Loaded apart from the plan: without the recommendation service only the photos are missing.
  // Ch.114: servings and side foods are in the key too, so the day's vitamins and minerals follow them.
  const planShape = (plan.data?.dayPlans ?? []).map((day) => [
    ...day.items.map((item) => `${item.recipeId}x${item.servings}`),
    ...(day.sideFoods ?? []).map((side) => `${side.key}x${side.portions}`),
  ].join(',')).join('|');
  const photoList = useQuery({
    queryKey: ['meal-plan-photos', id, planShape],
    queryFn: () => mealPlanApi.photos(id),
    enabled: plan.isSuccess,
    placeholderData: keepPreviousData,
  });
  const photos = photoList.isError
    ? undefined
    : new Map(photoList.data?.items.map((photo) => [photo.recipeId, photo]));
  // Ch.117: dish names in Vietnamese; dishes not translated yet are translated in the background.
  const nameVi = useRecipeNames((plan.data?.dayPlans ?? []).flatMap((day) => day.items.map((item) => item.recipeId)));
  const [replacing, setReplacing] = useState<string | null>(null);
  // Ch.119: the day shown (when the plan has more than one) and what the last change did to it.
  const [selectedDay, setSelectedDay] = useState(0);
  const [change, setChange] = useState<PlanChange | null>(null);
  // Ch.124, ch.125: the open tool of the plan, the dishes ticked to keep, and what the last rebuild did.
  const [tool, setTool] = useState<PlanTool | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [rebuilt, setRebuilt] = useState<RebuiltMealPlan | null>(null);
  const openTool = (next: PlanTool | null) => { setTool(next); setKept([]); setRebuilt(null); setChange(null); };
  const applied = (kind: PlanChange['kind'], dayIndex: number, ref: string) => (updated: MealPlan) => {
    const before = queryClient.getQueryData<MealPlan>(['meal-plan', id]);
    setChange(before ? planChange(kind, before, updated, dayIndex, ref) : null);
    queryClient.setQueryData(['meal-plan', id], updated);
  };
  // The plan on screen is out of date (changed in another tab or device): load it again.
  const reloadIfChanged = (error: unknown) => {
    if (error instanceof ApiError && error.code === 'meal_plan_changed') {
      void queryClient.invalidateQueries({ queryKey: ['meal-plan', id] });
    }
    // Ch.121: the picked dish no longer fits: the list is asked for again.
    if (error instanceof ApiError && error.code === 'dish_choice_unavailable') {
      void queryClient.invalidateQueries({ queryKey: ['meal-plan-choices', id] });
    }
  };
  const replace = useMutation({
    // `undo` (ch.148): the earlier dish is put back through "Choose own dish"; it is checked like any choice.
    mutationFn: ({ itemId, recipeId, chosenRecipeId }: { itemId: string; recipeId: number; chosenRecipeId?: number; undo?: boolean }) =>
      chosenRecipeId === undefined
        ? mealPlanApi.replaceItem(id, itemId, recipeId)
        : mealPlanApi.replaceItem(id, itemId, recipeId, chosenRecipeId),
    // The two changes share one error box: a new change clears the other one's old error.
    onMutate: ({ itemId }) => { portions.reset(); replaceSide.reset(); setChange(null); setReplacing(itemId); },
    onError: reloadIfChanged,
    onSettled: () => setReplacing(null),
    onSuccess: (updated, { itemId }) => applied('dish', dayOfItem(updated, itemId), itemId)(updated),
  });
  // Ch.114: one side food swapped for another that keeps the day on target.
  const replaceSide = useMutation({
    mutationFn: ({ dayIndex, key }: { dayIndex: number; key: string }) =>
      mealPlanApi.replaceSideFood(id, dayIndex, key),
    onMutate: ({ dayIndex, key }) => { replace.reset(); portions.reset(); setChange(null); setReplacing(`side:${dayIndex}:${key}`); },
    onError: reloadIfChanged,
    onSettled: () => setReplacing(null),
    onSuccess: (updated, { dayIndex, key }) => applied('side', dayIndex, key)(updated),
  });
  // On by default (ch.94): the other dishes of the day get new portions to keep the day on target.
  const [adjustOthers, setAdjustOthers] = useState(true);
  const portions = useMutation({
    mutationFn: ({ itemId, servings, recipeId }: { itemId: string; servings: number; recipeId: number }) =>
      mealPlanApi.setServings(id, itemId, servings, recipeId, adjustOthers),
    onMutate: ({ itemId }) => { replace.reset(); replaceSide.reset(); setChange(null); setReplacing(itemId); },
    onError: reloadIfChanged,
    onSettled: () => setReplacing(null),
    onSuccess: (updated, { itemId }) => applied('servings', dayOfItem(updated, itemId), itemId)(updated),
  });

  if (plan.isLoading) return <p className="muted">{t('Loading…')}</p>;
  if (plan.error || !plan.data) return <ErrorBox error={plan.error ?? new Error('Meal plan not found.')} />;
  const p = plan.data;
  const shownDay = Math.min(selectedDay, p.dayPlans.length - 1);
  const tabs = p.dayPlans.length > 1;
  const tooLong = planTooLongNote(p.dayPlans.length, subscription.data);
  return (
    <section className="plan-detail">
      <p className="back"><Link to={listPage === 1 ? '/meal-plans' : `/meal-plans?page=${listPage}`}>{t('All meal plans')}</Link></p>
      {/* Ch.119 (D+): title and the daily target first (ch.147: the downloads moved after the days). */}
      <div className="plan-head">
        <div className="plan-head-main">
          <PageTitle>{p.name ?? t('Meal plan from {date}', { date: dateText(p.startDate) })}</PageTitle>
          <p className="meta">
            {p.name && <><span>{t('From {date}', { date: dateText(p.startDate) })}</span>{' '}</>}
            <span>{plural(p.days, '{n} day', '{n} days')} × {plural(p.mealsPerDay, '{n} meal', '{n} meals')}</span>{' '}
            <span>{label(p.goal)}</span>
          </p>
          <PlanSummary plan={p} onJump={tabs ? (i) => showDay(p.dayPlans, i, setSelectedDay) : undefined} />
          {p.note && <p className="plan-note" data-plan-note>{p.note}</p>}
        </div>
        <div className="plan-head-side">
          <p className="plan-kcal">
            <b>{num(p.targetDailyCalories)}</b>
            <span>{t('kcal a day, within ±5%')}</span>
          </p>
        </div>
      </div>
      {/* Ch.148: under the heading block, so opening it does not push the daily target down. */}
      {p.dayPlans.length > 3 && <PlanGlance days={p.dayPlans} onSelect={setSelectedDay} />}
      {isAccount && <PlanToolbar open={tool} onOpen={openTool} canRebuild={p.swapAvailable && p.nutritionTargets !== null} />}
      {tool === 'describe' && <DescribePanel plan={p} onDone={() => openTool(null)} />}
      {tool === 'reuse' && <ReusePanel plan={p} tooLong={tooLong} onCancel={() => openTool(null)} />}
      {navState?.reused && <ReuseNote result={navState.reused} />}
      {!p.swapAvailable && (
        <p className="small warn">
          {t('Dishes in this plan can’t be swapped: it was made before food restrictions were saved with each plan, so a new dish might not respect them. You can still change servings, or')}{' '}
          <Link to="/meal-plans">{t('create a new meal plan')}</Link>.
        </p>
      )}
      <DoctorWarning conditions={p.healthConditions ?? []} />
      {/* Right above the days: its ticks are in the tables below. */}
      {tool === 'rebuild' && (
        <RebuildPanel plan={p} kept={kept} shownDay={p.dayPlans[shownDay].dayIndex} tooLong={tooLong} onCancel={() => openTool(null)}
          onDone={(result) => {
            queryClient.setQueryData(['meal-plan', id], result.plan);
            void queryClient.invalidateQueries({ queryKey: ['overview'] });
            openTool(null);
            setRebuilt(result);
          }} />
      )}
      {tabs && <DayTabs days={p.dayPlans} selected={shownDay} onSelect={setSelectedDay} />}
      {replace.variables?.undo && replace.error instanceof ApiError && replace.error.code === 'dish_choice_unavailable' ? (
        <p className="error" role="alert" data-undo-failed>
          {t('The earlier dish can’t be put back: it no longer keeps this day on target. Swap again or choose a dish.')}
        </p>
      ) : <ErrorBox error={replace.error ?? portions.error ?? replaceSide.error} />}
      {rebuilt && !change && <RebuildNote result={rebuilt} />}
      {change && (
        <ChangeNote change={change} plan={p} nameVi={nameVi} busy={replacing !== null}
          onUndo={change.itemId && change.from && change.to && p.swapAvailable ? () => replace.mutate({
            itemId: change.itemId!, recipeId: change.to!.recipeId, chosenRecipeId: change.from!.recipeId, undo: true,
          }) : undefined} />
      )}
      {tool !== 'rebuild' && <label className="inline adjust-others">
        <input type="checkbox" checked={adjustOthers} onChange={(e) => setAdjustOthers(e.target.checked)} />
        {t('When I change servings, adjust the other dishes of that day to keep it on target')}
      </label>}
      {p.dayPlans.map((day, i) => (
        // Every day stays in the page (the file export and search in the page still see it); only one is shown.
        <div key={day.dayIndex} className="day-panel" id={`day-panel-${day.dayIndex}`}
          {...(tabs ? { role: 'tabpanel', 'aria-labelledby': `day-tab-${day.dayIndex}`, hidden: day.dayIndex !== p.dayPlans[shownDay].dayIndex } : {})}>
          <DayCard plan={p} day={day} photos={photos} replacing={replacing} nameVi={nameVi} marks={isAccount}
            keep={tool === 'rebuild' ? {
              ids: kept,
              toggle: (itemId) => setKept((ids) => (ids.includes(itemId) ? ids.filter((x) => x !== itemId) : [...ids, itemId])),
            } : undefined}
            micronutrients={photoList.isError || photoList.isPlaceholderData
              ? undefined
              : photoList.data?.micronutrients?.find((m) => m.dayIndex === day.dayIndex)}
            micronutrientNeeds={photoList.isError || photoList.isPlaceholderData ? undefined : photoList.data?.micronutrientNeeds}
            bloodTypeFoods={photoList.isError ? undefined : photoList.data?.bloodTypeFoods}
            limitedFoods={photoList.isError ? undefined : photoList.data?.limitedFoods}
            onReplace={(itemId, recipeId) => replace.mutate({ itemId, recipeId })}
            onChoose={(itemId, recipeId, chosenRecipeId) => replace.mutate({ itemId, recipeId, chosenRecipeId })}
            onReplaceSide={(key) => replaceSide.mutate({ dayIndex: day.dayIndex, key })}
            onServings={(itemId, servings, recipeId) => portions.mutate({ itemId, servings, recipeId })} />
          {tabs && <DayPager days={p.dayPlans} index={i} onSelect={setSelectedDay} />}
        </div>
      ))}
      {/* Ch.138: Free accounts that turned it on; the Backend answers "premium"/"off" otherwise and nothing is drawn.
          Ch.161 (user request): right under the days, before the downloads and the feedback, so it is seen. */}
      {role === 'user' && <SponsoredPlanBlock planId={p.id} />}
      {/* Ch.147: the downloads after the days, so the plan itself starts on the first screen.
          Ch.150 (U20): the read-only link is for accounts only (a Guest's plans stay with the Guest). */}
      <PlanExport plan={p}>{role === 'user' && <PlanShareBox planId={p.id} />}</PlanExport>
      {/* Ch.134: after the days, once the plan has been looked at. */}
      {isAccount && <PlanFeedbackBox planId={p.id} />}
      {/* Limits stay visible on every plan (principle 2), after the plan itself and without alarm colours. */}
      <AboutPlan plan={p} lead={<PlanConditions conditions={p.healthConditions ?? []} />}>
        {isAccount && <RatingsNote strategy={p.strategy} />}
        {!photoList.isError && !photoList.isPlaceholderData && photoList.data?.cuisineMatches && (
          <CuisineSummary matches={photoList.data.cuisineMatches} />
        )}
        {!photoList.isError && photoList.data?.bloodTypeFoods && (
          <BloodTypeNote type={photoList.data.bloodTypeFoods.bloodType} />
        )}
        <p className="small">
          {t('Food.com nutrition is per serving. A meal plan can use 0.25–2 servings per dish to get closer to the target (change it under the calories of each dish). Errors can be large for recipes with missing data.')}
        </p>
      </AboutPlan>
    </section>
  );
}

/**
 * Ch.150 (U20): a meal plan someone shared, read without signing in. The Backend leaves out the
 * owner's note, health conditions, potassium limit and blood type; nothing here can change the plan.
 */
export function SharedPlanPage() {
  const { token = '' } = useParams();
  const plan = useQuery({ queryKey: ['shared-plan', token], queryFn: () => sharedPlanApi.get(token), retry: false });
  const photoList = useQuery({
    queryKey: ['shared-plan-photos', token],
    queryFn: () => sharedPlanApi.photos(token),
    enabled: plan.isSuccess,
    retry: false,
  });
  const photos = photoList.isError ? undefined : new Map(photoList.data?.items.map((photo) => [photo.recipeId, photo]));
  const nameVi = useRecipeNames((plan.data?.dayPlans ?? []).flatMap((day) => day.items.map((item) => item.recipeId)));
  const [selectedDay, setSelectedDay] = useState(0);

  if (plan.isLoading) return <p className="muted">{t('Loading…')}</p>;
  if (plan.error || !plan.data) return <ErrorBox error={plan.error ?? new Error('Meal plan not found.')} />;
  const p = plan.data;
  const shownDay = Math.min(selectedDay, p.dayPlans.length - 1);
  const tabs = p.dayPlans.length > 1;
  return (
    <section className="plan-detail shared-plan" data-shared-plan>
      <p className="shared-banner small" role="note">
        {t('Someone shared this meal plan with you. You can read it, print it or add it to a calendar; it cannot be changed here.')}{' '}
        <Link to="/meal-plans">{t('Make your own meal plan')}</Link>
      </p>
      <div className="plan-head">
        <div className="plan-head-main">
          <PageTitle>{p.name ?? t('Meal plan from {date}', { date: dateText(p.startDate) })}</PageTitle>
          <p className="meta">
            {p.name && <><span>{t('From {date}', { date: dateText(p.startDate) })}</span>{' '}</>}
            <span>{plural(p.days, '{n} day', '{n} days')} × {plural(p.mealsPerDay, '{n} meal', '{n} meals')}</span>
          </p>
          <PlanSummary plan={p} onJump={tabs ? (i) => showDay(p.dayPlans, i, setSelectedDay) : undefined} />
        </div>
        <div className="plan-head-side">
          <p className="plan-kcal">
            <b>{num(p.targetDailyCalories)}</b>
            <span>{t('kcal a day, within ±5%')}</span>
          </p>
        </div>
      </div>
      {p.dayPlans.length > 3 && <PlanGlance days={p.dayPlans} onSelect={setSelectedDay} />}
      {tabs && <DayTabs days={p.dayPlans} selected={shownDay} onSelect={setSelectedDay} />}
      {p.dayPlans.map((day, i) => (
        <div key={day.dayIndex} className="day-panel" id={`day-panel-${day.dayIndex}`}
          {...(tabs ? { role: 'tabpanel', 'aria-labelledby': `day-tab-${day.dayIndex}`, hidden: day.dayIndex !== p.dayPlans[shownDay].dayIndex } : {})}>
          <DayCard plan={p} day={day} photos={photos} replacing={null} nameVi={nameVi} readOnly
            micronutrients={photoList.isError ? undefined : photoList.data?.micronutrients?.find((m) => m.dayIndex === day.dayIndex)}
            micronutrientNeeds={photoList.isError ? undefined : photoList.data?.micronutrientNeeds}
            onReplace={() => undefined} onServings={() => undefined} />
          {tabs && <DayPager days={p.dayPlans} index={i} onSelect={setSelectedDay} />}
        </div>
      ))}
      <PlanExport plan={p} />
      <AboutPlan plan={p} lead={
        <p className="small">
          {t('This plan was made for one person’s calorie target. Your own needs may differ: make your own plan to get yours.')}
        </p>
      } />
    </section>
  );
}
