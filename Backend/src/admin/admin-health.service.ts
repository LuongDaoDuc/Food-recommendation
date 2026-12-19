import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { withDatabase } from '../common/prisma-errors';
import { MealPlansService } from '../meal-plans/meal-plans.service';
import { NUTRIENT_PLANS, nutrientDays, OverviewService } from '../meal-plans/overview.service';
import { MlClientService } from '../ml/ml-client.service';
import { RecipeSummary } from '../ml/ml.types';
import { HEALTH_CONDITIONS, HealthCondition } from '../nutrition/health-conditions';
import { PrismaService } from '../prisma/prisma.service';
import { ACTIVE_HEALTH_SHARING, HEALTH_VIEWED_EVENT } from '../privacy/health-sharing';
import { ProfilesService } from '../profiles/profiles.service';
import {
  AdminHealthViewDto, GroupCountDto, HealthOverviewDto, PlanNutrientDto, PlanNutrientsOverviewDto, ViewedHealthDto,
} from './dto/admin-health.dto';
import { hideSmallGroups, MIN_GROUP, shownCount } from './small-groups';

const BMI_GROUPS = ['Underweight', 'Normal', 'Overweight', 'Obese'] as const;
/** Sent together with another condition (type of stone, stage of kidney disease, a doctor's advice): not counted on their own. */
const DETAILS: readonly HealthCondition[] = [
  'calcium_oxalate_stones', 'uric_acid_stones', 'ckd_stage_1_2', 'ckd_stage_3_5', 'ckd_dialysis',
  'ckd_limit_potassium', 'ckd_limit_phosphorus',
];
export const COUNTED_CONDITIONS = HEALTH_CONDITIONS.filter((condition) => !DETAILS.includes(condition));
/** Newest plans looked at for the nutrients of all accounts, one per account. */
const MAX_ACCOUNTS = 300;
/** recipesByIds answers at most 200 recipes per call. */
const RECIPES_PER_CALL = 200;

/**
 * Chapter 130 (user decision 2026-12-19, replaces "administrators never see
 * health data" of chapter 77): counts about all accounts without small groups
 * (A1), and the data of one person only with that person's consent (A2).
 */
@Injectable()
export class AdminHealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mlClient: MlClientService,
    private readonly profiles: ProfilesService,
    private readonly overviews: OverviewService,
    private readonly mealPlans: MealPlansService,
  ) {}

  async overview(): Promise<HealthOverviewDto> {
    const rows = await withDatabase(() =>
      this.prisma.healthProfile.findMany({ select: { bmiCategory: true, conditions: true } }),
    );
    const count = (test: (row: (typeof rows)[number]) => boolean) => rows.filter(test).length;
    const bmi = hideSmallGroups(Object.fromEntries(
      BMI_GROUPS.map((group) => [group, count((row) => row.bmiCategory === group)]),
    ));
    const some = count((row) => row.conditions.length > 0);
    const any = hideSmallGroups({ with: some, without: rows.length - some });
    return {
      minGroup: MIN_GROUP,
      profiles: shownCount(rows.length),
      bmi: list(bmi),
      withCondition: any.with,
      withoutCondition: any.without,
      conditions: COUNTED_CONDITIONS.map((key) => ({ key, count: shownCount(count((row) => row.conditions.includes(key))) })),
    };
  }

  /** About the planned food of each account's latest plan, never about a person's body. */
  async planNutrients(): Promise<PlanNutrientsOverviewDto> {
    const plans = await withDatabase(() =>
      this.prisma.mealPlan.findMany({
        where: { userId: { not: null } },
        distinct: ['userId'],
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: MAX_ACCOUNTS,
        include: { items: true },
      }),
    );
    if (plans.length < MIN_GROUP) return { minGroup: MIN_GROUP, accounts: null, nutrients: [] };
    const ids = [...new Set(plans.flatMap((plan) => plan.items.map((item) => item.recipeId)))];
    const recipes: RecipeSummary[] = [];
    for (let from = 0; from < ids.length; from += RECIPES_PER_CALL) {
      recipes.push(...await this.mlClient.recipesByIds(ids.slice(from, from + RECIPES_PER_CALL), { includeMicronutrients: true }));
    }
    const totals = new Map<string, PlanNutrientDto>();
    for (const plan of plans) {
      for (const [nutrient, row] of nutrientDays([plan], recipes).tally) {
        const total = totals.get(nutrient) ?? { nutrient, accounts: 0, oftenShort: 0 };
        total.accounts += 1;
        if (row.shortDays * 2 >= row.days) total.oftenShort += 1;
        totals.set(nutrient, total);
      }
    }
    return {
      minGroup: MIN_GROUP,
      accounts: plans.length,
      nutrients: [...totals.values()].filter((row) => row.accounts >= MIN_GROUP)
        .sort((a, b) => b.oftenShort / b.accounts - a.oftenShort / a.accounts || b.accounts - a.accounts),
    };
  }

  /**
   * The consent is checked and the view written to the audit log in one
   * transaction, before any health data is read: there is no view without a
   * record, and none after a withdrawal.
   */
  async view(actorId: string, userId: string, reason: string, now = new Date()): Promise<AdminHealthViewDto> {
    await withDatabase(() => this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, healthSharing: { where: ACTIVE_HEALTH_SHARING, select: { id: true }, take: 1 } },
      });
      if (!user) throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
      if (user.healthSharing.length === 0) {
        throw new ForbiddenException({
          code: 'health_not_shared', message: 'This person does not let administrators view their health data.',
        });
      }
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, targetUserId: userId, occurredAt: now,
          eventType: HEALTH_VIEWED_EVENT, outcome: 'success', metadata: { reason } satisfies Prisma.InputJsonObject,
        },
      });
    }));
    const [stored, profile, latest] = await Promise.all([
      this.profiles.findHealthProfile(userId),
      this.profiles.getProfile(userId),
      withDatabase(() => this.prisma.mealPlan.findMany({
        where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: NUTRIENT_PLANS, select: { id: true },
      })),
    ]);
    const owner = { kind: 'user', userId, role: 'user' } as const;
    const plans = await Promise.all(latest.map((plan) => this.mealPlans.get(owner, plan.id)));
    // Without the ML service the rest of the view still works.
    const nutrients = await this.overviews.nutrients(userId).catch(() => null);
    return {
      viewedAt: now.toISOString(),
      health: stored ? this.viewedHealth(await this.profiles.getHealthProfile(userId)) : null,
      excludedIngredients: profile.excludedIngredients,
      plans: plans.map((plan) => ({
        startDate: plan.startDate,
        days: plan.days,
        targetDailyCalories: plan.targetDailyCalories,
        daysOnTarget: plan.dayPlans.filter((day) => day.withinTolerance && day.nutrition?.withinTargets !== false).length,
      })),
      shortNutrients: nutrients?.nutrients ?? null,
    };
  }

  /** Only what the consent text names. */
  private viewedHealth(health: ViewedHealthDto): ViewedHealthDto {
    const { gender, age, heightCm, weightKg, bmi, bmiCategory, activityLevel, goal, targetDailyCalories, conditions,
      potassiumLimitMg, updatedAt } = health;
    return { gender, age, heightCm, weightKg, bmi, bmiCategory, activityLevel, goal, targetDailyCalories, conditions, potassiumLimitMg, updatedAt };
  }
}

const list = (counts: Record<string, number | null>): GroupCountDto[] =>
  Object.entries(counts).map(([key, count]) => ({ key, count }));
