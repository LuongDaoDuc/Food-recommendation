/**
 * Ch.125: a stored plan worked on again. `rebuildDays` keeps the dishes the
 * person chose and plans the rest again; `reuseDays` takes an old plan to a new
 * date. Both use the planner of a new plan (plan-builder.ts) and judge a day as
 * the plan page shows it, so no target, restriction or upper limit is looser
 * here than in a new plan.
 */
import { RecipeSummary } from '../ml/ml.types';
import { InsufficientCandidatesError, itemAsEaten, PlannedItem, PreviousDishes, scaleRecipe } from './meal-planner';
import { addSideUsage, buildDays, BuiltDay, CandidateSource, chooseDaySides, PlanBasis } from './plan-builder';
import { DishRow, judgeDay, plannedItemData } from './plan-items';
import { dayPotassium, POTASSIUM_STATUSES } from './potassium-limit';
import { storedSideRecipe, type StoredSideFood } from './side-foods';

/** A dish of the stored plan with the recipe data the planner needs. */
export interface KnownDish {
  position: number;
  recipe: RecipeSummary;
  servings: number;
}

export interface StoredDay {
  dayIndex: number;
  dishes: KnownDish[];
  /** The same dishes as stored, for judging the day as it is now. */
  rows: DishRow[];
  sides: StoredSideFood[];
}

/** Candidate lists asked for twice with the same question are fetched once. */
export function rememberCandidates(source: CandidateSource): CandidateSource {
  const answers = new Map<string, Promise<RecipeSummary[]>>();
  return {
    profileRecommendations(payload) {
      const key = JSON.stringify(payload);
      let answer = answers.get(key);
      if (!answer) {
        answer = source.profileRecommendations(payload);
        answers.set(key, answer);
        // A failed question may be asked again.
        answer.catch(() => answers.delete(key));
      }
      return answer;
    },
  };
}

export interface RebuiltDay extends BuiltDay {
  dayIndex: number;
}

const usageOf = (days: ReadonlyArray<{ sides: readonly Pick<StoredSideFood, 'key'>[] }>) => {
  const usage = new Map<string, number>();
  for (const day of days) addSideUsage(usage, day.sides);
  return usage;
};

const builtPotassium = (built: BuiltDay, limitMg: number) =>
  dayPotassium([...built.day.items.map(itemAsEaten), ...(built.sides ?? []).map(storedSideRecipe)], limitMg);

const rowsOf = (items: readonly PlannedItem[]): DishRow[] => items.map(plannedItemData);

/**
 * The chosen days planned again around the kept dishes (same recipe, same
 * servings). None of the plan's other current dishes comes back, so every meal
 * that is not kept changes. A day is taken only when it meets every target, or
 * when the day was off target already and the new one is no further off;
 * otherwise the day stays as it was (`unchanged`).
 */
export async function rebuildDays(
  source: CandidateSource,
  basis: PlanBasis,
  plan: readonly StoredDay[],
  request: { dayIndexes: readonly number[]; keep: (dayIndex: number, position: number) => boolean; previous: PreviousDishes | null },
): Promise<{ changed: RebuiltDay[]; unchanged: number[] }> {
  const redo = plan.filter((day) => request.dayIndexes.includes(day.dayIndex));
  const others = plan.filter((day) => !request.dayIndexes.includes(day.dayIndex));
  const kept = (day: StoredDay) => day.dishes.filter((dish) => request.keep(day.dayIndex, dish.position));
  const usedElsewhere = [
    ...others.flatMap((day) => day.dishes),
    ...redo.flatMap((day) => day.dishes.filter((dish) => !request.keep(day.dayIndex, dish.position))),
  ].map((dish) => dish.recipe);
  const built = await buildDays(source, basis, {
    days: redo.length,
    previous: request.previous,
    locked: redo.map(kept),
    usedElsewhere,
    sideUsage: usageOf(others),
  });
  const accepts = (day: StoredDay, next: BuiltDay) => {
    const after = judgeDay(rowsOf(next.day.items), next.sides ?? [], basis.dailyCalories, basis.targets);
    // Ch.129: never further from a doctor's potassium limit than the day is now.
    const limitMg = basis.potassiumLimitMg;
    if (limitMg) {
      const now = dayPotassium([...day.dishes.map((dish) => scaleRecipe(dish.recipe, dish.servings)), ...day.sides.map(storedSideRecipe)], limitMg);
      const then = builtPotassium(next, limitMg);
      if (POTASSIUM_STATUSES.indexOf(then.status) > POTASSIUM_STATUSES.indexOf(now.status)) return false;
      if (then.status === 'above' && then.mg > now.mg) return false;
    }
    if (after.onTarget) return true;
    const before = judgeDay(day.rows, day.sides, basis.dailyCalories, basis.targets);
    return !before.onTarget && after.penalty <= before.penalty + 1e-9;
  };
  let taken = redo.map((day, index) => accepts(day, built[index]));
  if (taken.includes(false) && taken.includes(true)) {
    // Days that stay keep their side foods, which count towards the two days each food may be on.
    const usage = usageOf([...others, ...redo.filter((_, index) => !taken[index])]);
    taken = redo.map((day, index) => {
      if (!taken[index]) return false;
      const next = { day: built[index].day, sides: chooseDaySides(basis, built[index].day, usage) };
      const ok = accepts(day, next);
      if (ok) built[index] = next;
      addSideUsage(usage, (ok ? next.sides : day.sides) ?? []);
      return ok;
    });
  }
  return {
    changed: redo.flatMap((day, index) => (taken[index] ? [{ ...built[index], dayIndex: day.dayIndex }] : [])),
    unchanged: redo.filter((_, index) => !taken[index]).map((day) => day.dayIndex),
  };
}

