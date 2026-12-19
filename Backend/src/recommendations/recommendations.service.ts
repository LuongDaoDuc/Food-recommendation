import { Injectable } from '@nestjs/common';
import { MlClientService } from '../ml/ml-client.service';
import { RecipeSummary } from '../ml/ml.types';
import { ProfilesService, toPreferenceFilters } from '../profiles/profiles.service';
import { RatingsService, withoutBlockedNames } from '../recipes/ratings.service';
import {
  GuestRecommendationDto,
  RecommendationListDto,
  RecommendationQueryDto,
} from './dto/recommendation.dto';

const DEFAULT_LIMIT = 10;
const MAX_ML_LIMIT = 200;
const EXTRA_FOR_BLOCKED_NAMES = 20;
/**
 * Liked recipes sent as seeds (ML API maximum 20). Ch.57 offline tuning
 * (ML/src/evaluation/retrieval_tuning.py): 20 seeds beat 3 on validation NDCG@10.
 */
export const MAX_SEEDS = 20;
const MEALS_PER_DAY_FOR_CALORIE_TARGET = 3;

@Injectable()
export class RecommendationsService {
  constructor(
    private readonly mlClient: MlClientService,
    private readonly profilesService: ProfilesService,
    private readonly ratingsService: RatingsService,
  ) {}

  /**
   * Personalized recommendations. Users with liked recipes (rating >= 4)
   * get the hybrid Item-CF + TF-IDF blend seeded by their best-rated recipes;
   * other users get the cold-start profile ranking. Rated recipes are never
   * returned again.
   */
  async forUser(
    userId: string,
    query: RecommendationQueryDto,
  ): Promise<RecommendationListDto> {
    const [filters, history] = await Promise.all([
      this.profilesService.preferenceFilters(userId),
      this.ratingsService.history(userId),
    ]);
    const limit = query.limit ?? DEFAULT_LIMIT;
    const categories = query.category ? [query.category] : undefined;

    // ch.58: the calorie target applies to both strategies (before, the
    // hybrid branch ignored it). Without a health profile it stays undefined
    // and the response says so with targetCaloriesPerMeal = null.
    let targetCaloriesPerMeal: number | undefined;
    if (query.calorieAware) {
      const health = await this.profilesService.findHealthProfile(userId);
      if (health) {
        // Chapter 86: recomputed like meal plans, not the stored column.
        targetCaloriesPerMeal = Math.round(
          this.profilesService.healthMetrics(health).targetDailyCalories /
            MEALS_PER_DAY_FOR_CALORIE_TARGET,
        );
      }
    }
    const applied = targetCaloriesPerMeal ?? null;
    // Ch.124: recipes with the name of a blocked one are left out of the answer, so ask for a few more.
    const { blockedNames } = history;
    const asked = Math.min(MAX_ML_LIMIT, limit + Math.min(blockedNames.size, EXTRA_FOR_BLOCKED_NAMES));
    const shown = (recipes: RecipeSummary[]) => withoutBlockedNames(recipes, blockedNames).slice(0, limit);

    if (history.liked.length > 0) {
      const items = await this.mlClient.hybridRecommendations({
        ...filters,
        categories,
        limit: asked,
        excludeRecipeIds: history.disliked.slice(0, 2000),
        userId,
        seedRecipeIds: history.liked.slice(0, MAX_SEEDS),
        ratedRecipeIds: history.rated,
        targetCaloriesPerMeal,
      });
      return { strategy: 'hybrid', items: shown(items), targetCaloriesPerMeal: applied };
    }

    const items = await this.mlClient.profileRecommendations({
      ...filters,
      categories,
      limit: asked,
      // Blocked and low-rated first: the ML service takes at most 2,000 ids.
      excludeRecipeIds: [...new Set([...history.disliked, ...history.rated])].slice(0, 2000),
      targetCaloriesPerMeal,
      balanceCuisines: true,
      strict: true,
    });
    return { strategy: 'profile', items: shown(items), targetCaloriesPerMeal: applied };
  }

  /** Stateless cold-start recommendations for visitors without an account. */
  async forGuest(input: GuestRecommendationDto): Promise<RecommendationListDto> {
    const items = await this.mlClient.profileRecommendations({
      ...toPreferenceFilters(input),
      categories: input.category ? [input.category] : undefined,
      limit: input.limit ?? DEFAULT_LIMIT,
      targetCaloriesPerMeal: input.targetCaloriesPerMeal,
      balanceCuisines: true,
      strict: true,
    });
    return { strategy: 'profile', items, targetCaloriesPerMeal: input.targetCaloriesPerMeal ?? null };
  }
}
