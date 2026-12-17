import { RecipeSummary } from '../ml/ml.types';
import {
  CandidateMode,
  dayMeetsTargets,
  InsufficientCandidatesError,
  keepTargetDays,
  NutritionTargets,
  planAvoidingPrevious,
  PlannedDay,
  planWithFallbacks,
  previousDishes,
  withoutPreviousDishes,
} from './meal-planner';

function recipe(id: number, name = `Recipe ${id}`): RecipeSummary {
  return {
    id, name, minutes: 30, category: 'main_dish', calories: 500,
    nutritionPdv: {}, dietary: {}, ingredients: [], tags: [], ratingsCount: 0,
  };
}

describe('dishes of the previous plan (ch.107)', () => {
  it('are left out by id and by normalised name', () => {
    const previous = previousDishes([
      { recipeId: 1, recipeName: 'Chicken Curry' },
      { recipeId: 2, recipeName: '' },
    ]);
    expect([...previous.names]).toEqual(['chicken curry']);
    const kept = withoutPreviousDishes(
      [recipe(1), recipe(2), recipe(3, '  chicken   CURRY '), recipe(4, 'Beef Stew'), recipe(5, '')],
      previous,
    );
    expect(kept.map((r) => r.id)).toEqual([4, 5]);
  });
});

describe('planWithFallbacks (ch.107)', () => {
  const plan: PlannedDay[] = [];

  it('widens only the slot that ran out: previous dishes back first, then any meal category', async () => {
    const calls: Array<[number, CandidateMode]> = [];
    let builds = 0;
    const result = await planWithFallbacks(
      2,
      true,
      async (position, mode) => {
        calls.push([position, mode]);
        return [recipe(position)];
      },
      () => {
        builds += 1;
        if (builds <= 2) throw new InsufficientCandidatesError('lunch', 1);
        return plan;
      },
    );
    expect(result.days).toBe(plan);
    expect(result.modes).toEqual(['avoid-previous', 'relaxed']);
    expect(calls).toEqual([[0, 'avoid-previous'], [1, 'avoid-previous'], [1, 'strict'], [1, 'relaxed']]);
  });

  it('without a previous plan starts from the strict list, as before ch.107', async () => {
    const modes: CandidateMode[] = [];
    await expect(
      planWithFallbacks(
        1,
        false,
        async (_position, mode) => {
          modes.push(mode);
          return [];
        },
        () => {
          throw new InsufficientCandidatesError('breakfast', 0);
        },
      ),
    ).rejects.toBeInstanceOf(InsufficientCandidatesError);
    expect(modes).toEqual(['strict', 'relaxed']);
  });

  it('passes other errors through', async () => {
    await expect(
      planWithFallbacks(1, true, async () => [], () => {
        throw new RangeError('days must be from 1 to 7.');
      }),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

/** A dish with published grams: 600 kcal, 30 g protein, 20 g fat, 75 g carbohydrate, 6 g fibre. */
function dish(id: number, protein = 30, name = `Dish ${id}`): RecipeSummary {
  return {
    ...recipe(id, name),
    calories: 600,
    nutrition: {
      proteinG: protein, fatG: 20, carbohydrateG: 75, saturatedFatG: 5, sodiumMg: 500, fiberG: 6, sugarG: 5,
    },
  } as RecipeSummary;
}

function day(dayIndex: number, dishes: RecipeSummary[], withinTolerance = true): PlannedDay {
  return {
    dayIndex, targetCalories: 1800, totalCalories: 1800, deviationPct: 0, withinTolerance,
    estimatedProteinG: null, nutrition: null,
    items: dishes.map((recipe, position) => ({
      position, slot: 'lunch', recipe, servings: 1, targetCalories: 600, score: 0,
    })) as PlannedDay['items'],
  };
}

const targets: NutritionTargets = {
  proteinG: { min: 80, max: 120 },
  fatG: { min: 40, max: 80 },
  carbohydrateG: { min: 180, max: 260 },
  saturatedFatMaxG: 20,
  sodiumMaxMg: 2300,
  fiberMinG: 15,
} as NutritionTargets;

describe('target guard (ch.107)', () => {
  const good = (a: number) => [dish(a), dish(a + 1), dish(a + 2)];
  const lowProtein = (a: number) => [dish(a, 10), dish(a + 1, 10), dish(a + 2, 10)];

  it('checks calories, every nutrient and fibre', () => {
    expect(dayMeetsTargets(day(0, good(1)), targets)).toBe(true);
    expect(dayMeetsTargets(day(0, good(1), false), targets)).toBe(false);
    expect(dayMeetsTargets(day(0, lowProtein(1)), targets)).toBe(false);
    const noFibre = good(1).map((r) => ({ ...r, nutrition: { ...r.nutrition!, fiberG: null } })) as RecipeSummary[];
    expect(dayMeetsTargets(day(0, noFibre), targets)).toBe(false);
  });

  it('takes a day from the plain plan only when that day meets the targets and repeats no dish', () => {
    const avoiding = [day(0, good(10)), day(1, lowProtein(20)), day(2, lowProtein(30))];
    // Day 1 of the plain plan is fine; day 2 would repeat dish 10, used on day 0.
    const plain = [day(0, good(40)), day(1, good(50)), day(2, [dish(10), dish(61), dish(62)])];
    const kept = keepTargetDays(avoiding, plain, targets);
    expect(kept.replacedDays).toEqual([1]);
    expect(kept.days.map((d) => d.items[0].recipe.id)).toEqual([10, 50, 30]);
  });

  it('builds the plain plan only when a day misses a target', async () => {
    const modes: string[] = [];
    const run = (days: PlannedDay[][]) => {
      let call = 0;
      return planAvoidingPrevious(1, true, async (_p, mode) => {
        modes.push(mode);
        return [];
      }, () => days[call++], targets);
    };
    const fine = await run([[day(0, good(1))]]);
    expect(fine).toMatchObject({ replacedDays: [], guardRan: false });
    expect(modes).toEqual(['avoid-previous']);

    modes.length = 0;
    const guarded = await run([[day(0, lowProtein(1))], [day(0, good(5))]]);
    expect(guarded).toMatchObject({ replacedDays: [0], guardRan: true });
    expect(guarded.days[0].items[0].recipe.id).toBe(5);
    expect(modes).toEqual(['avoid-previous', 'strict']);
  });
});
