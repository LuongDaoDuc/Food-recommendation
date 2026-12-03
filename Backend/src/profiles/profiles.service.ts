import { Injectable, NotFoundException } from '@nestjs/common';
import { HealthProfile, UserProfile } from '@prisma/client';
import { withDatabase } from '../common/prisma-errors';
import { PreferenceFilters } from '../ml/ml.types';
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
    const profile = await withDatabase(() =>
      this.prisma.userProfile.findUnique({ where: { userId } }),
    );
    return toPreferenceFilters(profile ?? {});
  }

  private toProfileDto(profile: UserProfile | null): UserProfileDto {
    return {
      displayName: profile?.displayName ?? null,
      dietaryFlags: profile?.dietaryFlags ?? [],
      cuisines: profile?.cuisines ?? [],
      favoriteIngredients: profile?.favoriteIngredients ?? [],
      excludedIngredients: profile?.excludedIngredients ?? [],
      maxCookMinutes: profile?.maxCookMinutes ?? null,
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
