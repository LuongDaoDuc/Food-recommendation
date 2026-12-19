import { Injectable, NotFoundException } from '@nestjs/common';
import { HealthProfile, UserProfile } from '@prisma/client';
import { withDatabase } from '../common/prisma-errors';
import { BloodType, isBloodType } from '../meal-plans/blood-type-foods';
import { PreferenceFilters } from '../ml/ml.types';
import { HealthCondition, healthConditions, withConditionExclusions } from '../nutrition/health-conditions';
import { HealthInputDto } from '../nutrition/dto/health-input.dto';
import { healthMetricsOrHttpError, toHealthMetricsDto } from '../nutrition/health-metrics.http';
import {
  ActivityLevel,
  Gender,
  Goal,
  HealthMetrics,
} from '../nutrition/nutrition.calculator';
import { PrismaService } from '../prisma/prisma.service';
import { HealthProfileDto } from './dto/health-profile.dto';
import { UpdateUserProfileDto, UserProfileDto } from './dto/user-profile.dto';
import { toPreferenceFilters } from './preference-filters';

@Injectable()
export class ProfilesService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string): Promise<UserProfileDto> {
    const profile = await withDatabase(() =>
      this.prisma.userProfile.findUnique({ where: { userId } }),
    );
    return this.toProfileDto(profile);
  }

  async updateProfile(
    userId: string,
    input: UpdateUserProfileDto,
  ): Promise<UserProfileDto> {
    const data = {
      displayName: input.displayName,
      dietaryFlags: input.dietaryFlags,
      cuisines: input.cuisines,
      favoriteIngredients: input.favoriteIngredients,
      excludedIngredients: input.excludedIngredients,
      maxCookMinutes: input.maxCookMinutes,
      bloodType: input.bloodType,
    };
    const profile = await withDatabase(() =>
      this.prisma.userProfile.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      }),
    );
    return this.toProfileDto(profile);
  }

  async getHealthProfile(userId: string): Promise<HealthProfileDto> {
    const health = await this.findHealthProfile(userId);
    if (!health) {
      throw new NotFoundException({ code: 'health_profile_not_found', message: 'Health profile not found.' });
    }
    return this.toHealthDto(health);
  }

  findHealthProfile(userId: string): Promise<HealthProfile | null> {
    return withDatabase(() =>
      this.prisma.healthProfile.findUnique({ where: { userId } }),
    );
  }

  async upsertHealthProfile(
    userId: string,
    input: HealthInputDto,
  ): Promise<HealthProfileDto> {
    const metrics = healthMetricsOrHttpError(input);
    const data = {
      gender: input.gender,
      age: input.age,
      heightCm: input.heightCm,
      weightKg: input.weightKg,
      activityLevel: input.activityLevel,
      goal: input.goal,
      // Left out = keep the stored list: a condition is never dropped by accident (ch.122).
      conditions: input.conditions,
      // Ch.129: the same; null clears it, and so does a list without the doctor's advice it belongs to.
      potassiumLimitMg: input.conditions && !input.conditions.includes('ckd_limit_potassium') ? null : input.potassiumLimitMg,
      bmi: metrics.bmi,
      bmiCategory: metrics.bmiCategory,
      bodyFatPercentage: metrics.bodyFatPercentage,
      bodyFatCategory: metrics.bodyFatCategory,
      bmrKcal: metrics.bmrKcal,
      tdeeKcal: metrics.tdeeKcal,
      targetDailyCalories: metrics.targetDailyCalories,
    };
    const health = await withDatabase(() =>
      this.prisma.healthProfile.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      }),
    );
    return this.toHealthDto(health);
  }

  /** Preference filters for ML ranking requests, with ML tag conventions. */
  async preferenceFilters(userId: string): Promise<PreferenceFilters> {
    return (await this.planPreferences(userId)).filters;
  }

  /**
   * The same filters and the blood type list the person chose (ch.122; not an
   * ML filter). The filters include what a health condition leaves out (dairy
   * with lactose intolerance), so every list of dishes follows it.
   */
  async planPreferences(userId: string): Promise<{
    filters: PreferenceFilters; bloodType: BloodType | null; conditions: HealthCondition[];
  }> {
    const [profile, health] = await Promise.all([
      withDatabase(() => this.prisma.userProfile.findUnique({ where: { userId } })),
      this.findHealthProfile(userId),
    ]);
    const conditions = healthConditions(health?.conditions);
    return {
      filters: withConditionExclusions(toPreferenceFilters({ ...profile, bloodType: undefined }), conditions),
      conditions,
      bloodType: isBloodType(profile?.bloodType) ? profile.bloodType : null,
    };
  }

  private toProfileDto(profile: UserProfile | null): UserProfileDto {
    return {
      displayName: profile?.displayName ?? null,
      dietaryFlags: profile?.dietaryFlags ?? [],
      cuisines: profile?.cuisines ?? [],
      favoriteIngredients: profile?.favoriteIngredients ?? [],
      excludedIngredients: profile?.excludedIngredients ?? [],
      maxCookMinutes: profile?.maxCookMinutes ?? null,
      bloodType: profile?.bloodType ?? null,
      updatedAt: profile?.updatedAt.toISOString() ?? null,
    };
  }

  /**
   * Recomputed metrics (incl. macro ranges) for a stored health profile.
   * `checked`: also apply the rules of new input, before planning with it (ch.84).
   */
  healthMetrics(health: HealthProfile, { checked = false } = {}): HealthMetrics {
    return healthMetricsOrHttpError({
      gender: health.gender as Gender,
      age: health.age,
      heightCm: health.heightCm,
      weightKg: health.weightKg,
      activityLevel: health.activityLevel as ActivityLevel,
      goal: health.goal as Goal,
      conditions: healthConditions(health.conditions),
      potassiumLimitMg: health.potassiumLimitMg,
    }, { stored: !checked });
  }

  private toHealthDto(health: HealthProfile): HealthProfileDto {
    const metrics = toHealthMetricsDto(this.healthMetrics(health));
    return {
      gender: health.gender,
      age: health.age,
      heightCm: health.heightCm,
      weightKg: health.weightKg,
      activityLevel: health.activityLevel,
      goal: health.goal,
      // Chapter 86: the recomputed target, as for new meal plans; the stored
      // column keeps the value of the last save (activity multipliers changed).
      ...metrics,
      updatedAt: health.updatedAt.toISOString(),
    };
  }
}

export { toPreferenceFilters };
