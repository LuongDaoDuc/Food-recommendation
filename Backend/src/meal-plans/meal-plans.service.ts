import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Principal } from '../auth/access';
import { GuestSessionService } from '../auth/guest-session.service';
import { healthMetricsOrHttpError } from '../nutrition/health-metrics.http';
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
import { MacroShares, PreferenceFilters, RecipeSummary } from '../ml/ml.types';
import { ProfilesService } from '../profiles/profiles.service';
import { RatingsService } from '../recipes/ratings.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateMealPlanDto,
  CuisineMatchesDto,
  ListMealPlansQueryDto,
  MealPlanDayDto,
  MealPlanDto,
  MealPlanItemDto,
  MealPlanListDto,
  MealPlanPhotosDto,
  SetServingsDto,
} from './dto/meal-plan.dto';
import {
  buildMealPlan,
  chooseReplacement,
  chooseWithinCuisines,
  DAILY_TOLERANCE,
  DayNutrition,
  InsufficientCandidatesError,
  isServingOption,
  matchedCuisines,
  scaleRecipe,
  SERVING_OPTIONS,
  targetMacroShares,
  nutrientsFromPdv,
  NutritionTargets,
  pdvForStorage,
  PlannedDay,
  RELAXED_CATEGORIES,
  SLOT_CATEGORIES,
  SlotSpec,
  slotLayout,
  slotTargetCalories,
  summarizeNutrients,
  targetPenalty,
} from './meal-planner';

const DAY_MS = 24 * 60 * 60 * 1000;
const PREFERRED_SIMILAR_LIMIT = 50;
const MACRO_CANDIDATES_PER_SLOT = 200;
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

