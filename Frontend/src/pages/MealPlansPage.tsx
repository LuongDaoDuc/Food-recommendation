import { FormEvent, Fragment, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client';
import {
  CreateMealPlanInput, CuisineMatches, DishPhoto, MealPlan, MealPlanDay, mealPlanApi, OffTarget, profileApi,
  SERVING_OPTIONS,
} from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { errorText, planNotes } from '../errors';
import {
  compactPreferences, DEFAULT_HEALTH, EMPTY_PREFERENCES, HealthFields, PreferencesFields, RequiredNumberInput,
} from '../forms';
import { LivePlanBasis, PlanBasis, useLiveMetrics } from '../healthSummary';
import { PageTitle } from '../pageTitle';
import { pageFrom, Pager, usePage } from '../paging';
import { dateTime, ErrorBox, Field, kcal, label, servingsText } from '../ui';
import { DishIngredients } from './DishIngredients';

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function CreatePlanForm() {
  const { role } = useAuth();
  const isGuest = role === 'guest';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [days, setDays] = useState(3);
  const [mealsPerDay, setMealsPerDay] = useState(3);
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
    mutationFn: () => {
      const input: CreateMealPlanInput = { days, mealsPerDay };
      if (isGuest) {
        input.health = health;
        input.preferences = compactPreferences(prefs);
      }
      return mealPlanApi.create(input);
    },
    onSuccess: (plan) => {
      void queryClient.invalidateQueries({ queryKey: ['meal-plans'] });
      void queryClient.invalidateQueries({ queryKey: ['guest-session'] });
      navigate(`/meal-plans/${plan.id}`);
    },
  });

  const live = useLiveMetrics(health, isGuest);
  // The same problem is already shown above the button.
  const createError = live.error && create.error && errorText(live.error) === errorText(create.error)
    ? null : create.error;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <form className="card" onSubmit={submit}>
      <h3>New meal plan</h3>
      <div className="grid">
        <Field label="Number of days">
          <RequiredNumberInput min={1} max={7} value={days} onChange={setDays} />
        </Field>
        <Field label="Meals per day" hint="3 = breakfast/lunch/dinner; 4–6 add snacks.">
          <RequiredNumberInput min={3} max={6} value={mealsPerDay} onChange={setMealsPerDay} />
        </Field>
      </div>
      {isGuest ? (
        <>
          <HealthFields value={health} needs={live.state === 'ready' ? live.metrics : null} onChange={(next) => {
            setHealth(next);
            create.reset(); // an error about the earlier details no longer applies
          }} />
          <LivePlanBasis live={live} />
          <PreferencesFields value={prefs} onChange={setPrefs} />
          <p className="muted small">Guest: body metrics are used for this plan only and are not saved.</p>
        </>
      ) : noProfile ? (
        <p className="warn">
          You do not have a health profile yet. <Link to="/profile">Add one</Link> so your daily needs can be calculated.
        </p>
      ) : healthProfile.data ? (
        <>
          <PlanBasis input={healthProfile.data} metrics={healthProfile.data} />
          <p className="muted small">
            To change these details or your food preferences, edit your <Link to="/profile">profile</Link>.
          </p>
        </>
      ) : (
        <ErrorBox error={healthProfile.error} />
      )}
      <ErrorBox error={createError} />
      <button type="submit" className="primary" disabled={create.isPending || (!isGuest && !healthProfile.data)}>
        {create.isPending ? 'Creating meal plan…' : 'Create meal plan'}
      </button>
    </form>
  );
}


