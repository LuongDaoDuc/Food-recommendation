import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Principal } from '../auth/access';
import { GUEST_MAX_PLAN_DAYS, GuestSessionService } from '../auth/guest-session.service';
import { healthMetricsOrHttpError } from '../nutrition/health-metrics.http';
import { fiberSugarLimits } from '../nutrition/nutrition.calculator';
import {
  parsePlanPreferences,
  planPreferenceSnapshot,
  swapPreferenceFilters,
  toPreferenceFilters,
} from '../profiles/preference-filters';
import { RatingHistory } from '../recipes/ratings.service';
import { MealPlan, MealPlanItem, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { KeyedQueue } from '../common/keyed-queue';
import { withDatabase } from '../common/prisma-errors';
import { MlClientService } from '../ml/ml-client.service';
import { ESTIMATED_MICRONUTRIENTS, type EstimatedMicronutrient, MacroShares, PreferenceFilters, RecipeSummary } from '../ml/ml.types';
import {
  ADEQUATE_INTAKE, MICRONUTRIENT_AGE_GROUPS, MICRONUTRIENT_UPPER_LIMITS, UL_SCOPE, type UpperLimitScope,
} from '../nutrition/micronutrients';
import { ProfilesService } from '../profiles/profiles.service';
import { RatingsService } from '../recipes/ratings.service';
import { PrismaService } from '../prisma/prisma.service';
import { HealthCondition, withConditionExclusions } from '../nutrition/health-conditions';
import { BloodType, bloodTypeMatch, bloodTypePoints } from './blood-type-foods';
import { CONDITION_POINT_WEIGHT, conditionPoints, conditionsPreferDishes } from './condition-points';
import {
  CreateMealPlanDto,
  CuisineMatchesDto,
  ListMealPlansQueryDto,
  MealPlanDayDto,
  MealPlanDto,
  MealPlanItemChoicesDto,
  MealPlanItemDto,
  MealPlanListDto,
  MealPlanPhotosDto,
  MicronutrientNeedDto,
  PlanDayMicronutrientsDto,
  SetServingsDto,
} from './dto/meal-plan.dto';
import {
  buildMealPlan,
  CandidateMode,
  chooseReplacement,
  REPLACEMENT_CHOICES_MAX,
  ReplacementChoice,
  replacementChoices,
  chooseWithinCuisines,
  preferPointsDishes,
  preferPointsReplacement,
  DAILY_TOLERANCE,
  DayNutrition,
  InsufficientCandidatesError,
  ADJUSTABLE_SERVING_OPTIONS,
  isAdjustableServing,
  rebalanceServings,
  matchedCuisines,
  knownMicronutrients,
  scaleRecipe,
  SERVING_OPTIONS,
  targetMacroShares,
  nutrientsFromPdv,
  NutritionTargets,
  pdvForStorage,
  recipeFiberSugar,
  fiberSugarDay,
  PlannedDay,
  planMicronutrientGoals,
  splitMicronutrientRich,
  type MicronutrientGoals,
  planAvoidingPrevious,
  PREVIOUS_PLANS_AVOIDED,
  PreviousDishes,
  previousDishes,
  RELAXED_CATEGORIES,
  SLOT_CATEGORIES,
  SlotSpec,
  slotLayout,
  slotTargetCalories,
  summarizeNutrients,
  targetPenalty,
  withoutPreviousDishes,
  itemAsEaten,
  buildKnownPlan,
  mergeKnownDays,
  plainDayCheck,
} from './meal-planner';
import {
  allowedSideFoods,
  chooseSideFoods,
  daySideFoods,
  dishCalories,
  type ChosenSideFood,
  parseSideFoods,
  replacementSideFood,
  reserveTargets,
  sideFoodUsage,
  SIDE_FOOD_SHARE,
  sideFoodUpperLimits,
  storedSideRecipe,
  sideFoodTable,
  storeSideFoods,
  sideDayCheck,
  type StoredSideFood,
  type StoredSideFoods,
} from './side-foods';

const DAY_MS = 24 * 60 * 60 * 1000;
const PREFERRED_SIMILAR_LIMIT = 50;
const MACRO_CANDIDATES_PER_SLOT = 200;
/** Extra trusted candidates per slot richest in the person's vitamins and minerals (ch.110). */
// Held-out seed 20270118 (rule fixed beforehand): shortfall 0.388 -> 0.258, targets kept.
export const MICRONUTRIENT_RICH_CANDIDATES = 100;
/** Extra candidates per slot, shared by the favourite cuisines (ch.83); 7 days need at least 21 for 3 snacks a day. */
const CUISINE_CANDIDATES = 200;
const CUISINE_CANDIDATES_MIN = 25;
/** Ask the ML service to rank candidates by macro split (Report chapter 27). */
const MACRO_AWARE_RETRIEVAL = true;
/** Disclaimers on every plan; `code` lets the web client word them in its own UI text. */
const PLAN_NOTES = [
  {
    code: 'calorie_source',
    text: 'Calories come from Food.com recipe data (per serving as published, times the portions shown) and are estimates.',
  },
  {
    code: 'macro_estimate',
    text:
      'Macronutrient grams are the per-serving amounts published by Food.com; for recipes without them ' +
      'they are estimated from %DV (US FDA pre-2016 Daily Values).',
  },
  {
    code: 'dietary_flags_screening',
    text: 'Dietary flags are screened from ingredient names and are not an allergen guarantee; check ingredients.',
  },
  { code: 'not_medical_advice', text: 'This plan is general guidance, not medical or clinical nutrition advice.' },
];

/** ch.102: per day, dishes with a trusted estimate and the sum of their estimates (times servings). */
export function planDayMicronutrients(
  items: Array<Pick<MealPlanItem, 'dayIndex' | 'recipeId' | 'servings'>>,
  recipes: RecipeSummary[],
  sideFoods: StoredSideFoods | null = null,
): PlanDayMicronutrientsDto[] {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const days = [...new Set(items.map((item) => item.dayIndex))].sort((a, b) => a - b);
  return days.map((dayIndex) => {
    const eaten = items
      .filter((item) => item.dayIndex === dayIndex && byId.has(item.recipeId))
      .map((item) => scaleRecipe(byId.get(item.recipeId)!, item.servings));
    const { known } = knownMicronutrients(eaten);
    // ch.111: side foods add their USDA amounts (always known).
    const sides = daySideFoods(sideFoods, dayIndex).map(storedSideRecipe);
    const { amounts } = knownMicronutrients([...eaten, ...sides]);
    return {
      dayIndex,
      dishes: eaten.length,
      dishesWithEstimate: known,
      sideFoods: sides.length,
      estimatedFromDishesWithEstimate: Object.fromEntries(
        Object.entries(amounts).map(([key, value]) => [key, Math.round(value * 100) / 100]),
      ),
    };
  });
}

/**
 * ch.112 (user request): the needs a plan was made for, to show next to the
 * day's estimated amounts. From the goals stored with the side foods (ch.111);
 * null when there are none. Upper limits only where they apply to the whole
 * intake from food (UL_SCOPE 'total'), so vitamin A (preformed only) and the
 * others are never compared with an amount they do not cover.
 */
export function planMicronutrientNeeds(stored: StoredSideFoods | null): MicronutrientNeedDto[] | null {
  const goals = stored?.goals;
  if (!goals) return null;
  const limits = planUpperLimits(stored.upperLimits);
  return ESTIMATED_MICRONUTRIENTS
    .filter((nutrient) => typeof goals[nutrient] === 'number' && goals[nutrient]! > 0)
    .map((nutrient) => {
      const scope = UL_SCOPE[nutrient];
      const limit = scope === null ? null : limits[nutrient] ?? null;
      return {
        nutrient,
        need: goals[nutrient]!,
        kind: ADEQUATE_INTAKE.has(nutrient) ? 'ai' as const : 'rda' as const,
        upperLimit: scope === 'total' ? limit : null,
        // ch.114 (user request): every limit is shown, with the part of the intake it covers.
        upperLimitScope: limit === null ? null : scope as Exclude<UpperLimitScope, 'who_limit' | 'condition_limit'>,
        scopedUpperLimit: limit,
      };
    });
}

/**
 * ch.114: the DRI upper limits of the plan's age group. A plan stores only the
 * limits the side foods are checked against (sideFoodUpperLimits: total and
 * preformed vitamin A); the age group is the one whose table gives exactly
 * those values (the limits are the same for both sexes). A nutrient is filled
 * only when every matching age group gives it the same limit.
 */
export function planUpperLimits(
  stored: Partial<Record<EstimatedMicronutrient, number>>,
): Partial<Record<EstimatedMicronutrient, number>> {
  const keys = Object.keys(stored) as EstimatedMicronutrient[];
  if (keys.length === 0) return {};
  const groups = MICRONUTRIENT_AGE_GROUPS.filter((group) =>
    keys.every((key) => MICRONUTRIENT_UPPER_LIMITS[group][key] === stored[key]));
  const limits: Partial<Record<EstimatedMicronutrient, number>> = { ...stored };
  if (groups.length === 0) return limits;
  for (const nutrient of ESTIMATED_MICRONUTRIENTS) {
    if (limits[nutrient] !== undefined) continue;
    const values = new Set(groups.map((group) => MICRONUTRIENT_UPPER_LIMITS[group][nutrient]));
    const [value] = values;
    if (values.size === 1 && typeof value === 'number') limits[nutrient] = value;
  }
  return limits;
}

/**
 * Points a dish gets from the person's conditions and blood type (ch.122), or
 * null when neither prefers dishes. Blood type points only break ties.
 */
function dishPoints(
  conditions: readonly HealthCondition[],
  bloodType: BloodType | null,
  context: Parameters<typeof conditionPoints>[2],
): ((recipe: RecipeSummary) => number) | null {
  const preferred = conditionsPreferDishes(conditions);
  if (!preferred && !bloodType) return null;
  return (recipe) =>
    (preferred ? CONDITION_POINT_WEIGHT * conditionPoints(recipe, conditions, context) : 0)
    + (bloodType ? bloodTypePoints(recipe.ingredients, bloodType) : 0);
}

/** %DV columns of a stored item; exact equivalents of published grams when available. */
function itemPdv(recipe: RecipeSummary) {
  const pdv = pdvForStorage(recipe);
  return {
    proteinPdv: pdv.protein_pdv ?? null,
    fatPdv: pdv.total_fat_pdv ?? null,
    carbohydratesPdv: pdv.carbohydrates_pdv ?? null,
    saturatedFatPdv: pdv.saturated_fat_pdv ?? null,
    sodiumPdv: pdv.sodium_pdv ?? null,
    // Chapter 98: published grams per serving, advice only.
    ...recipeFiberSugar(recipe),
  };
}

/**
 * How the dishes of a plan spread over its favourite cuisines (ch.83). Cuisines
 * are named as in the profile. A dish the ML service does not know is left out
 * of every number, so it is never reported as "not matching".
 */
export function cuisineMatches(
  items: Array<{ recipeId: number; slot: string }>,
  recipes: RecipeSummary[],
  cuisines: string[],
): CuisineMatchesDto {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const known = items.filter((item) => byId.has(item.recipeId));
  const matches = (item: { recipeId: number }) => matchedCuisines(byId.get(item.recipeId)!, cuisines);
  return {
    cuisines: cuisines.map((cuisine) => ({
      cuisine: cuisine.replace(/-/g, '_'),
      dishes: known.filter((item) => matches(item).includes(cuisine)).length,
    })),
    slots: [...new Set(known.map((item) => item.slot))].map((slot) => {
      const mine = known.filter((item) => item.slot === slot);
      return { slot, dishes: mine.length, matching: mine.filter((item) => matches(item).length > 0).length };
    }),
  };
}

/**
 * The targets a stored plan is checked against. Plans made before fibre was a
 * target (ch.99) are checked on fibre too when every dish has published fibre
 * (plans of ch.98), with the minimum of their calorie target; older plans have
 * no fibre data and keep their targets as they were.
 */
export function planTargets(plan: PlanWithItems): NutritionTargets | null {
  const targets = (plan.nutritionTargets as unknown as NutritionTargets | null) ?? null;
  if (!targets || typeof targets.fiberMinG === 'number') return targets;
  if (plan.items.length === 0 || plan.items.some((item) => item.fiberG === null)) return targets;
  return { ...targets, fiberMinG: fiberSugarLimits(plan.targetDailyCalories).fiberMinG };
}

/** Day nutrition from stored plan items as eaten (same rules as the planner). */
/** Ch.108: one item's nutrients as eaten (servings included); null without complete %DV. */
function itemNutrition(item: MealPlanItem) {
  const n = nutrientsFromPdv({
    protein_pdv: item.proteinPdv,
    total_fat_pdv: item.fatPdv,
    carbohydrates_pdv: item.carbohydratesPdv,
    saturated_fat_pdv: item.saturatedFatPdv,
    sodium_pdv: item.sodiumPdv,
  });
  if (!n) return null;
  const r = (value: number) => Math.round(value * item.servings * 10) / 10;
  return {
    proteinG: r(n.proteinG),
    fatG: r(n.fatG),
    saturatedFatG: r(n.saturatedFatG),
    carbohydrateG: r(n.carbohydrateG),
    sodiumMg: Math.round(n.sodiumMg * item.servings),
  };
}

function nutritionFromItems(
  items: MealPlanItem[],
  targets: NutritionTargets | null,
  sides: StoredSideFood[] = [],
): DayNutrition | null {
  const total = { proteinG: 0, fatG: 0, carbohydrateG: 0, saturatedFatG: 0, sodiumMg: 0 };
  let fiberG: number | null = 0;
  for (const item of items) {
    const n = nutrientsFromPdv({
      protein_pdv: item.proteinPdv,
      total_fat_pdv: item.fatPdv,
      carbohydrates_pdv: item.carbohydratesPdv,
      saturated_fat_pdv: item.saturatedFatPdv,
      sodium_pdv: item.sodiumPdv,
    });
    if (!n) return null;
    const s = item.servings;
    total.proteinG += n.proteinG * s;
    total.fatG += n.fatG * s;
    total.carbohydrateG += n.carbohydrateG * s;
    total.saturatedFatG += n.saturatedFatG * s;
    total.sodiumMg += n.sodiumMg * s;
    fiberG = fiberG === null || item.fiberG === null ? null : fiberG + item.fiberG * s;
  }
  // ch.111: side foods count like dishes (amounts already for the portions eaten).
  for (const side of sides) {
    total.proteinG += side.proteinG;
    total.fatG += side.fatG;
    total.carbohydrateG += side.carbohydrateG;
    total.saturatedFatG += side.saturatedFatG;
    total.sodiumMg += side.sodiumMg;
    fiberG = fiberG === null ? null : fiberG + (side.fiberG ?? 0);
  }
  return summarizeNutrients({ ...total, fiberG }, targets);
}

type PlanWithItems = MealPlan & { items: MealPlanItem[] };

interface Replacement {
  recipe: RecipeSummary;
  score: number;
  servings: number;
}

/**
 * Candidates for one swap. Measured in chapter 34 (replace-item-experiment.ts,
 * held-out set 2): see Report/report_assets/replace_item_experiment_macro*.json.
 */
export const REPLACE_CANDIDATES = 200;

/** How often a swap chooses a dish again because the plan changed while it was choosing. */
const SWAP_ATTEMPTS = 3;
/** Ch.108: dishes remembered per plan item as swapped away (the newest are kept). */
export const REPLACED_HISTORY_MAX = 100;
/** Ch.114: side foods remembered per place as swapped away (the table has 95). */
export const SIDE_HISTORY_MAX = 100;

/** A plain lock-then-read transaction: each statement must see what other requests committed. */
const READ_COMMITTED = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

export const DEFAULT_TIME_ZONE = 'Asia/Ho_Chi_Minh';

/** "YYYY-MM-DD" of `now` in an IANA time zone. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** A stored plan item as a recipe summary (calories and %DV are all the swap needs). */
function itemAsRecipe(item: MealPlanItem): RecipeSummary {
  return {
    id: item.recipeId,
    name: item.recipeName,
    minutes: null,
    category: item.category,
    calories: item.calories,
    nutritionPdv: {
      protein_pdv: item.proteinPdv,
      total_fat_pdv: item.fatPdv,
      carbohydrates_pdv: item.carbohydratesPdv,
      saturated_fat_pdv: item.saturatedFatPdv,
      sodium_pdv: item.sodiumPdv,
    },
    // Only fibre and sugar are kept as grams (ch.98); the other nutrients come from the %DV above.
    nutrition: { fiberG: item.fiberG, sugarG: item.sugarG },
    dietary: {},
    ingredients: [],
    tags: [],
    ratingsCount: 0,
  } as unknown as RecipeSummary;
}

/** Ownership filter: every query is scoped to the caller (account or guest session). */
function ownerWhere(principal: Principal): { userId: string } | { guestSessionId: string } {
  return principal.kind === 'user'
    ? { userId: principal.userId }
    : { guestSessionId: principal.guestSessionId };
}

function findItem(plan: PlanWithItems, itemId: string): MealPlanItem {
  const item = plan.items.find((candidate) => candidate.id === itemId);
  if (!item) {
    throw new NotFoundException({ code: 'meal_plan_item_not_found', message: 'Meal plan item not found.' });
  }
  return item;
}

function planChanged(): ConflictException {
  return new ConflictException({
    code: 'meal_plan_changed',
    message: 'The meal plan was changed by another request; reload it and try again.',
  });
}

/** Plans stored before preference_filters existed (ch.58): their restrictions cannot be recovered. */
function filtersMissing(): ConflictException {
  return new ConflictException({
    code: 'meal_plan_filters_missing',
    message: 'This plan was made before its food restrictions were saved, so its dishes cannot be swapped safely; '
      + 'create a new plan.',
  });
}

/**
 * What the choice of a replacement depends on: every dish of the plan (no
 * dish twice) and the servings of the other dishes of the day (day totals).
 */
function swapInputs(plan: PlanWithItems, item: MealPlanItem): string {
  return plan.items
    .map((other) => {
      const counted = other.dayIndex === item.dayIndex && other.id !== item.id;
      const history = other.id === item.id ? other.replacedRecipeIds.join(',') : '';
      return `${other.id}:${other.recipeId}:${counted ? other.servings : ''}:${history}`;
    })
    .sort()
    .join('|');
}

/** Ch.114: no other side food keeps the day on its targets. */
/**
 * Ch.121: the day as the plan page will judge it after the item gets this
 * dish and the day these side foods (stored values, the same total and
 * nutrition as toDto): within ±DAILY_TOLERANCE and no target missed.
 */
export function dayKeptAfter(
  plan: PlanWithItems,
  item: MealPlanItem,
  choice: { recipe: RecipeSummary; servings: number },
  sides: StoredSideFood[],
  targets: NutritionTargets,
): boolean {
  const swapped = {
    ...item,
    recipeId: choice.recipe.id,
    recipeName: choice.recipe.name,
    calories: choice.recipe.calories,
    servings: choice.servings,
    ...itemPdv(choice.recipe),
  } as MealPlanItem;
  const items = [...plan.items.filter((other) => other.dayIndex === item.dayIndex && other.id !== item.id), swapped];
  const total = Math.round(
    items.reduce((sum, i) => sum + (i.calories ?? 0) * i.servings, 0)
    + sides.reduce((sum, side) => sum + side.calories, 0),
  );
  if (Math.abs(total - plan.targetDailyCalories) / plan.targetDailyCalories > DAILY_TOLERANCE) return false;
  // A day that cannot be checked (a dish without numbers) is judged on calories, as on the page.
  return nutritionFromItems(items, targets, sides)?.withinTargets !== false;
}

/** Ch.121b: whether the item's day meets every target now, as the plan page judges it. */
function dayOnPageTarget(plan: PlanWithItems, item: MealPlanItem, targets: NutritionTargets): boolean {
  const sides = daySideFoods(parseSideFoods(plan.sideFoods), item.dayIndex);
  return dayKeptAfter(plan, item, { recipe: itemAsRecipe(item), servings: item.servings }, sides, targets);
}

/** Ch.121b (user choice A): no other dish keeps a day that meets every target on target. */
function noDishKeepsTargets(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'no_dish_keeps_targets',
    message: 'No other dish keeps this day on every target. Keep this dish, or change servings.',
  });
}