/** Why a dish of the old plan is not in the new one. */
/** Ch.131: hidden = an administrator hid the recipe after a report. */
export type ReplacedReason = 'restrictions' | 'blocked' | 'condition' | 'unavailable' | 'targets' | 'hidden';

export interface ReusedPlan {
  days: BuiltDay[];
  keptDishes: number;
  servingsChanged: number;
  replaced: Array<{ dayIndex: number; position: number; reason: ReplacedReason }>;
}

/** One way to plan a day of an old plan again, from the smallest change to the largest. */
interface Attempt { dishes: KnownDish[]; servingsFree: boolean }

/**
 * An old plan for today's needs. Dishes that may not be eaten any more
 * (`refused`) are replaced; every other dish stays when its day can meet
 * today's targets. Per day the smallest change that meets every target is
 * taken: the same portions, then other portions, then one more dish replaced,
 * then every dish. When none does, the closest one, as in a new plan.
 */
export async function reuseDays(
  source: CandidateSource,
  basis: PlanBasis,
  plan: ReadonlyArray<{ dishes: KnownDish[]; refused: ReadonlyArray<{ position: number; reason: ReplacedReason }> }>,
): Promise<ReusedPlan> {
  const remembered = rememberCandidates(source);
  const result: BuiltDay[] = [];
  for (const [index, day] of plan.entries()) {
    const attempts: Attempt[] = [
      { dishes: day.dishes, servingsFree: false },
      { dishes: day.dishes, servingsFree: true },
      ...(day.dishes.length > 1
        ? day.dishes.map((left) => ({ dishes: day.dishes.filter((dish) => dish !== left), servingsFree: true }))
        : []),
      { dishes: [], servingsFree: true },
    ];
    const usedElsewhere = [
      ...result.flatMap((built) => built.day.items.map((item) => item.recipe)),
      ...plan.slice(index + 1).flatMap((later) => later.dishes.map((dish) => dish.recipe)),
    ];
    const sideUsage = usageOf(result.map((built) => ({ sides: built.sides ?? [] })));
    let best: { built: BuiltDay; penalty: number; status: number } | null = null;
    let failure: unknown;
    for (const attempt of attempts) {
      let built: BuiltDay;
      try {
        [built] = await buildDays(remembered, basis, {
          days: 1,
          previous: null,
          locked: [attempt.dishes],
          lockedServingsFree: attempt.servingsFree,
          usedElsewhere,
          sideUsage,
        });
      } catch (error) {
        if (!(error instanceof InsufficientCandidatesError)) throw error;
        failure = error;
        continue;
      }
      const { onTarget, penalty } = judgeDay(rowsOf(built.day.items), built.sides ?? [], basis.dailyCalories, basis.targets);
      // Ch.129: with a doctor's potassium limit, the smallest change that keeps it as well.
      const status = basis.potassiumLimitMg ? POTASSIUM_STATUSES.indexOf(builtPotassium(built, basis.potassiumLimitMg).status) : 0;
      if (onTarget && status === 0) {
        best = { built, penalty, status };
        break;
      }
      if (!best || status < best.status || (status === best.status && penalty < best.penalty - 1e-9)) best = { built, penalty, status };
    }
    if (!best) throw failure;
    result.push({ ...best.built, day: { ...best.built.day, dayIndex: index } });
  }
  const outcome: ReusedPlan = { days: result, keptDishes: 0, servingsChanged: 0, replaced: [] };
  plan.forEach((day, dayIndex) => {
    for (const { position, reason } of day.refused) outcome.replaced.push({ dayIndex, position, reason });
    for (const dish of day.dishes) {
      const now = result[dayIndex].day.items.find((item) => item.position === dish.position);
      if (now?.recipe.id !== dish.recipe.id) {
        outcome.replaced.push({ dayIndex, position: dish.position, reason: 'targets' });
      } else {
        outcome.keptDishes += 1;
        if (now.servings !== dish.servings) outcome.servingsChanged += 1;
      }
    }
  });
  outcome.replaced.sort((a, b) => a.dayIndex - b.dayIndex || a.position - b.position);
  return outcome;
}