/** %DV columns of a stored item; exact equivalents of published grams when available. */
function itemPdv(recipe: RecipeSummary) {
  const pdv = pdvForStorage(recipe);
  return {
    proteinPdv: pdv.protein_pdv ?? null,
    fatPdv: pdv.total_fat_pdv ?? null,
    carbohydratesPdv: pdv.carbohydrates_pdv ?? null,
    saturatedFatPdv: pdv.saturated_fat_pdv ?? null,
    sodiumPdv: pdv.sodium_pdv ?? null,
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

/** Day nutrition from stored plan items as eaten (same rules as the planner). */
function nutritionFromItems(
  items: MealPlanItem[],
  targets: NutritionTargets | null,
): DayNutrition | null {
  const total = { proteinG: 0, fatG: 0, carbohydrateG: 0, saturatedFatG: 0, sodiumMg: 0 };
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
  }
  return summarizeNutrients(total, targets);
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
      return `${other.id}:${other.recipeId}:${counted ? other.servings : ''}`;
    })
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
      const [health, filters, history] = await Promise.all([
        this.profilesService.findHealthProfile(principal.userId),
        this.profilesService.preferenceFilters(principal.userId),
        this.ratingsService.history(principal.userId),
      ]);
      if (!health) throw this.healthRequired('Create a health profile first.');
      return {
        filters,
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
      filters: toPreferenceFilters(input.preferences ?? {}),
      history: { liked: [], disliked: [], rated: [] } as RatingHistory,
      metrics,
      goal: input.health.goal as string,
    };
  }

  private healthRequired(message: string) {
    return new UnprocessableEntityException({ code: 'calorie_target_required', message });
  }

  async create(principal: Principal, input: CreateMealPlanDto): Promise<MealPlanDto> {
    const days = input.days ?? 7;
    const mealsPerDay = input.mealsPerDay ?? 3;
    const { filters, history, metrics, goal } = await this.planContext(principal, input);
    const { targetDailyCalories, macroTargets: macros } = metrics;
    const nutritionTargets: NutritionTargets = {
      proteinG: macros.proteinG,
      proteinUpperLimitG: macros.proteinUpperLimitG,
      fatG: macros.fatG,
      carbohydrateG: macros.carbohydrateG,
      saturatedFatMaxG: macros.saturatedFatMaxG,
      sodiumMaxMg: macros.sodiumMaxMg,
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
    const fetchSlot = (spec: SlotSpec, relaxed: boolean) =>
      this.fetchCandidates(spec, targetDailyCalories, filters, {
        limit: perSlotLimit,
        exclude: history.disliked,
        relaxed,
        macroShares: MACRO_AWARE_RETRIEVAL
          ? targetMacroShares(nutritionTargets, targetDailyCalories)
          : undefined,
      });

    const candidates = await Promise.all(layout.map((spec) => fetchSlot(spec, false)));
    let plannedDays: PlannedDay[] | null = null;
    const relaxedPositions = new Set<number>();
    while (plannedDays === null) {
      try {
        plannedDays = buildMealPlan({
          targetDailyCalories,
          days,
          mealsPerDay,
          candidates,
          preferredRecipeIds: preferred,
          excludedRecipeIds: new Set(history.disliked),
          nutritionTargets,
          servingOptions: SERVING_OPTIONS,
          cuisines: filters.cuisines,
        });
      } catch (error) {
        if (
          !(error instanceof InsufficientCandidatesError) ||
          relaxedPositions.has(error.position)
        ) {
          if (error instanceof InsufficientCandidatesError) {
            throw new UnprocessableEntityException({
              code: 'not_enough_recipes',
              message: `Not enough recipes match your preferences for ${error.slot}; relax dietary filters, excluded ingredients or cooking time.`,
              details: { slot: error.slot },
            });
          }
          throw error;
        }
        // Retry once for this slot without meal-category restrictions.
        relaxedPositions.add(error.position);
        candidates[error.position] = await fetchSlot(layout[error.position], true);
      }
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
          preferenceFilters: planPreferenceSnapshot(filters) as unknown as Prisma.InputJsonObject,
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
    const recipes = await this.mlClient.recipesByIds([...new Set(plan.items.map((item) => item.recipeId))]);
    const cuisines = parsePlanPreferences(plan.preferenceFilters)?.cuisines ?? [];
    return {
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
  ): Promise<MealPlanDto> {
    // Read before waiting: a swap that is done meanwhile must not change which dish is meant.
    const requestedRecipeId =
      recipeId ?? findItem(await this.findOwned(principal, planId), itemId).recipeId;
    return this.swaps.run(planId, () => this.swapDish(principal, planId, itemId, requestedRecipeId));
  }

  private async swapDish(
    principal: Principal,
    planId: string,
    itemId: string,
    requestedRecipeId: number,
  ): Promise<MealPlanDto> {
    for (let attempt = 1; attempt <= SWAP_ATTEMPTS; attempt += 1) {
      const plan = await this.findOwned(principal, planId);
      const item = findItem(plan, itemId);
      if (item.recipeId !== requestedRecipeId) throw planChanged();

      const { recipe, score, servings } = await this.findReplacement(principal, plan, item);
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
            ...itemPdv(recipe),
            score,
          },
        });
        return true;
      });
      if (updated) return this.get(principal, planId);
    }
    throw planChanged();
  }

  private async findReplacement(
    principal: Principal,
    plan: PlanWithItems,
    item: MealPlanItem,
  ): Promise<Replacement> {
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
    const excluded = new Set<number>([
      ...plan.items.map((planItem) => planItem.recipeId),
      ...history.disliked,
    ]);
    const sameDayOthers = plan.items.filter(
      (other) => other.dayIndex === item.dayIndex && other.id !== item.id,
    );
    const otherCalories = sameDayOthers.reduce(
      (sum, other) => sum + (other.calories ?? 0) * other.servings,
      0,
    );
    // Plans that follow body metrics keep their macro targets when a meal is swapped.
    const targets = (plan.nutritionTargets as unknown as NutritionTargets | null) ?? null;

    // The dish's own cuisines first, so a swap keeps the balance between them (ch.83).
    const cuisines = stored.cuisines;
    const groups: string[][] = [];
    if (cuisines.length > 1) {
      const [current] = await this.mlClient.recipesByIds([item.recipeId]);
      if (current) groups.push(matchedCuisines(current, cuisines));
    }
    if (cuisines.length > 0) groups.push(cuisines);

    let replacement: Replacement | null = null;
    for (const relaxed of [false, true]) {
      const candidates = await this.fetchCandidates(
        spec,
        plan.targetDailyCalories,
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
        },
      );
      const choose = (pool: RecipeSummary[]) => chooseReplacement(
        pool,
        item.targetCalories,
        otherCalories,
        plan.targetDailyCalories,
        excluded,
        targets
          ? {
              otherRecipes: sameDayOthers.map((other) => scaleRecipe(itemAsRecipe(other), other.servings)),
              targets,
            }
          : undefined,
        plan.items.map((planItem) => planItem.recipeName),
        { options: SERVING_OPTIONS, otherServings: sameDayOthers.map((other) => other.servings) },
      );
      const others = sameDayOthers.map((other) => scaleRecipe(itemAsRecipe(other), other.servings));
      replacement = chooseWithinCuisines(candidates, groups, choose, (choice) => targetPenalty(
        [...others, scaleRecipe(choice.recipe, choice.servings)],
        plan.targetDailyCalories,
        targets ?? undefined,
      ));
      if (replacement) break;
    }
    if (!replacement) {
      throw new UnprocessableEntityException({ code: 'no_alternative_recipe', message: 'No alternative recipe matches your preferences.' });
    }

    return replacement;
  }

  /**
   * The user sets the portions of one item (0.5, 1, 1.5 or 2); nothing else
   * changes. `recipeId` is the dish the user chose them for: if the item has
   * another dish by now, the portions are not applied to it (409).
   */
  async setServings(
    principal: Principal,
    planId: string,
    itemId: string,
    { servings, recipeId }: SetServingsDto,
  ): Promise<MealPlanDto> {
    if (!isServingOption(servings)) {
      throw new BadRequestException({
        code: 'invalid_servings',
        message: 'servings must be one of 0.5, 1, 1.5, 2.',
        details: { allowed: SERVING_OPTIONS },
      });
    }
    await this.withLockedPlan(principal, planId, async (tx, plan) => {
      const item = findItem(plan, itemId);
      if (recipeId !== undefined && item.recipeId !== recipeId) throw planChanged();
      await tx.mealPlanItem.update({ where: { id: item.id }, data: { servings } });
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
    options: { limit: number; exclude: number[]; relaxed: boolean; macroShares?: MacroShares },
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
    });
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
    const dayPlans: MealPlanDayDto[] = [];
    for (let dayIndex = 0; dayIndex < plan.days; dayIndex += 1) {
      const items = plan.items
        .filter((item) => item.dayIndex === dayIndex)
        .sort((a, b) => a.position - b.position);
      const total = Math.round(items.reduce((sum, i) => sum + (i.calories ?? 0) * i.servings, 0));
      const deviation = (total - plan.targetDailyCalories) / plan.targetDailyCalories;
      const nutrition = nutritionFromItems(
        items,
        (plan.nutritionTargets as unknown as NutritionTargets | null) ?? null,
      );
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
      nutritionTargets: (plan.nutritionTargets as unknown as NutritionTargets | null) ?? null,
      swapAvailable: parsePlanPreferences(plan.preferenceFilters) !== null,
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