/** Ch.121: the dish picked from the list no longer keeps the day on target (the plan or the filters changed). */
function dishChoiceUnavailable(): ConflictException {
  return new ConflictException({
    code: 'dish_choice_unavailable',
    message: 'This dish no longer keeps the day on target. Choose again.',
  });
}

function noAlternativeSideFood(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'no_alternative_side_food',
    message: 'No other side food keeps this day within its targets.',
  });
}

/** Ch.114: what a side food swap of one day depends on (its dishes and their servings). */
function dayInputs(plan: PlanWithItems, dayIndex: number): string {
  return plan.items
    .filter((item) => item.dayIndex === dayIndex)
    .map((item) => `${item.id}:${item.recipeId}:${item.servings}`)
    .sort()
    .join('|');
}

@Injectable()
export class MealPlansService {
  /** Swaps of one plan take turns, so each one is chosen for the plan it is stored in (ch.69). */
  private readonly swaps = new KeyedQueue();

  constructor(
    private readonly prisma: PrismaService,
    private readonly mlClient: MlClientService,
    private readonly profilesService: ProfilesService,
    private readonly ratingsService: RatingsService,
    private readonly guestSessions: GuestSessionService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Plan inputs of the caller: an account uses its stored health profile,
   * preferences and ratings; a guest sends body metrics and preferences in
   * the request (metrics are not stored; preferences are kept on the guest
   * session). The calorie target always comes from body metrics, so the
   * minimum intake, the goal rules and the nutrition targets apply to every
   * new plan (ch.84; before, a caller could send any 1000-5000 kcal).
   */
  private async planContext(principal: Principal, input: CreateMealPlanDto) {
    if (principal.kind === 'user') {
      if (input.health || input.preferences) {
        throw new BadRequestException({
          code: 'guest_fields_for_account',
          message: 'health and preferences are for guests; accounts use /me/health-profile and /me/profile.',
        });
      }
      const [health, { filters, bloodType, conditions }, history] = await Promise.all([
        this.profilesService.findHealthProfile(principal.userId),
        this.profilesService.planPreferences(principal.userId),
        this.ratingsService.history(principal.userId),
      ]);
      if (!health) throw this.healthRequired('Create a health profile first.');
      return {
        filters,
        bloodType,
        conditions,
        history,
        metrics: this.profilesService.healthMetrics(health, { checked: true }),
        goal: health.goal,
      };
    }
    if (!input.health) throw this.healthRequired('Send health (body metrics).');
    const metrics = healthMetricsOrHttpError(input.health);
    const preferences = JSON.parse(JSON.stringify(input.preferences ?? {})) as Prisma.InputJsonObject;
    await this.guestSessions.savePreferences(principal.guestSessionId, preferences);
    return {
      filters: withConditionExclusions(toPreferenceFilters(input.preferences ?? {}), metrics.conditions),
      bloodType: input.preferences?.bloodType ?? null,
      conditions: metrics.conditions,
      history: { liked: [], disliked: [], rated: [] } as RatingHistory,
      metrics,
      goal: input.health.goal as string,
    };
  }

  private healthRequired(message: string) {
    return new UnprocessableEntityException({ code: 'calorie_target_required', message });
  }

  async create(principal: Principal, input: CreateMealPlanDto): Promise<MealPlanDto> {
    // A guest plan fits in the 3-day trial (ch.93): checked before anything is stored.
    const maxDays = principal.kind === 'guest' ? GUEST_MAX_PLAN_DAYS : 7;
    const days = input.days ?? maxDays;
    if (days > maxDays) {
      throw new BadRequestException({
        code: 'guest_plan_too_long',
        message: `A guest meal plan has at most ${maxDays} days; create an account for up to 7.`,
        details: { maxDays },
      });
    }
    const mealsPerDay = input.mealsPerDay ?? 3;
    const { filters, bloodType, conditions, history, metrics, goal } = await this.planContext(principal, input);
    const { targetDailyCalories, macroTargets: macros } = metrics;
    const nutritionTargets: NutritionTargets = {
      proteinG: macros.proteinG,
      proteinUpperLimitG: macros.proteinUpperLimitG,
      fatG: macros.fatG,
      carbohydrateG: macros.carbohydrateG,
      saturatedFatMaxG: macros.saturatedFatMaxG,
      sodiumMaxMg: macros.sodiumMaxMg,
      // ch.99 (user decision): fibre is a target like the others.
      fiberMinG: macros.fiberMinG,
    };

    const preferred = new Set<number>(
      history.liked.length > 0
        ? (
            await this.mlClient.similarRecipes(
              history.liked.slice(0, 3),
              PREFERRED_SIMILAR_LIMIT,
            )
          ).map((recipe) => recipe.id)
        : [],
    );
    const layout = slotLayout(mealsPerDay);
    // A larger pool gives the macro balancing more options. Macro-plan
    // experiment (Report/report_assets/macro_plan_experiment*.json), days
    // meeting every target out of 56: 42 -> 120 candidates/slot 17 -> 39; with
    // the goal protein shares (25 % loss, 15 % gain) 120 -> 200 gave 38 -> 48.
    const perSlotLimit = Math.min(
      200,
      Math.max(MACRO_CANDIDATES_PER_SLOT, days * 6),
    );
    // ch.102 (user choice): vitamins and minerals are a secondary preference
    // (planner step 7); PLAN_MICRONUTRIENTS=0 plans as in ch.101.
    const micronutrientGoals = this.config.get<string>('PLAN_MICRONUTRIENTS', '1') === '0'
      ? undefined
      : planMicronutrientGoals(metrics.micronutrientTargets);
    // ch.107 (user choice): an account's new plan avoids the dishes of its
    // two latest plans; a slot falls back to them when too few dishes are
    // left, and a day that then misses a target is taken from the plan built
    // without avoiding them (keepTargetDays). Guests plan as before.
    // PLAN_AVOID_PREVIOUS=0 plans as in ch.106.
    const previous = await this.recentPlanDishes(principal);
    // ch.110: extra trusted candidates rich in the person's vitamins and
    // minerals, so step 7 has more to choose from; 0 = as ch.109c.
    const richCount = micronutrientGoals === undefined ? 0 : this.micronutrientRichCandidates();
    // ch.111 (user decision): the dishes get 90 % of the calories and of every
    // target; side foods (USDA) fill the rest, chosen for the vitamins and
    // minerals the dishes lack. No side food fits the filters (or
    // PLAN_SIDE_FOODS=0): the dishes get everything, as in ch.110.
    const sideFoodList = this.config.get<string>('PLAN_SIDE_FOODS', '1') === '0' ? [] : this.sideFoodsFor(filters);
    const withSides = sideFoodList.length > 0;
    const dishKcal = withSides ? dishCalories(targetDailyCalories) : targetDailyCalories;
    const dishTargets = withSides ? reserveTargets(nutritionTargets) : nutritionTargets;
    const fetchSlot = (position: number, mode: CandidateMode) => {
      const spec = layout[position];
      const fetched = this.fetchCandidates(spec, dishKcal, filters, {
        limit: perSlotLimit,
        exclude: mode === 'avoid-previous' && previous
          ? [...previous.ids, ...history.disliked]
          : history.disliked,
        relaxed: mode === 'relaxed',
        includeMicronutrients: micronutrientGoals !== undefined,
        micronutrientRich: richCount > 0 && micronutrientGoals
          ? { limit: richCount, needs: micronutrientGoals }
          : undefined,
        macroShares: MACRO_AWARE_RETRIEVAL
          ? targetMacroShares(dishTargets, dishKcal)
          : undefined,
      });
      return mode === 'avoid-previous' && previous
        ? fetched.then((recipes) => withoutPreviousDishes(recipes, previous))
        : fetched;
    };

    const mergeKnown = micronutrientGoals !== undefined
      && this.config.get<string>('PLAN_MERGE_KNOWN', '1') !== '0';
    let plannedDays: PlannedDay[];
    try {
      ({ days: plannedDays } = await planAvoidingPrevious(
        layout.length,
        previous !== null,
        fetchSlot,
        (fetched) => {
          const planInput = {
            targetDailyCalories: dishKcal,
            days,
            mealsPerDay,
            // ch.110: the micronutrient-rich candidates are offered in step 7 only.
            candidates: fetched.map((list) => splitMicronutrientRich(list).usual),
            micronutrientCandidates: richCount > 0
              ? fetched.map((list) => splitMicronutrientRich(list).rich)
              : undefined,
            preferredRecipeIds: preferred,
            excludedRecipeIds: new Set(history.disliked),
            nutritionTargets: dishTargets,
            servingOptions: SERVING_OPTIONS,
            cuisines: filters.cuisines,
            micronutrientGoals,
          };
          const usual = buildMealPlan(planInput);
          // ch.118 (user choice): days of a plan built from dishes with an
          // estimate replace usual days where the finished day (side foods
          // included) still meets every target; PLAN_MERGE_KNOWN=0 = ch.117.
          const dayCheck = () => (withSides
            ? sideDayCheck({
              dailyCalories: targetDailyCalories, targets: nutritionTargets, goals: micronutrientGoals,
              upperLimits: sideFoodUpperLimits(metrics.micronutrientTargets), foods: sideFoodList,
            })
            : plainDayCheck(nutritionTargets));
          const merged = mergeKnown
            ? mergeKnownDays(usual, buildKnownPlan(planInput, usual), dayCheck(), undefined, filters.cuisines ?? [])
            : usual;
          // ch.122: last, and only for a health condition that prefers some dishes or a chosen blood
          // type (no evidence for these diets, so the condition's points always decide first).
          const points = dishPoints(conditions, bloodType, {
            goals: planMicronutrientGoals(metrics.micronutrientTargets), sugarMaxG: macros.sugarMaxG,
          });
          return points
            ? preferPointsDishes(planInput, merged, points, dayCheck(), sideFoodUpperLimits(metrics.micronutrientTargets))
            : merged;
        },
        dishTargets,
      ));
    } catch (error) {
      if (error instanceof InsufficientCandidatesError) {
        throw new UnprocessableEntityException({
          code: 'not_enough_recipes',
          message: `Not enough recipes match your preferences for ${error.slot}; relax dietary filters, excluded ingredients or cooking time.`,
          details: { slot: error.slot },
        });
      }
      throw error;
    }

    let sideFoods: StoredSideFoods | null = null;
    if (withSides) {
      const upperLimits = sideFoodUpperLimits(metrics.micronutrientTargets);
      const usage = new Map<string, number>();
      sideFoods = {
        version: 1,
        share: SIDE_FOOD_SHARE,
        goals: micronutrientGoals ?? null,
        upperLimits,
        days: plannedDays.map((day) => {
          const context = {
            dishes: day.items.map(itemAsEaten),
            dailyCalories: targetDailyCalories,
            targets: nutritionTargets,
            goals: micronutrientGoals,
            upperLimits,
            foods: sideFoodList,
            adjustOther: this.sideAlternativesAdjust(),
          };
          const choice = chooseSideFoods({ ...context, usage });
          for (const side of choice.sides) usage.set(side.food.key, (usage.get(side.food.key) ?? 0) + 1);
          return { dayIndex: day.dayIndex, foods: storeSideFoods(choice.sides, context) };
        }),
      };
    }

    // A calendar date (stored as DATE): today in the user's time zone, not in UTC.
    const day = input.startDate?.slice(0, 10)
      ?? todayInTimeZone(input.timeZone ?? this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE));
    const startDate = new Date(`${day}T00:00:00.000Z`);
    const planId = randomUUID();
    const strategy =
      (preferred.size > 0 ? 'slot-greedy+liked' : 'slot-greedy') +
      '+macro+portions';
    const plan = await withDatabase(() =>
      this.prisma.mealPlan.create({
        data: {
          id: planId,
          ...ownerWhere(principal),
          startDate,
          days,
          mealsPerDay,
          targetDailyCalories,
          goal,
          strategy,
          nutritionTargets: nutritionTargets as unknown as Prisma.InputJsonObject,
          // Swaps reuse these, so a dish swapped later obeys the same restrictions.
          preferenceFilters: planPreferenceSnapshot(filters, bloodType, conditions) as unknown as Prisma.InputJsonObject,
          ...(sideFoods ? { sideFoods: sideFoods as unknown as Prisma.InputJsonObject } : {}),
          items: {
            create: plannedDays.flatMap((day) =>
              day.items.map((item) => ({
                id: randomUUID(),
                dayIndex: day.dayIndex,
                position: item.position,
                slot: item.slot,
                recipeId: item.recipe.id,
                recipeName: item.recipe.name.slice(0, 300),
                category: item.recipe.category,
                calories: item.recipe.calories,
                servings: item.servings,
                suggestedServings: item.servings,
                targetCalories: item.targetCalories,
                ...itemPdv(item.recipe),
                score: item.score,
              })),
            ),
          },
        },
        include: { items: true },
      }),
    );
    return this.toDto(plan);
  }

