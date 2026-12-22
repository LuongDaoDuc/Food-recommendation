import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HiddenRecipesService } from '../ml/hidden-recipes.service';
import { Principal } from '../auth/access';
import { GUEST_MAX_PLAN_DAYS, GuestSessionService } from '../auth/guest-session.service';
import { healthMetricsOrHttpError } from '../nutrition/health-metrics.http';
import { fiberSugarLimits, HealthMetrics } from '../nutrition/nutrition.calculator';
import {
  parsePlanPreferences,
  planPreferenceSnapshot,
  swapPreferenceFilters,
  toPreferenceFilters,
} from '../profiles/preference-filters';
import { EMPTY_HISTORY, RatingHistory } from '../recipes/ratings.service';
import { MealPlan, MealPlanItem, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { KeyedQueue } from '../common/keyed-queue';
import { addDailyCount } from '../common/daily-counts';
import { DEFAULT_TIME_ZONE, todayInTimeZone } from '../common/time-zone';
import { recipeNameKey } from '../common/recipe-name';
import { withDatabase } from '../common/prisma-errors';
import { MlClientService } from '../ml/ml-client.service';
import { ESTIMATED_MICRONUTRIENTS, type EstimatedMicronutrient, MacroShares, PreferenceFilters, RecipeSummary } from '../ml/ml.types';
import {
  ADEQUATE_INTAKE, MICRONUTRIENT_AGE_GROUPS, MICRONUTRIENT_UPPER_LIMITS, UL_SCOPE, type UpperLimitScope,
} from '../nutrition/micronutrients';
import { ProfilesService } from '../profiles/profiles.service';
import { RatingsService } from '../recipes/ratings.service';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import {
  FREE_MAX_PLAN_DAYS, FREE_PLANS_AVOIDED, PREMIUM_MAX_PLAN_DAYS, PREMIUM_PLANS_AVOIDED, YEAR_MAX_PLAN_DAYS,
} from '../subscriptions/subscriptions';
import { HealthCondition, refusesPlans, withConditionExclusions } from '../nutrition/health-conditions';
import { BloodType, bloodTypeMatch, bloodTypePoints } from './blood-type-foods';
import { conditionGoals } from './condition-points';
import { conditionsLimitFoods, limitedFoods, limitedFoodsByCondition, sideFoodsForConditions, sideFoodTableFor } from './condition-foods';
import {
  CreateMealPlanDto,
  CuisineMatchesDto,
  DescribeMealPlanDto,
  ListMealPlansQueryDto,
  MealPlanDayDto,
  MealPlanDto,
  MealPlanItemChoicesDto,
  MealPlanItemDto,
  MealPlanListDto,
  MealPlanPhotosDto,
  MicronutrientNeedDto,
  PlaceRecipeDto,
  PlacementRefusal,
  PlanDayMicronutrientsDto,
  RebuildMealPlanDto,
  RebuiltMealPlanDto,
  RecipePlaceDto,
  RecipePlacesDto,
  ReusedMealPlanDto,
  ReuseMealPlanDto,
  SetServingsDto,
} from './dto/meal-plan.dto';
import {
  ADJUSTABLE_SERVING_OPTIONS, chooseReplacement, chooseWithinCuisines, DAILY_TOLERANCE, fiberSugarDay,
  InsufficientCandidatesError, isAdjustableServing, knownMicronutrients, matchedCuisines, NutritionTargets,
  planMicronutrientGoals, preferPointsReplacement, PreviousDishes, previousDishes,
  rebalanceServings, RELAXED_CATEGORIES, REPLACEMENT_CHOICES_MAX, ReplacementChoice, replacementChoices,
  scaleRecipe, scoreCandidates, SERVING_OPTIONS, servingAllowed, slotLayout, targetMacroShares, targetPenalty,
} from './meal-planner';
import {
  allowedSideFoods, chooseSideFoods, type ChosenSideFood, daySideFoods, dishCalories, parseSideFoods,
  replacementSideFood, reserveTargets, SIDE_FOOD_SHARE, sideFoodByKey, sideFoodTable, sideFoodUpperLimits, sideFoodUsage,
  type StoredSideFood, type StoredSideFoods, storedSideRecipe, storeSideFoods,
} from './side-foods';
import {
  buildDays, BuiltDay, DaysToBuild, dishPoints, fetchCandidates, MACRO_AWARE_RETRIEVAL, PlanBasis,
} from './plan-builder';
import { DayJudgement, DishRow, itemAsRecipe, itemNutrition, itemPdv, judgeDay, nutritionFromItems, plannedItemData } from './plan-items';
import { dayPotassium, potassiumOf, withPotassiumLimit } from './potassium-limit';
import { rebuildDays, ReplacedReason, reuseDays } from './plan-rework';

const DAY_MS = 24 * 60 * 60 * 1000;
const PREFERRED_SIMILAR_LIMIT = 50;
/** Extra trusted candidates per slot richest in the person's vitamins and minerals (ch.110). */
// Held-out seed 20270118 (rule fixed beforehand): shortfall 0.388 -> 0.258, targets kept.
export const MICRONUTRIENT_RICH_CANDIDATES = 100;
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
  potassiumLimitMg: number | null = null,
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
      potassium: potassiumLimitMg === null ? null : dayPotassium([
        ...eaten, ...sides,
        // A dish the ML service no longer knows has no figure either.
        ...items.filter((item) => item.dayIndex === dayIndex && !byId.has(item.recipeId)).map(() => ({}) as RecipeSummary),
      ], potassiumLimitMg),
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

/** The daily targets of a plan, from the person's calculated needs. */
function metricsTargets({ macroTargets: macros }: HealthMetrics): NutritionTargets {
  return {
    proteinG: macros.proteinG,
    proteinUpperLimitG: macros.proteinUpperLimitG,
    fatG: macros.fatG,
    carbohydrateG: macros.carbohydrateG,
    saturatedFatMaxG: macros.saturatedFatMaxG,
    sodiumMaxMg: macros.sodiumMaxMg,
    // ch.99 (user decision): fibre is a target like the others.
    fiberMinG: macros.fiberMinG,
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

type PlanWithItems = MealPlan & { items: MealPlanItem[] };

interface Replacement {
  recipe: RecipeSummary;
  score: number;
  servings: number;
}

/** What a swap stores; historyKept = false starts the item's list of swapped-away dishes over. */
type ChosenReplacement = Replacement & { historyKept: boolean; filters: PreferenceFilters };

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

export { DEFAULT_TIME_ZONE, todayInTimeZone };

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

/** The dishes of an item's day with this dish in its place. */
function dayWith(plan: PlanWithItems, item: MealPlanItem, choice: { recipe: RecipeSummary; servings: number }): DishRow[] {
  return [
    ...plan.items.filter((other) => other.dayIndex === item.dayIndex && other.id !== item.id),
    {
      ...item,
      recipeId: choice.recipe.id,
      recipeName: choice.recipe.name,
      category: choice.recipe.category,
      calories: choice.recipe.calories,
      servings: choice.servings,
      ...itemPdv(choice.recipe),
    },
  ];
}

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
  return judgeDay(dayWith(plan, item, choice), sides, plan.targetDailyCalories, targets).onTarget;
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

/** Ch.114: no other side food keeps the day on its targets. */
function noAlternativeSideFood(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'no_alternative_side_food',
    message: 'No other side food keeps this day within its targets.',
  });
}

/** Ch.125: plans made from typed calories (before ch.84) have no nutrition targets to plan for. */
function targetsMissing(): ConflictException {
  return new ConflictException({
    code: 'meal_plan_targets_missing',
    message: 'This plan has no nutrition targets, so its dishes cannot be planned again; create a new plan.',
  });
}

/** The dishes of one day as eaten, with the estimates of `known` (one item may be left out). */
function dishesAsEaten(
  plan: PlanWithItems, dayIndex: number, known: ReadonlyMap<number, RecipeSummary>, exceptItemId?: string,
): RecipeSummary[] {
  return plan.items
    .filter((other) => other.dayIndex === dayIndex && other.id !== exceptItemId)
    .map((other) => scaleRecipe(
      { ...itemAsRecipe(other), estimatedMicronutrients: known.get(other.recipeId)?.estimatedMicronutrients ?? null },
      other.servings,
    ));
}

/** The items of each day, in the order they are eaten. */
function planDays(plan: PlanWithItems): Array<{ dayIndex: number; items: MealPlanItem[] }> {
  return Array.from({ length: plan.days }, (_, dayIndex) => ({
    dayIndex,
    items: plan.items.filter((item) => item.dayIndex === dayIndex).sort((a, b) => a.position - b.position),
  }));
}

/** Everything a rebuild depends on: dishes, servings, side foods. */
function planSnapshot(plan: PlanWithItems): string {
  return JSON.stringify([
    plan.items.map((item) => `${item.id}:${item.recipeId}:${item.servings}`).sort(),
    parseSideFoods(plan.sideFoods)?.days ?? null,
  ]);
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
    /** Ch.131: optional so services built without a database in tests still work. */
    @Optional() private readonly hiddenRecipes?: HiddenRecipesService,
    /** Ch.136: optional for the same reason; without it no plan is counted. */
    @Optional() private readonly subscriptions?: SubscriptionsService,
  ) {}

  /**
   * Ch.136 (U11): an account's new, rebuilt or reused plan counts towards its month (4 on Free, ch.145; Premium
   * not counted, ch.158). Counted before the work so the next one is refused at once; given back when making it fails.
   */
  private async counted<T>(principal: Principal, work: () => Promise<T>): Promise<T> {
    // Ch.158: a guest session makes at most GUEST_MAX_PLANS plans, counted the same way.
    const release = principal.kind === 'guest'
      ? await this.guestSessions.reservePlan(principal.guestSessionId)
      : this.subscriptions ? await this.subscriptions.reservePlan(principal.userId) : null;
    if (!release) return work();
    try {
      return await work();
    } catch (error) {
      await release().catch(() => undefined);
      throw error;
    }
  }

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
      this.refuseDialysis(conditions);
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
    this.refuseDialysis(metrics.conditions);
    const preferences = JSON.parse(JSON.stringify(input.preferences ?? {})) as Prisma.InputJsonObject;
    await this.guestSessions.savePreferences(principal.guestSessionId, preferences);
    return {
      filters: withConditionExclusions(toPreferenceFilters(input.preferences ?? {}), metrics.conditions),
      bloodType: input.preferences?.bloodType ?? null,
      conditions: metrics.conditions,
      history: EMPTY_HISTORY,
      metrics,
      goal: input.health.goal as string,
    };
  }

  /** Ch.128: needs on dialysis are different, and no source of this app gives them. */
  private refuseDialysis(conditions: readonly HealthCondition[]) {
    if (!refusesPlans(conditions)) return;
    throw new UnprocessableEntityException({
      code: 'dialysis_needs_dietitian',
      message: 'No meal plan is made for a person on dialysis; the diet has to come from the kidney care team.',
    });
  }

  private healthRequired(message: string) {
    return new UnprocessableEntityException({ code: 'calorie_target_required', message });
  }

  async create(principal: Principal, input: CreateMealPlanDto): Promise<MealPlanDto> {
    return this.counted(principal, () => this.createPlan(principal, input));
  }

  private async createPlan(principal: Principal, input: CreateMealPlanDto): Promise<MealPlanDto> {
    // A guest plan fits in the 3-day trial (ch.93): checked before anything is stored.
    if (principal.kind === 'guest') {
      if ((input.days ?? GUEST_MAX_PLAN_DAYS) > GUEST_MAX_PLAN_DAYS) {
        throw new BadRequestException({
          code: 'guest_plan_too_long',
          message: `A guest meal plan has at most ${GUEST_MAX_PLAN_DAYS} days; create an account for up to ${FREE_MAX_PLAN_DAYS}.`,
          details: { maxDays: GUEST_MAX_PLAN_DAYS },
        });
      }
    }
    // Ch.145: Free plans up to 7 days, Premium up to 14 (ch.166: 28 on the 12-month plan); the default stays 7 days.
    const premium = await this.isPremium(principal);
    const days = input.days ?? (principal.kind === 'guest' ? GUEST_MAX_PLAN_DAYS : FREE_MAX_PLAN_DAYS);
    await this.checkPlanLength(principal, days);
    const mealsPerDay = input.mealsPerDay ?? 3;
    const { filters, bloodType, conditions, history, metrics, goal } = await this.planContext(principal, input);
    const preferred = await this.preferredRecipes(history);
    // ch.107 (user choice): an account's new plan avoids the dishes of its
    // two latest plans (ch.145: five on Premium); a slot falls back to them when too few dishes are
    // left, and a day that then misses a target is taken from the plan built
    // without avoiding them (keepTargetDays). Guests plan as before.
    // PLAN_AVOID_PREVIOUS=0 plans as in ch.106.
    const previous = await this.recentPlanDishes(principal, premium);
    const basis = this.planBasis({ filters, bloodType, conditions, history, metrics, mealsPerDay, preferred });
    const built = await this.buildDays(basis, { days, previous });
    const plan = await this.storePlan(principal, basis, built, {
      startDate: input.startDate,
      timeZone: input.timeZone,
      goal,
      strategy: (preferred.size > 0 ? 'slot-greedy+liked' : 'slot-greedy') + '+macro+portions',
    });
    return this.toDto(plan);
  }

  /** Stores the days of a new plan with everything a later change of it needs. */
  private async storePlan(
    principal: Principal,
    basis: PlanBasis,
    built: BuiltDay[],
    info: { startDate?: string; timeZone?: string; goal: string; strategy: string; name?: string | null; note?: string | null },
  ): Promise<PlanWithItems> {
    // A calendar date (stored as DATE): today in the user's time zone, not in UTC.
    const date = info.startDate?.slice(0, 10)
      ?? todayInTimeZone(info.timeZone ?? this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE));
    const sideFoods = this.storedSides(basis, built.map(({ sides }, dayIndex) => ({ dayIndex, foods: sides ?? [] })));
    const plan = await withDatabase(() =>
      this.prisma.mealPlan.create({
        data: {
          id: randomUUID(),
          ...ownerWhere(principal),
          name: info.name ?? null,
          note: info.note ?? null,
          startDate: new Date(`${date}T00:00:00.000Z`),
          days: built.length,
          mealsPerDay: basis.mealsPerDay,
          targetDailyCalories: basis.dailyCalories,
          goal: info.goal,
          strategy: info.strategy,
          nutritionTargets: basis.targets as unknown as Prisma.InputJsonObject,
          // Swaps reuse these, so a dish swapped later obeys the same restrictions.
          preferenceFilters: planPreferenceSnapshot(
            basis.filters, basis.bloodType, basis.conditions, basis.potassiumLimitMg,
          ) as unknown as Prisma.InputJsonObject,
          ...(sideFoods ? { sideFoods: sideFoods as unknown as Prisma.InputJsonObject } : {}),
          items: {
            create: built.flatMap(({ day }, dayIndex) => day.items.map((item) => ({
              id: randomUUID(), dayIndex, position: item.position, slot: item.slot, ...plannedItemData(item),
            }))),
          },
        },
        include: { items: true },
      }),
    );
    // Ch.135 (A6): a guest plan is counted per day; the count stays after the trial ends and is never linked to it.
    if (principal.kind === 'guest') {
      await addDailyCount(this.prisma, 'guest_plans', this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE));
    }
    return plan;
  }

  /** Recipes similar to the best-rated ones; they get a bonus in the plan. */
  private async preferredRecipes(history: RatingHistory): Promise<Set<number>> {
    if (history.liked.length === 0) return new Set();
    const similar = await this.mlClient.similarRecipes(history.liked.slice(0, 3), PREFERRED_SIMILAR_LIMIT);
    return new Set(similar.map((recipe) => recipe.id));
  }

  /** What a plan made from body metrics is planned for, with the service's switches. */
  private planBasis({ metrics, ...input }: Pick<
    PlanBasis, 'filters' | 'bloodType' | 'conditions' | 'history' | 'mealsPerDay' | 'preferred'
  > & { metrics: HealthMetrics }): PlanBasis {
    const goals = planMicronutrientGoals(metrics.micronutrientTargets);
    return {
      ...input,
      dailyCalories: metrics.targetDailyCalories,
      targets: metricsTargets(metrics),
      sugarMaxG: metrics.macroTargets.sugarMaxG,
      // ch.102 (user choice): vitamins and minerals are a secondary preference
      // (planner step 7); PLAN_MICRONUTRIENTS=0 plans as in ch.101.
      goals: this.config.get<string>('PLAN_MICRONUTRIENTS', '1') === '0' ? undefined : goals,
      pointGoals: goals,
      upperLimits: sideFoodUpperLimits(metrics.micronutrientTargets),
      potassiumLimitMg: metrics.potassiumLimitMg,
      ...this.planSwitches(input.filters, input.conditions),
    };
  }

  private planSwitches(filters: PreferenceFilters, conditions: readonly HealthCondition[]) {
    return {
      sideFoods: this.config.get<string>('PLAN_SIDE_FOODS', '1') === '0' ? [] : this.sideFoodsFor(filters, conditions),
      richCandidates: this.micronutrientRichCandidates(),
      mergeKnown: this.config.get<string>('PLAN_MERGE_KNOWN', '1') !== '0',
      adjustSideAlternatives: this.sideAlternativesAdjust(),
    };
  }

  private buildDays(basis: PlanBasis, request: DaysToBuild): Promise<BuiltDay[]> {
    return this.orNotEnoughRecipes(buildDays(this.mlClient, basis, request));
  }

  private async orNotEnoughRecipes<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof InsufficientCandidatesError)) throw error;
      throw new UnprocessableEntityException({
        code: 'not_enough_recipes',
        message: `Not enough recipes match your preferences for ${error.slot}; relax dietary filters, excluded ingredients or cooking time.`,
        details: { slot: error.slot },
      });
    }
  }

  /** The side_foods column of a plan; null when no side food passes the filters. */
  private storedSides(basis: PlanBasis, days: StoredSideFoods['days']): StoredSideFoods | null {
    if (basis.sideFoods.length === 0) return null;
    return { version: 1, share: SIDE_FOOD_SHARE, goals: basis.goals ?? null, upperLimits: basis.upperLimits, days };
  }

  /** Refuses a plan longer than the account's tier allows (ch.145, ch.166). Guests are checked in createPlan. */
  private async checkPlanLength(principal: Principal, days: number): Promise<void> {
    // Every account may make plans this long, so nothing has to be looked up.
    if (principal.kind !== 'user' || days <= FREE_MAX_PLAN_DAYS) return;
    const maxDays = this.subscriptions ? await this.subscriptions.maxPlanDays(principal.userId) : FREE_MAX_PLAN_DAYS;
    if (days <= maxDays) return;
    throw new ForbiddenException({
      code: 'plan_too_long',
      message: `Your meal plans have at most ${maxDays} days; Premium plans up to ${PREMIUM_MAX_PLAN_DAYS}, `
        + `with the 12-month plan up to ${YEAR_MAX_PLAN_DAYS}.`,
      details: { maxDays, premiumMaxDays: PREMIUM_MAX_PLAN_DAYS, yearMaxDays: YEAR_MAX_PLAN_DAYS },
    });
  }

  /** Whether the caller is an account with Premium in force (ch.145); false for guests. */
  private async isPremium(principal: Principal): Promise<boolean> {
    if (principal.kind !== 'user' || !this.subscriptions) return false;
    return this.subscriptions.isPremium(principal.userId);
  }

  /**
   * Dishes of the account's latest plans (ch.107: 2; ch.145: 5 on Premium); null for guests, without a plan,
   * or when switched off.
   */
  private async recentPlanDishes(principal: Principal, premium?: boolean): Promise<PreviousDishes | null> {
    if (principal.kind !== 'user' || this.config.get<string>('PLAN_AVOID_PREVIOUS', '1') === '0') {
      return null;
    }
    const avoided = (premium ?? await this.isPremium(principal)) ? PREMIUM_PLANS_AVOIDED : FREE_PLANS_AVOIDED;
    const recent = await withDatabase(() =>
      this.prisma.mealPlan.findMany({
        where: { userId: principal.userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: avoided,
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
      name: plan.name ?? null,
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
    return this.photosOf(await this.findOwned(principal, planId), true);
  }

  /**
   * Ch.150 (U20): the plan as a share link shows it. Nothing that names the owner's health:
   * no note, health conditions or potassium limit (blood type is only in the photos part).
   */
  async sharedPlan(planId: string): Promise<MealPlanDto> {
    const dto = await this.toDto(await this.findById(planId));
    // Ch.158: nor the goal or the nutrient targets: the protein range is g per kg of body weight (the weight can be
    // worked back from it) and the sodium, potassium and other limits follow the health conditions. The calorie
    // target stays (the page says each day is within ±5 % of it, ch.155).
    return {
      ...dto, note: null, healthConditions: [], potassiumLimitMg: null, swapAvailable: false, goal: '', nutritionTargets: null,
    };
  }

  /** Ch.150: photos and vitamins for a share link, without blood type or condition foods. */
  async sharedPhotos(planId: string): Promise<MealPlanPhotosDto> {
    return this.photosOf(await this.findById(planId), false);
  }

  private async photosOf(plan: PlanWithItems, personal: boolean): Promise<MealPlanPhotosDto> {
    const recipes = await this.mlClient.recipesByIds(
      [...new Set(plan.items.map((item) => item.recipeId))],
      { includeMicronutrients: true },
    );
    const preferences = parsePlanPreferences(plan.preferenceFilters);
    const cuisines = preferences?.cuisines ?? [];
    const bloodType = personal ? (preferences?.bloodType ?? null) : null;
    const conditions = personal ? (preferences?.conditions ?? []) : [];
    const potassiumLimitMg = personal ? (preferences?.potassiumLimitMg ?? null) : null;
    return {
      limitedFoods: conditionsLimitFoods(conditions)
        ? recipes.flatMap((recipe) => limitedFoodsByCondition(recipe.ingredients, conditions)
            .map((found) => ({ recipeId: recipe.id, ...found })))
        : null,
      bloodTypeFoods: bloodType
        ? {
            bloodType,
            items: recipes.map((recipe) => ({
              recipeId: recipe.id, ...bloodTypeMatch(recipe.ingredients, bloodType),
            })),
          }
        : null,
      micronutrients: planDayMicronutrients(
        plan.items, recipes, parseSideFoods(plan.sideFoods), potassiumLimitMg,
      ),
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
    // Ch.121: a dish the person picked from the list, or the best one (Swap dish).
    return this.swaps.run(planId, () => this.swapDish(principal, planId, itemId, requestedRecipeId, (plan, item) => (
      chosenRecipeId === undefined
        ? this.findReplacement(principal, plan, item)
        : this.chosenReplacement(principal, plan, item, chosenRecipeId)
    )));
  }

  private async swapDish(
    principal: Principal,
    planId: string,
    itemId: string,
    requestedRecipeId: number,
    choose: (plan: PlanWithItems, item: MealPlanItem) => Promise<ChosenReplacement>,
  ): Promise<MealPlanDto> {
    for (let attempt = 1; attempt <= SWAP_ATTEMPTS; attempt += 1) {
      const plan = await this.findOwned(principal, planId);
      const item = findItem(plan, itemId);
      if (item.recipeId !== requestedRecipeId) throw planChanged();

      const replacement = await choose(plan, item);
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

  /** The restrictions a change of a stored plan obeys: the plan's own and the account's current ones. */
  private async planRestrictions(principal: Principal, plan: PlanWithItems) {
    const stored = parsePlanPreferences(plan.preferenceFilters);
    if (!stored) throw filtersMissing();
    // A guest's session only holds the preferences of the latest plan; use this plan's own filters.
    if (principal.kind !== 'user') {
      return { stored, filters: swapPreferenceFilters(stored, null), history: EMPTY_HISTORY };
    }
    const [current, history] = await Promise.all([
      this.profilesService.preferenceFilters(principal.userId),
      this.ratingsService.history(principal.userId),
    ]);
    return { stored, filters: swapPreferenceFilters(stored, current), history };
  }

  /**
   * What a swap of one item chooses with: the filters, the rest of the day,
   * its targets and the attempts (ch.108 history first). Shared by the swap
   * and by the list of "Choose own dish" (ch.121), so both judge a dish alike.
   */
  private async replacementSetup(principal: Principal, plan: PlanWithItems, item: MealPlanItem) {
    const { stored, filters, history } = await this.planRestrictions(principal, plan);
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

    // Ch.129: what a doctor's potassium limit leaves for this dish. A day above it already may not get
    // more than it has now, and the new dish must have a figure.
    const limitMg = stored.potassiumLimitMg;
    let potassiumLeft: number | null = null;
    if (limitMg !== null) {
      const known = new Map((await this.mlClient.recipesByIds(
        [...sameDayOthers, item].map((dish) => dish.recipeId), { includeMicronutrients: true },
      )).map((recipe) => [recipe.id, recipe]));
      const amount = (dish: MealPlanItem) => {
        const recipe = known.get(dish.recipeId);
        return (recipe ? potassiumOf(recipe) ?? 0 : 0) * dish.servings;
      };
      potassiumLeft = Math.max(1, amount(item), limitMg - sameDayOthers.reduce((sum, other) => sum + amount(other), 0));
    }
    const potassiumFits = (choice: { recipe: RecipeSummary; servings: number }) => {
      if (potassiumLeft === null) return true;
      const amount = potassiumOf(choice.recipe);
      return amount !== null && amount * choice.servings <= potassiumLeft + 1e-6;
    };

    const attempts = [
      { excluded: withHistory, relaxed: false },
      { excluded: withHistory, relaxed: true },
      // Nothing else fits: dishes swapped away may come back, and the history starts over.
      ...(withHistory.size > inPlan.size
        ? [{ excluded: inPlan, relaxed: false }, { excluded: inPlan, relaxed: true }]
        : []),
    ];
    const fetch = (excluded: Set<number>, relaxed: boolean) => fetchCandidates(
      this.mlClient,
      spec,
      dayCalories,
      filters,
      {
        limit: REPLACE_CANDIDATES,
        exclude: [...excluded],
        blockedNames: history.blockedNames,
        relaxed,
        macroShares: MACRO_AWARE_RETRIEVAL && plan.nutritionTargets
          ? targetMacroShares(
              plan.nutritionTargets as unknown as NutritionTargets,
              plan.targetDailyCalories,
            )
          : undefined,
        includeMicronutrients: sideFoods !== null || limitMg !== null,
        // Portions are chosen later, so half as much again may still fit.
        maxPotassiumMgPer1000Kcal: potassiumLeft === null
          ? undefined : Math.ceil((1.5 * potassiumLeft * 1000) / item.targetCalories),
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
      potassiumFits,
    };
  }

  private async findReplacement(
    principal: Principal,
    plan: PlanWithItems,
    item: MealPlanItem,
  ): Promise<ChosenReplacement> {
    const setup = await this.replacementSetup(principal, plan, item);
    const { filters, withHistory, others, dayCalories, targets, groups } = setup;
    let replacement: Replacement | null = null;
    let historyKept = true;
    for (const { excluded, relaxed } of setup.attempts) {
      const candidates = await setup.fetch(excluded, relaxed);
      const choose = (pool: RecipeSummary[]): Replacement | null => {
        let left = pool;
        for (;;) {
          const choice = chooseReplacement(left, ...setup.chooseArgs(excluded));
          if (!choice || setup.potassiumFits(choice)) return choice;
          left = left.filter((recipe) => recipe.id !== choice.recipe.id);
        }
      };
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
      }).filter(setup.potassiumFits);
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
  ): Promise<ChosenReplacement> {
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

  /** Ch.124: name and note of an account's plan; a field left out stays as it is. */
  async describe(principal: Principal, planId: string, input: DescribeMealPlanDto): Promise<MealPlanDto> {
    const result = await withDatabase(() => this.prisma.mealPlan.updateMany({
      where: { id: planId, ...ownerWhere(principal) },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    }));
    if (result.count === 0) {
      throw new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
    }
    return this.get(principal, planId);
  }

  /** The dishes of a plan with the recipe data the planner works with. */
  private async knownDishes(plan: PlanWithItems) {
    const recipes = await this.mlClient.recipesByIds(
      [...new Set(plan.items.map((item) => item.recipeId))],
      { includeMicronutrients: true },
    );
    return new Map(recipes.map((recipe) => [recipe.id, recipe]));
  }

  /**
   * Ch.125 (U12): keep some dishes of a plan and plan the rest again, for the
   * whole plan or one day. Stored only when the plan is still as it was read;
   * otherwise planned again, like a swap. See rebuildDays for what is accepted.
   */
  async rebuild(principal: Principal, planId: string, input: RebuildMealPlanDto): Promise<RebuiltMealPlanDto> {
    return this.counted(principal, () => this.rebuildPlan(principal, planId, input));
  }

  private async rebuildPlan(principal: Principal, planId: string, input: RebuildMealPlanDto): Promise<RebuiltMealPlanDto> {
    return this.swaps.run(planId, async () => {
      for (let attempt = 1; attempt <= SWAP_ATTEMPTS; attempt += 1) {
        const plan = await this.findOwned(principal, planId);
        // Ch.168 (user decision 22/12/2026): rebuilding counts as a plan, so like making one again (ch.158) it keeps
        // to the length of the tier now; a 28-day plan from the 12-month plan stays readable and its dishes can still
        // be swapped one by one, which is not counted. Refused before anything is made; the plan is given back.
        await this.checkPlanLength(principal, plan.days);
        // The person chose among dishes that are no longer all there.
        if (input.keepItemIds.some((id) => !plan.items.some((item) => item.id === id))) throw planChanged();
        const keep = new Set(input.keepItemIds);
        const changing = plan.items.filter((item) => !keep.has(item.id)
          && (input.dayIndex === undefined || item.dayIndex === input.dayIndex));
        if (changing.length === 0) {
          throw new BadRequestException({
            code: 'nothing_to_rebuild', message: 'Every dish is kept; leave at least one out.',
          });
        }
        const { stored, filters, history } = await this.planRestrictions(principal, plan);
        const targets = planTargets(plan);
        if (!targets) throw targetsMissing();
        const sideFoods = parseSideFoods(plan.sideFoods);
        const goals = sideFoods?.goals ?? undefined;
        const [known, recent, preferred] = await Promise.all([
          this.knownDishes(plan), this.recentPlanDishes(principal), this.preferredRecipes(history),
        ]);
        const basis: PlanBasis = {
          ...this.planSwitches(filters, stored.conditions),
          ...(sideFoods ? {} : { sideFoods: [] }),
          filters,
          history,
          preferred,
          conditions: stored.conditions,
          bloodType: stored.bloodType,
          mealsPerDay: plan.mealsPerDay,
          dailyCalories: plan.targetDailyCalories,
          targets,
          sugarMaxG: fiberSugarLimits(plan.targetDailyCalories).sugarMaxG,
          goals,
          pointGoals: goals,
          upperLimits: sideFoods?.upperLimits ?? {},
          potassiumLimitMg: stored.potassiumLimitMg,
        };
        const days = planDays(plan).map(({ dayIndex, items }) => ({
          dayIndex,
          rows: items,
          sides: daySideFoods(sideFoods, dayIndex),
          dishes: items.map((item) => ({
            position: item.position, servings: item.servings, recipe: known.get(item.recipeId) ?? itemAsRecipe(item),
          })),
        }));
        const at = (dayIndex: number, position: number) =>
          plan.items.find((item) => item.dayIndex === dayIndex && item.position === position)!;
        const { changed, unchanged } = await this.orNotEnoughRecipes(rebuildDays(this.mlClient, basis, days, {
          dayIndexes: [...new Set(changing.map((item) => item.dayIndex))],
          keep: (dayIndex, position) => keep.has(at(dayIndex, position).id),
          // Dishes swapped away before are avoided like those of the latest plans.
          previous: {
            ids: new Set([...(recent?.ids ?? []), ...changing.flatMap((item) => item.replacedRecipeIds)]),
            names: recent?.names ?? new Set(),
          },
        }));
        if (changed.length === 0) {
          throw new UnprocessableEntityException({
            code: 'no_rebuild_keeps_targets',
            message: 'No other dishes around the ones you keep meet the targets. Keep fewer dishes.',
          });
        }
        const updated = await this.withLockedPlan(principal, planId, async (tx, current) => {
          if (planSnapshot(current) !== planSnapshot(plan)) return false;
          for (const { day, dayIndex } of changed) {
            for (const planned of day.items) {
              if (planned.locked) continue;
              const item = at(dayIndex, planned.position);
              await tx.mealPlanItem.update({
                where: { id: item.id },
                data: {
                  ...plannedItemData(planned),
                  replacedRecipeIds: [...item.replacedRecipeIds, item.recipeId].slice(-REPLACED_HISTORY_MAX),
                },
              });
            }
          }
          if (sideFoods) {
            const changedSides = new Map(changed.map(({ dayIndex, sides }) => [dayIndex, sides ?? []]));
            const sideDays = [
              ...sideFoods.days.filter((day) => !changedSides.has(day.dayIndex)),
              ...[...changedSides].map(([dayIndex, foods]) => ({ dayIndex, foods })),
            ].sort((a, b) => a.dayIndex - b.dayIndex);
            await tx.mealPlan.update({
              where: { id: planId },
              data: { sideFoods: { ...sideFoods, days: sideDays } as unknown as Prisma.InputJsonObject },
            });
          }
          return true;
        });
        if (updated) {
          return {
            plan: await this.get(principal, planId),
            changedDays: changed.map((day) => day.dayIndex),
            unchangedDays: unchanged,
          };
        }
      }
      throw planChanged();
    });
  }

  /**
   * Ch.125 (U7): a new plan from an old one, for a new date. Everything is
   * checked against the account as it is now: targets from the current body
   * metrics, restrictions, blocked recipes. The dishes of the latest plans are
   * not avoided here: repeating them is the point.
   */
  async reuse(principal: Principal, planId: string, input: ReuseMealPlanDto): Promise<ReusedMealPlanDto> {
    return this.counted(principal, () => this.reusePlan(principal, planId, input));
  }

  private async reusePlan(principal: Principal, planId: string, input: ReuseMealPlanDto): Promise<ReusedMealPlanDto> {
    const old = await this.findOwned(principal, planId);
    // Ch.158: a plan made again is a new plan, so it keeps to the length of the tier now (a 14-day plan from a
    // Premium period cannot be made again on Free). Refused before anything is made; the plan is given back.
    await this.checkPlanLength(principal, old.days);
    const { filters, bloodType, conditions, history, metrics, goal } = await this.planContext(principal, {});
    const [known, preferred] = await Promise.all([this.knownDishes(old), this.preferredRecipes(history)]);
    const allowed = new Set(await this.passingRestrictions([...known.keys()], filters));
    const disliked = new Set(history.disliked);
    const hidden = new Set(this.hiddenRecipes ? await this.hiddenRecipes.ids() : []);
    // Ch.127: foods to limit with the conditions of today; a dish the old plan already had to keep for them stays.
    const before = parsePlanPreferences(old.preferenceFilters)?.conditions ?? [];
    const limitedNow = (recipe: RecipeSummary) =>
      limitedFoods(recipe.ingredients, conditions).some((food) => !limitedFoods(recipe.ingredients, before).includes(food));
    const refusal = (item: MealPlanItem): ReplacedReason | null => {
      const recipe = known.get(item.recipeId);
      if (!recipe || recipe.calories === null) return 'unavailable';
      if (hidden.has(item.recipeId)) return 'hidden';
      if (disliked.has(item.recipeId) || history.blockedNames.has(recipeNameKey(recipe.name))) return 'blocked';
      if (!allowed.has(item.recipeId)) return 'restrictions';
      return limitedNow(recipe) ? 'condition' : null;
    };
    const basis = this.planBasis({
      filters, bloodType, conditions, history, metrics, mealsPerDay: old.mealsPerDay, preferred,
    });
    const days = planDays(old).map(({ items }) => {
      const checked = items.map((item) => ({ item, reason: refusal(item) }));
      return {
        dishes: checked.filter(({ reason }) => reason === null).map(({ item }) => ({
          position: item.position, servings: item.servings, recipe: known.get(item.recipeId)!,
        })),
        refused: checked.flatMap(({ item, reason }) => (reason ? [{ position: item.position, reason }] : [])),
      };
    });
    const reused = await this.orNotEnoughRecipes(reuseDays(this.mlClient, basis, days));
    const plan = await this.storePlan(principal, basis, reused.days, {
      startDate: input.startDate, timeZone: input.timeZone, goal, strategy: old.strategy, name: old.name, note: old.note,
    });
    return {
      plan: await this.toDto(plan),
      keptDishes: reused.keptDishes,
      servingsChanged: reused.servingsChanged,
      replaced: reused.replaced.map(({ dayIndex, position, reason }) => {
        const before = old.items.find((item) => item.dayIndex === dayIndex && item.position === position)!;
        return {
          dayIndex,
          slot: before.slot,
          from: before.recipeName,
          to: reused.days[dayIndex].day.items.find((item) => item.position === position)!.recipe.name,
          reason,
        };
      }),
    };
  }

  /** The given recipes that pass diet, excluded ingredients and cooking time (ch.125). */
  private async passingRestrictions(recipeIds: number[], filters: PreferenceFilters): Promise<number[]> {
    if (recipeIds.length === 0) return [];
    const passing = await this.mlClient.profileRecommendations({
      dietary: filters.dietary,
      excludedIngredients: filters.excludedIngredients,
      maxCookMinutes: filters.maxCookMinutes,
      onlyRecipeIds: recipeIds,
      strict: true,
      limit: recipeIds.length,
    });
    return passing.map((recipe) => recipe.id);
  }

  /**
   * Ch.125 (U13): what stands against one recipe anywhere in a plan, or null.
   * The same rules as a swap: the plan's restrictions and the current ones, no
   * dish twice, nothing blocked or rated 1-2 stars.
   */
  private async placementRefusal(
    plan: PlanWithItems, recipe: RecipeSummary, filters: PreferenceFilters, history: RatingHistory,
  ): Promise<PlacementRefusal | null> {
    const name = recipeNameKey(recipe.name);
    const sameDish = (item: MealPlanItem) =>
      item.recipeId === recipe.id || (name !== '' && recipeNameKey(item.recipeName) === name);
    if (plan.items.some(sameDish)) return 'in_plan';
    if (history.disliked.includes(recipe.id) || history.blockedNames.has(name)) return 'blocked';
    if (this.hiddenRecipes && (await this.hiddenRecipes.isHidden(recipe.id))) return 'hidden';
    if (!recipe.calories) return 'no_calories';
    if (!RELAXED_CATEGORIES.some((category) => category === (recipe.category ?? 'other'))) return 'not_a_meal';
    return (await this.passingRestrictions([recipe.id], filters)).length > 0 ? null : 'restrictions';
  }

  /**
   * The recipe in place of one dish: with the portion nearest to the meal's
   * calories, or else another allowed one, when the day then stays on target (a
   * day already off target may not get further off). The side foods are chosen
   * again, as after a swap.
   */
  private placement(
    plan: PlanWithItems, item: MealPlanItem, recipe: RecipeSummary, filters: PreferenceFilters,
    known: ReadonlyMap<number, RecipeSummary>,
  ): { fits: boolean; servings: number; after: DayJudgement } {
    const sideFoods = parseSideFoods(plan.sideFoods);
    const targets = planTargets(plan);
    const otherDishes = dishesAsEaten(plan, item.dayIndex, known, item.id);
    const calories = recipe.calories ?? 0;
    const portions = SERVING_OPTIONS
      .filter((servings) => servingAllowed(calories, servings, item.targetCalories))
      .sort((a, b) => Math.abs(calories * a - item.targetCalories) - Math.abs(calories * b - item.targetCalories));
    const judge = (rows: DishRow[], sides: StoredSideFood[]) => judgeDay(rows, sides, plan.targetDailyCalories, targets);
    const now = judge(
      plan.items.filter((other) => other.dayIndex === item.dayIndex), daySideFoods(sideFoods, item.dayIndex),
    );
    let nearest: { servings: number; after: DayJudgement } | null = null;
    for (const servings of portions) {
      let sides: StoredSideFood[] = [];
      if (sideFoods && targets) {
        const context = this.sideFoodContext(
          plan, sideFoods, targets, [...otherDishes, scaleRecipe(recipe, servings)], filters,
        );
        sides = storeSideFoods(
          chooseSideFoods({ ...context, usage: sideFoodUsage(sideFoods, item.dayIndex) }).sides, context,
        );
      }
      const after = judge(dayWith(plan, item, { recipe, servings }), sides);
      if (after.onTarget || (!now.onTarget && after.penalty <= now.penalty + 1e-9)) return { fits: true, servings, after };
      if (!nearest || after.penalty < nearest.after.penalty) nearest = { servings, after };
    }
    // One serving is always allowed, so there is at least one try.
    return { fits: false, ...nearest! };
  }

  /** GET /meal-plans/:id/places: for every meal of the plan, whether this recipe could take its place. */
  async places(principal: Principal, planId: string, recipeId: number): Promise<RecipePlacesDto> {
    const plan = await this.findOwned(principal, planId);
    const { filters, history } = await this.planRestrictions(principal, plan);
    const recipe = await this.recipeForPlan(recipeId);
    const refusal = await this.placementRefusal(plan, recipe, filters, history);
    if (refusal) return { recipeId, refusal, places: [] };
    const known = await this.knownDishes(plan);
    const places = planDays(plan).flatMap(({ items }) => items).map((item): RecipePlaceDto => {
      const { fits, servings, after } = this.placement(plan, item, recipe, filters, known);
      return {
        itemId: item.id,
        dayIndex: item.dayIndex,
        slot: item.slot,
        recipeId: item.recipeId,
        recipeName: item.recipeName,
        fits,
        servings,
        dayCalories: after.totalCalories,
        caloriesOff: !after.withinTolerance,
        offTargets: after.nutrition?.offTargets ?? [],
      };
    });
    return { recipeId, refusal: null, places };
  }

  /** POST /meal-plans/:id/items/:itemId/place: the recipe takes the place of this dish, or a 422 says why not. */
  async placeRecipe(
    principal: Principal, planId: string, itemId: string, input: PlaceRecipeDto,
  ): Promise<MealPlanDto> {
    return this.swaps.run(planId, () => this.swapDish(principal, planId, itemId, input.recipeId, async (plan, item) => {
      const { filters, history } = await this.planRestrictions(principal, plan);
      const recipe = await this.recipeForPlan(input.newRecipeId);
      const refusal = await this.placementRefusal(plan, recipe, filters, history);
      if (refusal) {
        throw new UnprocessableEntityException({
          code: 'dish_not_allowed',
          message: 'This recipe cannot be added to this plan.',
          details: { reason: refusal },
        });
      }
      const { fits, servings, after } = this.placement(plan, item, recipe, filters, await this.knownDishes(plan));
      if (!fits) {
        throw new UnprocessableEntityException({
          code: 'dish_breaks_targets',
          message: 'With this recipe the day would miss its targets.',
          details: {
            dayCalories: after.totalCalories,
            caloriesOff: !after.withinTolerance,
            offTargets: after.nutrition?.offTargets ?? [],
          },
        });
      }
      const [scored] = scoreCandidates([recipe], item.targetCalories);
      return { recipe, servings, score: scored?.score ?? 0, historyKept: true, filters };
    }));
  }

  private async recipeForPlan(recipeId: number): Promise<RecipeSummary> {
    const [recipe] = await this.mlClient.recipesByIds([recipeId], { includeMicronutrients: true });
    if (!recipe) throw new NotFoundException({ code: 'recipe_not_found', message: 'Recipe not found.' });
    return recipe;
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
    const ids = plan.items.filter((other) => other.dayIndex === dayIndex && other.id !== exceptItemId)
      .map((other) => other.recipeId);
    const known = await this.mlClient.recipesByIds(ids, { includeMicronutrients: true });
    return dishesAsEaten(plan, dayIndex, new Map(known.map((recipe) => [recipe.id, recipe])), exceptItemId);
  }

  /** What a day's side foods are chosen with (the goals and limits stored in the plan). */
  private sideFoodContext(
    plan: PlanWithItems,
    sideFoods: StoredSideFoods,
    targets: NonNullable<ReturnType<typeof planTargets>>,
    dishes: RecipeSummary[],
    filters: PreferenceFilters,
  ) {
    const preferences = parsePlanPreferences(plan.preferenceFilters);
    const conditions = preferences?.conditions ?? [];
    return {
      dishes,
      dailyCalories: plan.targetDailyCalories,
      targets,
      goals: conditionGoals(sideFoods.goals ?? undefined, conditions),
      upperLimits: withPotassiumLimit(sideFoods.upperLimits, preferences?.potassiumLimitMg, dishes),
      foods: this.sideFoodsFor(filters, conditions),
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
        const sides = stored.map((food) => ({ food: sideFoodByKey(food.key), portions: food.portions }));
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

  /** PLAN_MICRONUTRIENT_CANDIDATES: extra micronutrient-rich candidates per slot (ch.110). */

  /**
   * ch.112: side foods allowed by the filters, from the whole table (95 foods
   * since ch.113) or, with PLAN_SIDE_FOOD_TABLE=ch112 / ch111, from the 54 foods
   * of ch.112 / the 47 foods of ch.111.
   */
  private sideFoodsFor(
    filters: { dietary?: readonly string[] | null; excludedIngredients?: readonly string[] | null },
    conditions: readonly HealthCondition[],
  ) {
    const table = sideFoodTableFor(conditions, sideFoodTable(this.config.get<string>('PLAN_SIDE_FOOD_TABLE')));
    const foods = allowedSideFoods(filters, table);
    return sideFoodsForConditions(foods, conditions);
  }

  /** ch.112: alternatives may raise the other side food's portions; PLAN_SIDE_ALT_ADJUST=0 = ch.111. */
  private sideAlternativesAdjust(): boolean {
    return this.config.get<string>('PLAN_SIDE_ALT_ADJUST', '1') !== '0';
  }
  private micronutrientRichCandidates(): number {
    const value = Number(this.config.get<string>('PLAN_MICRONUTRIENT_CANDIDATES', String(MICRONUTRIENT_RICH_CANDIDATES)));
    return Number.isInteger(value) && value >= 0 && value <= 200 ? value : MICRONUTRIENT_RICH_CANDIDATES;
  }

  private async findById(planId: string): Promise<PlanWithItems> {
    const plan = await withDatabase(() =>
      this.prisma.mealPlan.findUnique({ where: { id: planId }, include: { items: true } }),
    );
    if (!plan) {
      throw new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
    }
    return plan;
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

  /** Ch.131: saved plans keep a recipe an administrator hid; the item says so. */
  private async toDto(plan: PlanWithItems): Promise<MealPlanDto> {
    const hidden = new Set(this.hiddenRecipes ? await this.hiddenRecipes.ids() : []);
    return this.planDto(plan, hidden);
  }

  private planDto(plan: PlanWithItems, hidden: ReadonlySet<number>): MealPlanDto {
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
            hiddenByAdmin: hidden.has(item.recipeId),
          }),
        ),
      });
    }
    return {
      id: plan.id,
      name: plan.name ?? null,
      note: plan.note ?? null,
      startDate: toDateString(plan.startDate),
      days: plan.days,
      mealsPerDay: plan.mealsPerDay,
      targetDailyCalories: plan.targetDailyCalories,
      goal: plan.goal,
      strategy: plan.strategy,
      nutritionTargets: targets,
      swapAvailable: preferences !== null,
      healthConditions: preferences?.conditions ?? [],
      potassiumLimitMg: preferences?.potassiumLimitMg ?? null,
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
