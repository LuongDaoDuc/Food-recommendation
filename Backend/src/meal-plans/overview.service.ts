import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MealPlan, MealPlanItem } from '@prisma/client';
import { withDatabase } from '../common/prisma-errors';
import { MlClientService } from '../ml/ml-client.service';
import { ESTIMATED_MICRONUTRIENTS, EstimatedMicronutrient, RecipeSummary } from '../ml/ml.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProfilesService } from '../profiles/profiles.service';
import { OverviewDto, OverviewNutrientsDto } from './dto/overview.dto';
import { scaleRecipe } from './meal-planner';
import { DEFAULT_TIME_ZONE, MealPlansService, todayInTimeZone } from './meal-plans.service';
import { daySideFoods, parseSideFoods, storedSideRecipe } from './side-foods';
import { PREMIUM_MAX_PLAN_DAYS } from '../subscriptions/subscriptions';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest plan (Premium, ch.145): a plan that started this many days ago may still cover today. */
const MAX_PLAN_DAYS = PREMIUM_MAX_PLAN_DAYS;
/** Plans looked at for "often below the daily need". */
export const NUTRIENT_PLANS = 3;

type PlanWithItems = MealPlan & { items: MealPlanItem[] };

export interface NutrientDays { shortDays: number; days: number }

/**
 * Ch.126 (U6): in how many planned days a vitamin or mineral is below the need
 * the plan was made for. A day counts for a nutrient only when every dish has a
 * trusted estimate with that nutrient: a missing number is not a shortage. This
 * is about the planned food, never about the person's body.
 */
export function nutrientDays(
  plans: readonly PlanWithItems[], recipes: readonly RecipeSummary[],
): { days: number; tally: Map<EstimatedMicronutrient, NutrientDays> } {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const tally = new Map<EstimatedMicronutrient, NutrientDays>();
  let days = 0;
  for (const plan of plans) {
    const stored = parseSideFoods(plan.sideFoods);
    const goals = stored?.goals;
    if (!goals) continue;
    for (let dayIndex = 0; dayIndex < plan.days; dayIndex += 1) {
      const items = plan.items.filter((item) => item.dayIndex === dayIndex);
      const eaten = items.flatMap((item) => {
        const recipe = byId.get(item.recipeId);
        return recipe?.estimatedMicronutrients ? [scaleRecipe(recipe, item.servings)] : [];
      });
      if (items.length === 0 || eaten.length < items.length) continue;
      days += 1;
      const foods = [...eaten, ...daySideFoods(stored, dayIndex).map(storedSideRecipe)];
      for (const nutrient of ESTIMATED_MICRONUTRIENTS) {
        const need = goals[nutrient];
        const amounts = foods.map((food) => food.estimatedMicronutrients?.perServing[nutrient]);
        if (!need || amounts.some((amount) => typeof amount !== 'number')) continue;
        const row = tally.get(nutrient) ?? { shortDays: 0, days: 0 };
        row.days += 1;
        if ((amounts as number[]).reduce((sum, amount) => sum + amount, 0) < need) row.shortDays += 1;
        tally.set(nutrient, row);
      }
    }
  }
  return { days, tally };
}

/** The nutrients with at least one day below the need, most often first. */
export function nutrientShortDays(
  plans: readonly PlanWithItems[], recipes: readonly RecipeSummary[],
): OverviewNutrientsDto {
  const { days, tally } = nutrientDays(plans, recipes);
  return {
    plans: plans.length,
    days,
    nutrients: [...tally].filter(([, row]) => row.shortDays > 0)
      .map(([nutrient, row]) => ({ nutrient, ...row }))
      .sort((a, b) => b.shortDays / b.days - a.shortDays / a.days || b.shortDays - a.shortDays),
  };
}

@Injectable()
export class OverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mlClient: MlClientService,
    private readonly profiles: ProfilesService,
    private readonly mealPlans: MealPlansService,
    private readonly config: ConfigService,
  ) {}

  /** The home page of an account; only the database, so it also works while the ML service is down. */
  async overview(userId: string, timeZone?: string): Promise<OverviewDto> {
    const today = todayInTimeZone(timeZone ?? this.config.get<string>('APP_TIME_ZONE', DEFAULT_TIME_ZONE));
    const date = new Date(`${today}T00:00:00.000Z`);
    const [health, profile, near, latest, ratings, saved] = await Promise.all([
      this.profiles.findHealthProfile(userId),
      this.profiles.getProfile(userId),
      withDatabase(() => this.prisma.mealPlan.findMany({
        where: { userId, startDate: { gte: new Date(date.getTime() - (MAX_PLAN_DAYS - 1) * DAY_MS), lte: date } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, startDate: true, days: true },
      })),
      withDatabase(() => this.prisma.mealPlan.findFirst({
        where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, name: true, startDate: true, days: true },
      })),
      withDatabase(() => this.prisma.recipeRating.count({ where: { userId } })),
      withDatabase(() => this.prisma.userRecipeMark.count({ where: { userId, kind: 'favourite' } })),
    ]);
    const dayOf = (plan: { startDate: Date }) => Math.round((date.getTime() - plan.startDate.getTime()) / DAY_MS);
    // Two plans may cover today: the one made last is the one followed.
    const current = near.find((plan) => dayOf(plan) < plan.days);
    const plan = current ? await this.mealPlans.get({ kind: 'user', userId, role: 'user' }, current.id) : null;
    return {
      date: today,
      today: plan && current
        ? {
            planId: plan.id, planName: plan.name, days: plan.days, day: plan.dayPlans[dayOf(current)],
            nutritionTargets: plan.nutritionTargets,
          }
        : null,
      latestPlan: latest
        ? { id: latest.id, name: latest.name ?? null, startDate: latest.startDate.toISOString().slice(0, 10), days: latest.days }
        : null,
      checklist: {
        healthProfile: health !== null,
        preferences: profile.maxCookMinutes !== null || profile.bloodType !== null || [
          profile.dietaryFlags, profile.cuisines, profile.favoriteIngredients, profile.excludedIngredients,
        ].some((list) => list.length > 0),
        mealPlan: latest !== null,
        taste: ratings + saved > 0,
      },
    };
  }

  /** Needs the ML service (estimates are in the catalogue), so it is asked for separately. */
  async nutrients(userId: string): Promise<OverviewNutrientsDto> {
    const plans = await withDatabase(() => this.prisma.mealPlan.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: NUTRIENT_PLANS,
      include: { items: true },
    }));
    const ids = [...new Set(plans.flatMap((plan) => plan.items.map((item) => item.recipeId)))];
    return nutrientShortDays(plans, await this.mlClient.recipesByIds(ids, { includeMicronutrients: true }));
  }
}