  /** Dishes of the account's latest plans (ch.107); null for guests, without a plan, or when switched off. */
  private async recentPlanDishes(principal: Principal): Promise<PreviousDishes | null> {
    if (principal.kind !== 'user' || this.config.get<string>('PLAN_AVOID_PREVIOUS', '1') === '0') {
      return null;
    }
    const recent = await withDatabase(() =>
      this.prisma.mealPlan.findMany({
        where: { userId: principal.userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: PREVIOUS_PLANS_AVOIDED,
        select: { items: { select: { recipeId: true, recipeName: true } } },
      }),
    );
    const items = recent.flatMap((plan) => plan.items);
    return items.length > 0 ? previousDishes(items) : null;
  }

  /** One page of the caller's plans, newest first (id breaks ties so pages never overlap). */
  async list(principal: Principal, query: ListMealPlansQueryDto): Promise<MealPlanListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = ownerWhere(principal);
    const [total, plans] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.mealPlan.count({ where }),
        this.prisma.mealPlan.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]),
    );
    const items = plans.map((plan) => ({
      id: plan.id,
      startDate: toDateString(plan.startDate),
      days: plan.days,
      mealsPerDay: plan.mealsPerDay,
      targetDailyCalories: plan.targetDailyCalories,
      createdAt: plan.createdAt.toISOString(),
    }));
    return { items, page, limit, total };
  }

  async get(principal: Principal, planId: string): Promise<MealPlanDto> {
    return this.toDto(await this.findOwned(principal, planId));
  }

  /** Not part of the plan itself, so a plan can be shown while the ML service is down. */
  async photos(principal: Principal, planId: string): Promise<MealPlanPhotosDto> {
    const plan = await this.findOwned(principal, planId);
    const recipes = await this.mlClient.recipesByIds(
      [...new Set(plan.items.map((item) => item.recipeId))],
      { includeMicronutrients: true },
    );
    const preferences = parsePlanPreferences(plan.preferenceFilters);
    const cuisines = preferences?.cuisines ?? [];
    const bloodType = preferences?.bloodType ?? null;
    return {
      bloodTypeFoods: bloodType
        ? {
            bloodType,
            items: recipes.map((recipe) => ({
              recipeId: recipe.id, ...bloodTypeMatch(recipe.ingredients, bloodType),
            })),
          }
        : null,
      micronutrients: planDayMicronutrients(plan.items, recipes, parseSideFoods(plan.sideFoods)),
      micronutrientNeeds: planMicronutrientNeeds(parseSideFoods(plan.sideFoods)),
      cuisineMatches: cuisines.length > 0 ? cuisineMatches(plan.items, recipes, cuisines) : null,
      items: recipes.map((recipe) => ({
        recipeId: recipe.id,
        imageUrl: recipe.imageUrl ?? null,
        illustration: recipe.imageUrl ? null : (recipe.illustration ?? null),
      })),
    };
  }

  async remove(principal: Principal, planId: string): Promise<void> {
    const result = await withDatabase(() =>
      this.prisma.mealPlan.deleteMany({ where: { id: planId, ...ownerWhere(principal) } }),
    );
    if (result.count === 0) {
      throw new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
    }
  }

  /**
   * Swap one meal for the candidate that best keeps the day on target.
   *
   * Swaps of one plan wait for each other in this process. Servings changes
   * and swaps in another Backend process do not, and choosing calls the ML
   * service, so no database lock is held meanwhile: the result is stored only
   * if the plan still has the dishes and servings it was chosen for;
   * otherwise the choice is made again, up to SWAP_ATTEMPTS times. If the dish itself was replaced
   * meanwhile, the caller asked about a dish that is gone: 409. The dish asked
   * about is `recipeId` (the one the caller saw) or, without it, the dish the
   * plan has when the request arrives.
   */
  async replaceItem(
    principal: Principal,
    planId: string,
    itemId: string,
    recipeId?: number,
    chosenRecipeId?: number,
  ): Promise<MealPlanDto> {
    // Read before waiting: a swap that is done meanwhile must not change which dish is meant.
    const requestedRecipeId =
      recipeId ?? findItem(await this.findOwned(principal, planId), itemId).recipeId;
    return this.swaps.run(planId, () => this.swapDish(principal, planId, itemId, requestedRecipeId, chosenRecipeId));
  }

  private async swapDish(
    principal: Principal,
    planId: string,
    itemId: string,
    requestedRecipeId: number,
    chosenRecipeId?: number,
  ): Promise<MealPlanDto> {
    for (let attempt = 1; attempt <= SWAP_ATTEMPTS; attempt += 1) {
      const plan = await this.findOwned(principal, planId);
      const item = findItem(plan, itemId);
      if (item.recipeId !== requestedRecipeId) throw planChanged();

      // Ch.121: a dish the person picked from the list, or the best one (Swap dish).
      const replacement = chosenRecipeId === undefined
        ? await this.findReplacement(principal, plan, item)
        : await this.chosenReplacement(principal, plan, item, chosenRecipeId);
      const { recipe, score, servings, historyKept } = replacement;
      const daySides = await this.sideFoodsAfterSwap(plan, item, replacement, replacement.filters);
      // The dish leaves this item: remember it, so the next swap does not bring it back (ch.108).
      const replacedRecipeIds = [...(historyKept ? item.replacedRecipeIds : []), item.recipeId]
        .slice(-REPLACED_HISTORY_MAX);
      const updated = await this.withLockedPlan(principal, planId, async (tx, current) => {
        if (swapInputs(current, item) !== swapInputs(plan, item)) return false;
        await tx.mealPlanItem.update({
          where: { id: item.id },
          data: {
            recipeId: recipe.id,
            recipeName: recipe.name.slice(0, 300),
            category: recipe.category,
            calories: recipe.calories,
            servings,
            suggestedServings: servings,
            replacedRecipeIds,
            ...itemPdv(recipe),
            score,
          },
        });
        // Read inside the lock: only this day's side foods change.
        const currentSides = parseSideFoods(current.sideFoods);
        if (daySides && currentSides) {
          const days = currentSides.days.filter((day) => day.dayIndex !== item.dayIndex);
          days.push({ dayIndex: item.dayIndex, foods: daySides });
          days.sort((a, b) => a.dayIndex - b.dayIndex);
          await tx.mealPlan.update({
            where: { id: planId },
            data: { sideFoods: { ...currentSides, days } as unknown as Prisma.InputJsonObject },
          });
        }
        return true;
      });
      if (updated) return this.get(principal, planId);
    }
    throw planChanged();
  }

  /**
   * What a swap of one item chooses with: the filters, the rest of the day,
   * its targets and the attempts (ch.108 history first). Shared by the swap
   * and by the list of "Choose own dish" (ch.121), so both judge a dish alike.
   */
  private async replacementSetup(principal: Principal, plan: PlanWithItems, item: MealPlanItem) {
    const stored = parsePlanPreferences(plan.preferenceFilters);
    if (!stored) throw filtersMissing();
    let filters: PreferenceFilters;
    let history: RatingHistory;
    if (principal.kind === 'user') {
      const [current, ratings] = await Promise.all([
        this.profilesService.preferenceFilters(principal.userId),
        this.ratingsService.history(principal.userId),
      ]);
      filters = swapPreferenceFilters(stored, current);
      history = ratings;
    } else {
      // A guest's session only holds the preferences of the latest plan; use
      // this plan's own filters.
      filters = swapPreferenceFilters(stored, null);
      history = { liked: [], disliked: [], rated: [] };
    }
    const spec = slotLayout(plan.mealsPerDay)[item.position];
    const inPlan = new Set<number>([
      ...plan.items.map((planItem) => planItem.recipeId),
      ...history.disliked,
    ]);
    // Dishes swapped away from this item stay out while another dish fits (ch.108).
    const withHistory = new Set<number>([...inPlan, ...item.replacedRecipeIds]);
    const sameDayOthers = plan.items.filter(
      (other) => other.dayIndex === item.dayIndex && other.id !== item.id,
    );
    const otherCalories = sameDayOthers.reduce(
      (sum, other) => sum + (other.calories ?? 0) * other.servings,
      0,
    );
    // ch.111: with side foods the dishes are chosen for their share of the day,
    // as when the plan was made; the side foods are chosen again afterwards.
    const sideFoods = parseSideFoods(plan.sideFoods);
    const dayCalories = sideFoods ? dishCalories(plan.targetDailyCalories, sideFoods.share) : plan.targetDailyCalories;
    // Plans that follow body metrics keep their macro targets when a meal is swapped.
    const fullTargets = planTargets(plan);
    const targets = fullTargets && sideFoods ? reserveTargets(fullTargets, sideFoods.share) : fullTargets;
    const others = sameDayOthers.map((other) => scaleRecipe(itemAsRecipe(other), other.servings));

    // The dish's own cuisines first, so a swap keeps the balance between them (ch.83).
    const cuisines = stored.cuisines;
    const groups: string[][] = [];
    if (cuisines.length > 1) {
      const [current] = await this.mlClient.recipesByIds([item.recipeId]);
      if (current) groups.push(matchedCuisines(current, cuisines));
    }
    if (cuisines.length > 0) groups.push(cuisines);

    const attempts = [
      { excluded: withHistory, relaxed: false },
      { excluded: withHistory, relaxed: true },
      // Nothing else fits: dishes swapped away may come back, and the history starts over.
      ...(withHistory.size > inPlan.size
        ? [{ excluded: inPlan, relaxed: false }, { excluded: inPlan, relaxed: true }]
        : []),
    ];
    const fetch = (excluded: Set<number>, relaxed: boolean) => this.fetchCandidates(
      spec,
      dayCalories,
      filters,
      {
        limit: REPLACE_CANDIDATES,
        exclude: [...excluded],
        relaxed,
        macroShares: MACRO_AWARE_RETRIEVAL && plan.nutritionTargets
          ? targetMacroShares(
              plan.nutritionTargets as unknown as NutritionTargets,
              plan.targetDailyCalories,
            )
          : undefined,
        includeMicronutrients: sideFoods !== null,
      },
    );
    const chooseArgs = (excluded: Set<number>) => [
      item.targetCalories,
      otherCalories,
      dayCalories,
      excluded,
      targets ? { otherRecipes: others, targets } : undefined,
      plan.items.map((planItem) => planItem.recipeName),
      { options: SERVING_OPTIONS, otherServings: sameDayOthers.map((other) => other.servings) },
    ] as const;
    /** Points of the conditions and the blood type list (ch.122); null when neither prefers dishes. */
    const points = dishPoints(stored.conditions, stored.bloodType, {
      goals: sideFoods?.goals ?? undefined, sugarMaxG: fiberSugarLimits(plan.targetDailyCalories).sugarMaxG,
    });
    return {
      filters, withHistory, others, dayCalories, targets, fullTargets, sideFoods, groups, attempts, fetch, chooseArgs, points,
    };
  }

  private async findReplacement(
    principal: Principal,
    plan: PlanWithItems,
    item: MealPlanItem,
  ): Promise<Replacement & { historyKept: boolean; filters: PreferenceFilters }> {
    const setup = await this.replacementSetup(principal, plan, item);
    const { filters, withHistory, others, dayCalories, targets, groups } = setup;
    let replacement: Replacement | null = null;
    let historyKept = true;
    for (const { excluded, relaxed } of setup.attempts) {
      const candidates = await setup.fetch(excluded, relaxed);
      const choose = (pool: RecipeSummary[]) => chooseReplacement(pool, ...setup.chooseArgs(excluded));
      const penalty = (choice: Replacement) => targetPenalty(
        [...others, scaleRecipe(choice.recipe, choice.servings)],
        dayCalories,
        targets ?? undefined,
      );
      replacement = chooseWithinCuisines(candidates, groups, choose, penalty);
      if (replacement && setup.points) {
        replacement = preferPointsReplacement(candidates, replacement, setup.points, groups, choose, penalty);
      }
      if (replacement) {
        historyKept = excluded === withHistory;
        break;
      }
    }
    if (!replacement) {
      throw new UnprocessableEntityException({ code: 'no_alternative_recipe', message: 'No alternative recipe matches your preferences.' });
    }

    // Ch.121b (user choice A): the best dish is chosen for the dishes' share of the day and the
    // side foods are chosen again afterwards, so near the ±5 % edge the whole day could slip off
    // target. A day that meets every target (as the plan page judges it) is judged whole after
    // the swap; if the best dish fails, the first dish of the checked list ("Choose own dish") is
    // used; if no dish keeps the day on target, the swap is refused and the plan stays as it is.
    // PLAN_SWAP_FULL_DAY=0 swaps as before ch.121b.
    const { sideFoods, fullTargets } = setup;
    if (fullTargets && this.config.get<string>('PLAN_SWAP_FULL_DAY', '1') !== '0'
      && dayOnPageTarget(plan, item, fullTargets)) {
      const sides = sideFoods ? await this.sideFoodsAfterSwap(plan, item, replacement, filters) : [];
      if (sides && !dayKeptAfter(plan, item, replacement, sides, fullTargets)) {
        const checked = await this.replacementChoiceList(principal, plan, item, 1);
        if (checked.choices.length === 0) throw noDishKeepsTargets();
        const [choice] = checked.choices;
        return { recipe: choice.recipe, score: choice.score, servings: choice.servings, historyKept: checked.historyKept, filters };
      }
    }

    return { ...replacement, historyKept, filters };
  }

  /**
   * Ch.121: the dishes the person may pick for one item, judged like a swap
   * (replacementChoices), from the first attempt that has any. With side
   * foods, a day that meets every target keeps only dishes with which it
   * still does once its side foods are chosen again (as sideFoodsAfterSwap
   * will): the whole day within ±5 % and every full target met. `limit`
   * undefined = every dish that fits; `only` = check this dish alone.
   */
  private async replacementChoiceList(
    principal: Principal,
    plan: PlanWithItems,
    item: MealPlanItem,
    limit: number | undefined,
    only?: number,
  ): Promise<{ choices: ReplacementChoice[]; historyKept: boolean; filters: PreferenceFilters; dayOnTarget: boolean }> {
    const setup = await this.replacementSetup(principal, plan, item);
    const { others, dayCalories, targets, fullTargets, sideFoods, filters } = setup;
    const now = scaleRecipe(itemAsRecipe(item), item.servings);
    const penaltyNow = targetPenalty([...others, now], dayCalories, targets ?? undefined);
    // Ch.121b: "meets every target" as the plan page says it (dish share only for plans without targets).
    const dayOnTarget = fullTargets ? dayOnPageTarget(plan, item, fullTargets) : penaltyNow <= 1e-9;
    for (const { excluded, relaxed } of setup.attempts) {
      const candidates = await setup.fetch(excluded, relaxed);
      let choices = replacementChoices(candidates, ...setup.chooseArgs(excluded), {
        penaltyNow,
        cuisineGroups: setup.groups,
        points: setup.points ?? undefined,
      });
      if (choices.length === 0) continue;
      if (only !== undefined) choices = choices.filter((choice) => choice.recipe.id === only);
      if (fullTargets && dayOnTarget) {
        const rest = sideFoods ? await this.dayDishesAsEaten(plan, item.dayIndex, item.id) : [];
        const usage = sideFoods ? sideFoodUsage(sideFoods, item.dayIndex) : undefined;
        const sidesWith = (choice: ReplacementChoice): StoredSideFood[] => {
          if (!sideFoods) return [];
          const ctx = this.sideFoodContext(
            plan, sideFoods, fullTargets, [...rest, scaleRecipe(choice.recipe, choice.servings)], filters,
          );
          return storeSideFoods(chooseSideFoods({ ...ctx, usage }).sides, ctx);
        };
        const kept: ReplacementChoice[] = [];
        for (const choice of choices) {
          if (dayKeptAfter(plan, item, choice, sidesWith(choice), fullTargets)) kept.push(choice);
          if (limit !== undefined && kept.length >= limit) break;
        }
        choices = kept;
      }
      if (choices.length === 0) continue;
      return {
        choices: limit === undefined ? choices : choices.slice(0, limit),
        historyKept: excluded === setup.withHistory,
        filters,
        dayOnTarget,
      };
    }
    return { choices: [], historyKept: true, filters, dayOnTarget };
  }

  /** Ch.121: the dish the person picked, checked again against the plan as it is now. */
  private async chosenReplacement(
    principal: Principal,
    plan: PlanWithItems,
    item: MealPlanItem,
    chosenRecipeId: number,
  ): Promise<Replacement & { historyKept: boolean; filters: PreferenceFilters }> {
    const { choices, historyKept, filters } = await this.replacementChoiceList(principal, plan, item, undefined, chosenRecipeId);
    const choice = choices.find((candidate) => candidate.recipe.id === chosenRecipeId);
    if (!choice) throw dishChoiceUnavailable();
    return { recipe: choice.recipe, score: choice.score, servings: choice.servings, historyKept, filters };
  }

  /** Ch.121: GET /meal-plans/:id/items/:itemId/choices. */
  async itemChoices(
    principal: Principal,
    planId: string,
    itemId: string,
    recipeId?: number,
  ): Promise<MealPlanItemChoicesDto> {
    const plan = await this.findOwned(principal, planId);
    const item = findItem(plan, itemId);
    if (recipeId !== undefined && item.recipeId !== recipeId) throw planChanged();
    const { choices, dayOnTarget } = await this.replacementChoiceList(principal, plan, item, REPLACEMENT_CHOICES_MAX);
    return {
      itemId: item.id,
      recipeId: item.recipeId,
      dayOnTarget,
      choices: choices.map(({ recipe, servings }) => ({
        recipeId: recipe.id,
        name: recipe.name,
        category: recipe.category ?? null,
        minutes: recipe.minutes ?? null,
        cuisines: recipe.cuisines ?? [],
        caloriesPerServing: recipe.calories ?? null,
        servings,
        calories: recipe.calories === null || recipe.calories === undefined
          ? null
          : Math.round(recipe.calories * servings * 10) / 10,
        imageUrl: recipe.imageUrl ?? null,
        illustration: recipe.imageUrl ? null : (recipe.illustration ?? null),
      })),
    };
  }

  /**
   * ch.111: the side foods of one day chosen again after a swap, with the
   * goals stored in the plan; the other days' foods count towards the
   * two-day limit. Null when the plan has no side foods.
   */
  private async sideFoodsAfterSwap(
    plan: PlanWithItems,
    item: MealPlanItem,
    replacement: Replacement,
    filters: PreferenceFilters,
  ): Promise<StoredSideFood[] | null> {
    const sideFoods = parseSideFoods(plan.sideFoods);
    const targets = planTargets(plan);
    if (!sideFoods || !targets) return null;
    const dishes = [
      ...await this.dayDishesAsEaten(plan, item.dayIndex, item.id),
      scaleRecipe(replacement.recipe, replacement.servings),
    ];
    const context = this.sideFoodContext(plan, sideFoods, targets, dishes, filters);
    const choice = chooseSideFoods({ ...context, usage: sideFoodUsage(sideFoods, item.dayIndex) });
    return storeSideFoods(choice.sides, context);
  }

  /** The dishes of one day as eaten, with their micronutrient estimates (one item may be left out). */
  private async dayDishesAsEaten(plan: PlanWithItems, dayIndex: number, exceptItemId?: string) {
    const items = plan.items.filter((other) => other.dayIndex === dayIndex && other.id !== exceptItemId);
    const known = new Map(
      (await this.mlClient.recipesByIds(items.map((other) => other.recipeId), { includeMicronutrients: true }))
        .map((recipe) => [recipe.id, recipe]),
    );
    return items.map((other) => scaleRecipe(
      { ...itemAsRecipe(other), estimatedMicronutrients: known.get(other.recipeId)?.estimatedMicronutrients ?? null },
      other.servings,
    ));
  }

  /** What a day's side foods are chosen with (the goals and limits stored in the plan). */
  private sideFoodContext(
    plan: PlanWithItems,
    sideFoods: StoredSideFoods,
    targets: NonNullable<ReturnType<typeof planTargets>>,
    dishes: RecipeSummary[],
    filters: PreferenceFilters,
  ) {
    return {
      dishes,
      dailyCalories: plan.targetDailyCalories,
      targets,
      goals: sideFoods.goals ?? undefined,
      upperLimits: sideFoods.upperLimits,
      foods: this.sideFoodsFor(filters),
      adjustOther: this.sideAlternativesAdjust(),
    };
  }

  /**
   * ch.114 (user request): swap one side food of a day for another one chosen by
   * replacementSideFood (day kept on its targets; vitamins and minerals as a
   * preference). Foods swapped away at this place are not brought back while
   * another food passes; when none does, they may come back and the history
   * starts again (as for dishes, ch.108). `key` is the food the person saw: if
   * the day no longer has it, 409 meal_plan_changed.
   */
  async replaceSideFood(principal: Principal, planId: string, dayIndex: number, key: string): Promise<MealPlanDto> {
    return this.swaps.run(planId, async () => {
      for (let attempt = 1; attempt <= SWAP_ATTEMPTS; attempt += 1) {
        const plan = await this.findOwned(principal, planId);
        const sideFoods = parseSideFoods(plan.sideFoods);
        const stored = daySideFoods(sideFoods, dayIndex);
        const index = stored.findIndex((food) => food.key === key);
        const targets = planTargets(plan);
        if (!sideFoods || index < 0 || !targets) throw planChanged();
        const preferences = parsePlanPreferences(plan.preferenceFilters);
        if (!preferences) throw filtersMissing();
        // As for dishes: an account's current restrictions apply too.
        const filters = swapPreferenceFilters(
          preferences,
          principal.kind === 'user' ? await this.profilesService.preferenceFilters(principal.userId) : null,
        );
        const table = new Map(sideFoodTable().map((food) => [food.key, food]));
        const sides = stored.map((food) => ({ food: table.get(food.key), portions: food.portions }));
        if (sides.some((side) => !side.food)) throw noAlternativeSideFood();
        const chosen = sides as ChosenSideFood[];
        const context = this.sideFoodContext(
          plan, sideFoods, targets, await this.dayDishesAsEaten(plan, dayIndex), filters,
        );
        const usage = sideFoodUsage(sideFoods, dayIndex);
        const history = stored[index].replacedKeys ?? [];
        let replacement = replacementSideFood({ context, sides: chosen, index, exclude: new Set(history), usage });
        let historyKept = true;
        if (!replacement && history.length > 0) {
          replacement = replacementSideFood({ context, sides: chosen, index, exclude: new Set(), usage });
          historyKept = false;
        }
        if (!replacement) throw noAlternativeSideFood();
        const newSides = chosen.map((side, k) => (k === index ? replacement! : side));
        const foods = storeSideFoods(newSides, context).map((food, k) => {
          if (k === index) {
            return { ...food, replacedKeys: [...(historyKept ? history : []), key].slice(-SIDE_HISTORY_MAX) };
          }
          return stored[k].replacedKeys ? { ...food, replacedKeys: stored[k].replacedKeys } : food;
        });
        const updated = await this.withLockedPlan(principal, planId, async (tx, current) => {
          // Only when neither the day's dishes nor its side foods changed meanwhile.
          const currentSides = parseSideFoods(current.sideFoods);
          const sameSides = JSON.stringify(daySideFoods(currentSides, dayIndex)) === JSON.stringify(stored);
          if (!currentSides || !sameSides || dayInputs(current, dayIndex) !== dayInputs(plan, dayIndex)) return false;
          const days = currentSides.days.map((day) => (day.dayIndex === dayIndex ? { dayIndex, foods } : day));
          await tx.mealPlan.update({
            where: { id: planId },
            data: { sideFoods: { ...currentSides, days } as unknown as Prisma.InputJsonObject },
          });
          return true;
        });
        if (updated) return this.get(principal, planId);
      }
      throw planChanged();
    });
  }

  /**
   * The user sets the portions of one item (0.25 to 2 in quarter steps, ch.94).
   * With `adjustOthers` the other dishes of the same day get new portions so
   * the day comes back to its targets (rebalanceServings); otherwise nothing
   * else changes. `recipeId` is the dish the user chose them for: if the item
   * has another dish by now, the portions are not applied to it (409).
   */
  async setServings(
    principal: Principal,
    planId: string,
    itemId: string,
    { servings, recipeId, adjustOthers }: SetServingsDto,
  ): Promise<MealPlanDto> {
    if (!isAdjustableServing(servings)) {
      throw new BadRequestException({
        code: 'invalid_servings',
        message: `servings must be one of ${ADJUSTABLE_SERVING_OPTIONS.join(', ')}.`,
        details: { allowed: ADJUSTABLE_SERVING_OPTIONS },
      });
    }
    await this.withLockedPlan(principal, planId, async (tx, plan) => {
      const item = findItem(plan, itemId);
      if (recipeId !== undefined && item.recipeId !== recipeId) throw planChanged();
      await tx.mealPlanItem.update({ where: { id: item.id }, data: { servings } });
      if (!adjustOthers) return;
      // Read inside the lock, so the portions are chosen for the day as it is now.
      const day = plan.items
        .filter((other) => other.dayIndex === item.dayIndex)
        .sort((a, b) => a.position - b.position);
      // ch.111: the day's side foods stay; the dishes are balanced for the rest of the day.
      const sideFoods = parseSideFoods(plan.sideFoods);
      const fullTargets = planTargets(plan) ?? undefined;
      const targets = fullTargets && sideFoods ? reserveTargets(fullTargets, sideFoods.share) : fullTargets;
      const dayTarget = plan.targetDailyCalories
        - daySideFoods(sideFoods, item.dayIndex).reduce((sum, side) => sum + side.calories, 0);
      const chosen = rebalanceServings(
        day.map((other) => ({ recipe: itemAsRecipe(other), servings: other.id === item.id ? servings : other.servings })),
        day.findIndex((other) => other.id === item.id),
        dayTarget,
        targets,
      );
      for (const [index, other] of day.entries()) {
        if (other.id === item.id || chosen[index] === other.servings) continue;
        await tx.mealPlanItem.update({ where: { id: other.id }, data: { servings: chosen[index] } });
      }
    });
    return this.get(principal, planId);
  }

  /**
   * Run `change` with the plan row locked and the items read after the lock.
   * Every write to plan items must go through here: the lock only protects
   * against requests that take it too. Keep `change` short (no ML calls).
   */
  private withLockedPlan<T>(
    principal: Principal,
    planId: string,
    change: (tx: Prisma.TransactionClient, plan: PlanWithItems) => Promise<T>,
  ): Promise<T> {
    const where = { id: planId, ...ownerWhere(principal) };
    return withDatabase(() =>
      this.prisma.$transaction(async (tx) => {
        // The UPDATE takes the row lock and holds it until the transaction ends.
        const locked = await tx.mealPlan.updateMany({ where, data: { updatedAt: new Date() } });
        const plan = locked.count === 0
          ? null
          : await tx.mealPlan.findFirst({ where, include: { items: true } });
        if (!plan) {
          throw new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
        }
        return change(tx, plan);
      }, READ_COMMITTED),
    );
  }

  private fetchCandidates(
    spec: SlotSpec,
    targetDailyCalories: number,
    filters: PreferenceFilters,
    options: {
      limit: number;
      exclude: number[];
      relaxed: boolean;
      macroShares?: MacroShares;
      includeMicronutrients?: boolean;
      micronutrientRich?: { limit: number; needs: MicronutrientGoals };
    },
  ): Promise<RecipeSummary[]> {
    return this.mlClient.profileRecommendations({
      ...filters,
      targetMacroShares: options.macroShares,
      // Relaxed retries still exclude components (sauces, crusts, ...) and drinks.
      categories: options.relaxed ? RELAXED_CATEGORIES : SLOT_CATEGORIES[spec.slot],
      excludeRecipeIds: options.exclude.slice(0, 2000),
      targetCaloriesPerMeal: slotTargetCalories(targetDailyCalories, spec),
      strict: true,
      limit: options.limit,
      // Each cuisine gets its own candidates; a swap gets them too (ch.83).
      perCuisineLimit: filters.cuisines?.length
        ? Math.max(CUISINE_CANDIDATES_MIN, Math.floor(CUISINE_CANDIDATES / filters.cuisines.length))
        : undefined,
      ...(options.includeMicronutrients ? { includeMicronutrients: true } : {}),
      ...(options.micronutrientRich ? { micronutrientRich: options.micronutrientRich } : {}),
    });
  }

  /** PLAN_MICRONUTRIENT_CANDIDATES: extra micronutrient-rich candidates per slot (ch.110). */

  /**
   * ch.112: side foods allowed by the filters, from the whole table (95 foods
   * since ch.113) or, with PLAN_SIDE_FOOD_TABLE=ch112 / ch111, from the 54 foods
   * of ch.112 / the 47 foods of ch.111.
   */
  private sideFoodsFor(filters: { dietary?: readonly string[] | null; excludedIngredients?: readonly string[] | null }) {
    return allowedSideFoods(filters, sideFoodTable(this.config.get<string>('PLAN_SIDE_FOOD_TABLE')));
  }

  /** ch.112: alternatives may raise the other side food's portions; PLAN_SIDE_ALT_ADJUST=0 = ch.111. */
  private sideAlternativesAdjust(): boolean {
    return this.config.get<string>('PLAN_SIDE_ALT_ADJUST', '1') !== '0';
  }
  private micronutrientRichCandidates(): number {
    const value = Number(this.config.get<string>('PLAN_MICRONUTRIENT_CANDIDATES', String(MICRONUTRIENT_RICH_CANDIDATES)));
    return Number.isInteger(value) && value >= 0 && value <= 200 ? value : MICRONUTRIENT_RICH_CANDIDATES;
  }

  private async findOwned(principal: Principal, planId: string): Promise<PlanWithItems> {
    const plan = await withDatabase(() =>
      this.prisma.mealPlan.findFirst({
        where: { id: planId, ...ownerWhere(principal) },
        include: { items: true },
      }),
    );
    if (!plan) {
      throw new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
    }
    return plan;
  }

  private toDto(plan: PlanWithItems): MealPlanDto {
    const targets = planTargets(plan);
    const stored = parseSideFoods(plan.sideFoods);
    const preferences = parsePlanPreferences(plan.preferenceFilters);
    const dayPlans: MealPlanDayDto[] = [];
    for (let dayIndex = 0; dayIndex < plan.days; dayIndex += 1) {
      const items = plan.items
        .filter((item) => item.dayIndex === dayIndex)
        .sort((a, b) => a.position - b.position);
      const sides = daySideFoods(stored, dayIndex);
      const total = Math.round(
        items.reduce((sum, i) => sum + (i.calories ?? 0) * i.servings, 0)
        + sides.reduce((sum, side) => sum + side.calories, 0),
      );
      const deviation = (total - plan.targetDailyCalories) / plan.targetDailyCalories;
      const nutrition = nutritionFromItems(items, targets, sides);
      dayPlans.push({
        dayIndex,
        date: toDateString(new Date(plan.startDate.getTime() + dayIndex * DAY_MS)),
        targetCalories: plan.targetDailyCalories,
        totalCalories: total,
        deviationPct: Math.round(deviation * 1000) / 10,
        withinTolerance: Math.abs(deviation) <= DAILY_TOLERANCE,
        estimatedProteinG: items.every((i) => i.proteinPdv !== null)
          ? Math.round(items.reduce((sum, i) => sum + ((i.proteinPdv ?? 0) / 100) * 50 * i.servings, 0))
          : null,
        nutrition,
        fiberSugar: fiberSugarDay(
          [...items, ...sides.map((side) => ({ fiberG: side.fiberG ?? 0, sugarG: side.sugarG ?? 0, servings: 1 }))],
          total,
          plan.targetDailyCalories,
        ),
        sideFoods: sides.map((side) => ({
          key: side.key,
          fdcId: side.fdcId,
          name: side.name,
          portion: side.portion,
          portions: side.portions,
          grams: side.grams,
          calories: Math.round(side.calories),
          proteinG: Math.round(side.proteinG * 10) / 10,
          fatG: Math.round(side.fatG * 10) / 10,
          carbohydrateG: Math.round(side.carbohydrateG * 10) / 10,
          saturatedFatG: Math.round(side.saturatedFatG * 10) / 10,
          sodiumMg: Math.round(side.sodiumMg),
          fiberG: side.fiberG === null ? null : Math.round(side.fiberG * 10) / 10,
          sugarG: side.sugarG === null ? null : Math.round(side.sugarG * 10) / 10,
          alternatives: (side.alternatives ?? []).map((alt) => ({
            ...alt,
            calories: Math.round(alt.calories),
            ...(alt.adjust ? { adjust: { ...alt.adjust, calories: Math.round(alt.adjust.calories) } } : {}),
          })),
        })),
        items: items.map(
          (item): MealPlanItemDto => ({
            id: item.id,
            position: item.position,
            slot: item.slot,
            targetCalories: item.targetCalories,
            recipeId: item.recipeId,
            recipeName: item.recipeName,
            category: item.category,
            calories: item.calories === null ? null : Math.round(item.calories * item.servings * 10) / 10,
            caloriesPerServing: item.calories,
            servings: item.servings,
            suggestedServings: item.suggestedServings ?? item.servings,
            fiberG: item.fiberG === null ? null : Math.round(item.fiberG * item.servings * 10) / 10,
            sugarG: item.sugarG === null ? null : Math.round(item.sugarG * item.servings * 10) / 10,
            nutrition: itemNutrition(item),
            score: item.score,
          }),
        ),
      });
    }
    return {
      id: plan.id,
      startDate: toDateString(plan.startDate),
      days: plan.days,
      mealsPerDay: plan.mealsPerDay,
      targetDailyCalories: plan.targetDailyCalories,
      goal: plan.goal,
      strategy: plan.strategy,
      nutritionTargets: targets,
      swapAvailable: preferences !== null,
      healthConditions: preferences?.conditions ?? [],
      sideFoodShare: stored?.share ?? null,
      createdAt: plan.createdAt.toISOString(),
      dayPlans,
      notes: PLAN_NOTES.map((note) => note.text),
      noteCodes: PLAN_NOTES.map((note) => note.code),
    };
  }
}

function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}
