import { MAX_SEEDS, RecommendationsService } from './recommendations.service';

describe('RecommendationsService seeds (ch.57)', () => {
  it('sends the 20 best-rated liked recipes as seeds and every rated id as excluded', async () => {
    const liked = Array.from({ length: 25 }, (_, i) => 1000 + i);
    const rated = [...liked, 2000, 2001];
    const ml = {
      hybridRecommendations: jest.fn(async () => []),
      profileRecommendations: jest.fn(async () => []),
    };
    const profiles = { preferenceFilters: jest.fn(async () => ({})) };
    const ratings = { history: jest.fn(async () => ({ liked, disliked: [2001], blockedNames: new Set(), rated })) };
    const service = new RecommendationsService(ml as any, profiles as any, ratings as any);

    const result = await service.forUser('user-1', {} as any);

    expect(MAX_SEEDS).toBe(20);
    expect(result.strategy).toBe('hybrid');
    expect(ml.hybridRecommendations).toHaveBeenCalledWith(
      expect.objectContaining({ seedRecipeIds: liked.slice(0, 20), ratedRecipeIds: rated }),
    );
    expect(ml.profileRecommendations).not.toHaveBeenCalled();
  });
});

describe('RecommendationsService calorie target (ch.58 #2)', () => {
  // `targetDailyCalories` is the recomputed target (ch.86); the stored column is
  // given a different, stale value to show that it is not used.
  const setup = (liked: number[], health: { targetDailyCalories: number } | null) => {
    const ml = {
      hybridRecommendations: jest.fn(async () => []),
      profileRecommendations: jest.fn(async () => []),
    };
    const stored = health ? { targetDailyCalories: health.targetDailyCalories - 300 } : null;
    const profiles = {
      preferenceFilters: jest.fn(async () => ({})),
      findHealthProfile: jest.fn(async () => stored),
      healthMetrics: jest.fn((h: unknown) => {
        expect(h).toBe(stored);
        return { targetDailyCalories: health!.targetDailyCalories };
      }),
    };
    const ratings = { history: jest.fn(async () => ({ liked, disliked: [], blockedNames: new Set(), rated: liked })) };
    return { ml, profiles, service: new RecommendationsService(ml as any, profiles as any, ratings as any) };
  };

  it('sends daily target / 3 to the hybrid strategy (before ch.58 it was dropped)', async () => {
    const { ml, service } = setup([1000], { targetDailyCalories: 1900 });
    const result = await service.forUser('u', { calorieAware: true } as any);
    expect(result).toMatchObject({ strategy: 'hybrid', targetCaloriesPerMeal: 633 });
    expect(ml.hybridRecommendations).toHaveBeenCalledWith(expect.objectContaining({ targetCaloriesPerMeal: 633 }));
  });

  it('sends it to the profile strategy as well', async () => {
    const { ml, service } = setup([], { targetDailyCalories: 2400 });
    const result = await service.forUser('u', { calorieAware: true } as any);
    expect(result).toMatchObject({ strategy: 'profile', targetCaloriesPerMeal: 800 });
    expect(ml.profileRecommendations).toHaveBeenCalledWith(expect.objectContaining({ targetCaloriesPerMeal: 800 }));
  });

  it('reports null when no target applies: not requested, or no health profile', async () => {
    const off = setup([1000], { targetDailyCalories: 2000 });
    expect((await off.service.forUser('u', {} as any)).targetCaloriesPerMeal).toBeNull();
    expect(off.profiles.findHealthProfile).not.toHaveBeenCalled();
    expect(off.ml.hybridRecommendations).toHaveBeenCalledWith(
      expect.objectContaining({ targetCaloriesPerMeal: undefined }),
    );

    const missing = setup([1000], null);
    expect((await missing.service.forUser('u', { calorieAware: true } as any)).targetCaloriesPerMeal).toBeNull();
  });

  it('echoes the guest per-meal target', async () => {
    const { service } = setup([], null);
    expect((await service.forGuest({ targetCaloriesPerMeal: 550 } as any)).targetCaloriesPerMeal).toBe(550);
    expect((await service.forGuest({} as any)).targetCaloriesPerMeal).toBeNull();
  });
});