export function MealPlansPage() {
  const queryClient = useQueryClient();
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
    },
  });
  return (
    <section>
      <PageTitle>Meal plans</PageTitle>
      <CreatePlanForm />
      <h3>Your meal plans</h3>
      <ErrorBox error={list.error ?? remove.error} />
      {list.data?.total === 0 && <p className="muted">No meal plans yet. Create one with the form above.</p>}
      <table className="table plans">
        <tbody>
          {list.data?.items.map((p) => (
            <tr key={p.id}>
              <td><Link to={`/meal-plans/${p.id}`} state={{ listPage: page }}>From {p.startDate}</Link></td>
              <td>{plural(p.days, 'day')} × {plural(p.mealsPerDay, 'meal')}</td>
              <td>{kcal(p.targetDailyCalories)}/day</td>
              <td className="muted">{dateTime(p.createdAt)}</td>
              <td>
                <button type="button" className="link danger" disabled={remove.isPending}
                  onClick={() => { if (confirm('Delete this meal plan?')) remove.mutate(p.id); }}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pager name="Meal plan pages" page={page} data={list.data} busy={list.isFetching} go={go} />
    </section>
  );
}

/** A small photo next to a dish. The dish's own page has the source of a stand-in photo. */
function DishThumb({ photo }: { photo?: DishPhoto }) {
  const [failed, setFailed] = useState(false);
  // Not loaded yet: keep the space so the rows do not move.
  if (!photo) return <div className="dish-thumb" aria-hidden="true" />;
  const url = photo.imageUrl ?? photo.illustration?.url;
  if (!url || failed) return <div className="dish-thumb no-photo" aria-hidden="true">No photo</div>;
  return (
    <div className="dish-thumb-frame" data-dish-photo={photo.imageUrl ? 'own' : photo.illustration?.kind}>
      <img className="dish-thumb" src={url} alt="" loading="lazy" decoding="async"
        referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      {!photo.imageUrl && <span className="dish-thumb-label">Illustration</span>}
    </div>
  );
}

export function DayCard({ plan, day, photos, onReplace, replacing, onServings }: {
  plan: MealPlan; day: MealPlanDay; replacing: string | null;
  /** Photos by recipe id; absent when they could not be loaded. */
  photos?: Map<number, DishPhoto>;
  onReplace: (itemId: string, recipeId: number) => void;
  onServings: (itemId: string, servings: number, recipeId: number) => void;
}) {
  const n = day.nutrition;
  const t = plan.nutritionTargets;
  const off = (nutrient: OffTarget['nutrient']) =>
    n?.offTargets?.find((o) => o.nutrient === nutrient)?.direction;
  const missed = missedTargets(day);
  const [open, setOpen] = useState<string[]>([]);
  const toggle = (id: string) =>
    setOpen((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  return (
    <article className="card day">
      <header>
        <h3>Day {day.dayIndex + 1} <span className="muted small">{day.date}</span></h3>
        <span className={day.withinTolerance ? 'pill ok' : 'pill warn'}>
          {kcal(day.totalCalories)} / {kcal(day.targetCalories)} ({day.deviationPct > 0 ? '+' : ''}{day.deviationPct}%)
        </span>
      </header>
      <table className="table">
        <tbody>
          {day.items.map((item) => (
            <Fragment key={item.id}>
            <tr>
              <td>
                <div className="dish">
                  {/* Keyed by dish, so a photo that failed is not remembered for the dish that replaces it. */}
                  {photos && <DishThumb key={item.recipeId} photo={photos.get(item.recipeId)} />}
                  <div>
                    <span className="slot">{label(item.slot)}</span>
                    <Link to={`/recipes/${item.recipeId}`}>{item.recipeName}</Link>
                    {item.servings !== 1 && <span className="servings"> × {servingsText(item.servings)}</span>}
                    <button type="button" className="link small show-ingredients" aria-expanded={open.includes(item.id)}
                      aria-label={`${open.includes(item.id) ? 'Hide' : 'Show'} ingredients: ${item.recipeName}`}
                      onClick={() => toggle(item.id)}>
                      {open.includes(item.id) ? 'Hide ingredients' : 'Show ingredients'}
                    </button>
                  </div>
                </div>
              </td>
              <td title={item.caloriesPerServing !== null ? `${kcal(item.caloriesPerServing)} per serving` : undefined}>
                {kcal(item.calories)}
              </td>
              <td>
                <select aria-label={`Servings: ${item.recipeName}`} className="servings-select"
                  value={item.servings} disabled={replacing !== null}
                  onChange={(e) => onServings(item.id, Number(e.target.value), item.recipeId)}>
                  {SERVING_OPTIONS.map((s) => <option key={s} value={s}>{servingsText(s)}</option>)}
                </select>
              </td>
              {plan.swapAvailable && (
                <td>
                  <button type="button" className="link" disabled={replacing !== null} onClick={() => onReplace(item.id, item.recipeId)}>
                    {replacing === item.id ? 'Swapping…' : 'Swap dish'}
                  </button>
                </td>
              )}
            </tr>
            {open.includes(item.id) && (
              <tr className="dish-ingredients">
                <td colSpan={plan.swapAvailable ? 4 : 3}>
                  <DishIngredients recipeId={item.recipeId} name={item.recipeName} servings={item.servings} />
                </td>
              </tr>
            )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {n ? (
        <>
          <dl className="macros">
            <MacroBar name="Protein" value={n.proteinG} unit="g" min={t?.proteinG.min} max={t?.proteinG.max}
              upper={t?.proteinUpperLimitG} off={off('protein')} />
            <MacroBar name="Fat" value={n.fatG} unit="g" min={t?.fatG.min} max={t?.fatG.max} off={off('fat')} />
            <MacroBar name="Saturated fat" value={n.saturatedFatG} unit="g" min={t ? 0 : undefined} max={t?.saturatedFatMaxG}
              off={off('saturatedFat')} />
            <MacroBar name="Carbohydrate" value={n.carbohydrateG} unit="g" min={t?.carbohydrateG.min} max={t?.carbohydrateG.max}
              off={off('carbohydrate')} />
            <MacroBar name="Sodium" value={n.sodiumMg} unit="mg" min={t ? 0 : undefined} max={t?.sodiumMaxMg}
              off={off('sodium')} />
          </dl>
          {n.withinTargets !== null && (missed.length === 0 ? (
            <p className="small ok">✓ all targets met</p>
          ) : (
            <p className="small warn">
              Not all targets met: {missed.join(', ')}.{' '}
              {plan.swapAvailable ? 'Swap a dish or change servings.' : 'Change servings.'}
            </p>
          ))}
        </>
      ) : (
        <p className="small warn">
          Nutrition totals are not shown because at least one dish has incomplete nutrition data
          {t ? ', so this day can’t be checked against your nutrition targets.' : '.'}
        </p>
      )}
    </article>
  );
}

const NUTRIENT_TEXT: Record<OffTarget['nutrient'], string> = {
  protein: 'protein', fat: 'fat', carbohydrate: 'carbohydrate', saturatedFat: 'saturated fat', sodium: 'sodium',
};
const tooText = (direction: OffTarget['direction']) => (direction === 'below' ? 'too low' : 'too high');

/** Every target the day misses, calories (withinTolerance from the API) included. */
function missedTargets(day: MealPlanDay): string[] {
  const missed = (day.nutrition?.offTargets ?? [])
    .map((o) => `${NUTRIENT_TEXT[o.nutrient]} ${tooText(o.direction)}`);
  return day.withinTolerance
    ? missed
    : [`calories ${tooText(day.totalCalories < day.targetCalories ? 'below' : 'above')}`, ...missed];
}

/**
 * One nutrient of a day: the shaded band is the target range, the tick is the
 * day's value. The bar is decorative; the same numbers are in the text.
 * Whether the value is off target comes from the Backend (`off`): the amounts
 * here are rounded, and protein may go past its range up to `upper`.
 */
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
      <dt>{name} <b>{value} {unit}</b></dt>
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
            {min === 0 ? `limit ${max} ${unit}` : `target ${min}–${max} ${unit}`}
            {aboveRange && `, up to ${upper} ${unit} is fine`}
            {/* A rounded amount can equal the limit it is past. */}
            {out && `, ${value === limit ? 'just ' : ''}${off}`}
          </span>
        )}
      </dd>
    </div>
  );
}

/** "middle_eastern" -> "Middle Eastern" */
const cuisineName = (cuisine: string) =>
  cuisine.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');

/** Says how many dishes match the favourite cuisines and where there were too few. */
export function CuisineSummary({ matches }: { matches: CuisineMatches }) {
  const missing = matches.cuisines.filter((c) => c.dishes === 0).map((c) => cuisineName(c.cuisine));
  const short = matches.slots.filter((s) => s.matching < s.dishes);
  return (
    <div className="small" data-cuisine-summary>
      <p>
        Favourite cuisines in this plan:{' '}
        {matches.cuisines.map((c) => `${cuisineName(c.cuisine)} ${plural(c.dishes, 'dish', 'dishes')}`).join(', ')}.
        {matches.cuisines.length > 1 && ' A dish can count for more than one cuisine.'}
      </p>
      {(missing.length > 0 || short.length > 0) && (
        <p className="warn">
          {missing.length > 0 && `No dishes: ${missing.join(', ')}. `}
          {short.length > 0 && `Dishes from other cuisines: ${short
            .map((s) => `${label(s.slot)} ${s.dishes - s.matching} of ${s.dishes}`).join(', ')}. `}
          Either too few recipes fit, or other dishes were needed for your calorie and nutrition targets.
        </p>
      )}
    </div>
  );
}

export function MealPlanDetailPage() {
  const id = useParams().id ?? '';
  const queryClient = useQueryClient();
  // Set by the list's links and kept in the browser history; a new plan or a direct visit has none (page 1).
  const listPage = pageFrom(String((useLocation().state as { listPage?: unknown } | null)?.listPage ?? ''));
  const plan = useQuery({ queryKey: ['meal-plan', id], queryFn: () => mealPlanApi.get(id) });
  // Loaded apart from the plan: without the recommendation service only the photos are missing.
  const recipeIds = [...new Set(plan.data?.dayPlans.flatMap((day) => day.items.map((item) => item.recipeId)))].sort();
  const photoList = useQuery({
    queryKey: ['meal-plan-photos', id, recipeIds.join()],
    queryFn: () => mealPlanApi.photos(id),
    enabled: plan.isSuccess,
    placeholderData: keepPreviousData,
  });
  const photos = photoList.isError
    ? undefined
    : new Map(photoList.data?.items.map((photo) => [photo.recipeId, photo]));
  const [replacing, setReplacing] = useState<string | null>(null);
  // The plan on screen is out of date (changed in another tab or device): load it again.
  const reloadIfChanged = (error: unknown) => {
    if (error instanceof ApiError && error.code === 'meal_plan_changed') {
      void queryClient.invalidateQueries({ queryKey: ['meal-plan', id] });
    }
  };
  const replace = useMutation({
    mutationFn: ({ itemId, recipeId }: { itemId: string; recipeId: number }) =>
      mealPlanApi.replaceItem(id, itemId, recipeId),
    // The two changes share one error box: a new change clears the other one's old error.
    onMutate: ({ itemId }) => { portions.reset(); setReplacing(itemId); },
    onError: reloadIfChanged,
    onSettled: () => setReplacing(null),
    onSuccess: (updated) => queryClient.setQueryData(['meal-plan', id], updated),
  });
  const portions = useMutation({
    mutationFn: ({ itemId, servings, recipeId }: { itemId: string; servings: number; recipeId: number }) =>
      mealPlanApi.setServings(id, itemId, servings, recipeId),
    onMutate: ({ itemId }) => { replace.reset(); setReplacing(itemId); },
    onError: reloadIfChanged,
    onSettled: () => setReplacing(null),
    onSuccess: (updated) => queryClient.setQueryData(['meal-plan', id], updated),
  });

  if (plan.isLoading) return <p className="muted">Loading…</p>;
  if (plan.error || !plan.data) return <ErrorBox error={plan.error ?? new Error('Meal plan not found.')} />;
  const p = plan.data;
  return (
    <section>
      <p className="back"><Link to={listPage === 1 ? '/meal-plans' : `/meal-plans?page=${listPage}`}>All meal plans</Link></p>
      <PageTitle>{`Meal plan from ${p.startDate}`}</PageTitle>
      <p className="meta">
        <span>{plural(p.days, 'day')} × {plural(p.mealsPerDay, 'meal')}</span>{' '}
        <span>target {kcal(p.targetDailyCalories)}/day</span>{' '}
        <span>{label(p.goal)}</span>
      </p>
      {p.notes.length > 0 && (
        <ul className="notes">{planNotes(p.noteCodes, p.notes).map((note) => <li key={note}>{note}</li>)}</ul>
      )}
      {!p.swapAvailable && (
        <p className="small warn">
          Dishes in this plan can’t be swapped: it was made before food restrictions were saved with each plan, so a
          new dish might not respect them. You can still change servings, or <Link to="/meal-plans">create a new meal plan</Link>.
        </p>
      )}
      {!photoList.isError && !photoList.isPlaceholderData && photoList.data?.cuisineMatches && (
        <CuisineSummary matches={photoList.data.cuisineMatches} />
      )}
      <ErrorBox error={replace.error ?? portions.error} />
      {p.dayPlans.map((day) => (
        <DayCard key={day.dayIndex} plan={p} day={day} photos={photos} replacing={replacing}
          onReplace={(itemId, recipeId) => replace.mutate({ itemId, recipeId })}
          onServings={(itemId, servings, recipeId) => portions.mutate({ itemId, servings, recipeId })} />
      ))}
      <p className="muted small">
        Food.com nutrition is per serving; a meal plan can use 0.5–2 servings per dish to get closer to the target
        (change it in the servings column). Errors can be large for recipes with missing data.
      </p>
    </section>
  );
}
