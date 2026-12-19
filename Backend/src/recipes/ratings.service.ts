import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { RecipeSummary } from '../ml/ml.types';
import { randomUUID } from 'node:crypto';
import { withDatabase } from '../common/prisma-errors';
import { MlClientService } from '../ml/ml-client.service';
import { recipeNameKey } from '../common/recipe-name';
import { PrismaService } from '../prisma/prisma.service';
import { ListRatingsQueryDto, MyRecipeRatingDto, RecipeRatingDto, RecipeRatingListDto } from './dto/recipe.dto';

export const LIKED_RATING = 4;
export const DISLIKED_RATING = 2;
const MAX_HISTORY = 2000;

/** Ch.124: without the recipes whose (normalised) name is blocked. */
export function withoutBlockedNames<T extends { name: string }>(recipes: T[], blockedNames: ReadonlySet<string>): T[] {
  return blockedNames.size === 0 ? recipes : recipes.filter((recipe) => !blockedNames.has(recipeNameKey(recipe.name)));
}

export const EMPTY_HISTORY: RatingHistory = { liked: [], disliked: [], blockedNames: new Set(), rated: [] };

export interface RatingHistory {
  /** Highest-rated recent recipes (rating >= 4), best first. */
  liked: number[];
  /** Recipes rated <= 2 or blocked (ch.124); never recommended again. */
  disliked: number[];
  /** Normalised names of the blocked recipes: copies of them under another id are left out too (ch.124). */
  blockedNames: ReadonlySet<string>;
  /** Every recipe the user has rated. */
  rated: number[];
}

@Injectable()
export class RatingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mlClient: MlClientService,
  ) {}

  async rate(
    userId: string,
    recipeId: number,
    rating: number,
  ): Promise<RecipeRatingDto> {
    // Validate the recipe exists in the catalogue before storing feedback.
    const recipe = await this.mlClient.getRecipe(recipeId);
    const stored = await withDatabase(() =>
      this.prisma.recipeRating.upsert({
        where: { userId_recipeId: { userId, recipeId } },
        create: { id: randomUUID(), userId, recipeId, rating },
        update: { rating },
      }),
    );
    // Ch.124: 1-2 stars means "not suggested", so the recipe cannot stay a saved one.
    if (rating <= DISLIKED_RATING) {
      await withDatabase(() =>
        this.prisma.userRecipeMark.deleteMany({ where: { userId, recipeId, kind: 'favourite' } }),
      );
    }
    return this.toDto(stored, recipe);
  }

  async remove(userId: string, recipeId: number): Promise<void> {
    const result = await withDatabase(() =>
      this.prisma.recipeRating.deleteMany({ where: { userId, recipeId } }),
    );
    if (result.count === 0) {
      throw new NotFoundException({ code: 'rating_not_found', message: 'Rating not found.' });
    }
  }

  /**
   * The user's rating of one recipe, looked up by key, so the recipe page
   * does not have to search the pages of `list`.
   */
  async forRecipe(userId: string, recipeId: number): Promise<MyRecipeRatingDto> {
    const row = await withDatabase(() =>
      this.prisma.recipeRating.findUnique({
        where: { userId_recipeId: { userId, recipeId } },
        select: { rating: true, updatedAt: true },
      }),
    );
    return {
      recipeId,
      rating: row?.rating ?? null,
      updatedAt: row ? row.updatedAt.toISOString() : null,
    };
  }

  /**
   * One page of ratings, latest first (id breaks ties so pages never overlap),
   * with the recipe name, category and calories fetched in one batch call to
   * the ML service. If that service is down the page is still returned, with
   * null recipe fields.
   */
  async list(userId: string, query: ListRatingsQueryDto): Promise<RecipeRatingListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = { userId };
    const [total, ratings] = await withDatabase(() =>
      this.prisma.$transaction([
        this.prisma.recipeRating.count({ where }),
        this.prisma.recipeRating.findMany({
          where,
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]),
    );
    let recipes = new Map<number, RecipeSummary>();
    try {
      const found = await this.mlClient.recipesByIds(ratings.map((r) => r.recipeId));
      recipes = new Map(found.map((recipe) => [recipe.id, recipe]));
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
    }
    const items = ratings.map((rating) => this.toDto(rating, recipes.get(rating.recipeId)));
    return { items, page, limit, total };
  }

  async history(userId: string): Promise<RatingHistory> {
    const [ratings, marks] = await withDatabase(() => Promise.all([
      this.prisma.recipeRating.findMany({
        where: { userId },
        orderBy: [{ rating: 'desc' }, { updatedAt: 'desc' }],
        take: MAX_HISTORY,
        select: { recipeId: true, rating: true },
      }),
      this.prisma.userRecipeMark.findMany({
        where: { userId, kind: 'blocked' },
        select: { recipeId: true, recipeName: true },
      }),
    ]));
    const blocked = new Set(marks.map((mark) => mark.recipeId));
    return {
      // A recipe rated 4-5 stars and blocked later is not a taste to follow.
      liked: ratings.filter((r) => r.rating >= LIKED_RATING && !blocked.has(r.recipeId)).map((r) => r.recipeId),
      // Blocked first: the ML service takes at most 2,000 ids.
      disliked: [...new Set([
        ...blocked,
        ...ratings.filter((r) => r.rating <= DISLIKED_RATING).map((r) => r.recipeId),
      ])],
      blockedNames: new Set(marks.map((mark) => recipeNameKey(mark.recipeName)).filter((key) => key !== '')),
      rated: ratings.map((r) => r.recipeId),
    };
  }

  private toDto(
    rating: { recipeId: number; rating: number; updatedAt: Date },
    recipe?: Pick<RecipeSummary, 'name' | 'category' | 'calories'>,
  ): RecipeRatingDto {
    return {
      recipeId: rating.recipeId,
      rating: rating.rating,
      updatedAt: rating.updatedAt.toISOString(),
      recipeName: recipe?.name ?? null,
      category: recipe?.category ?? null,
      calories: recipe?.calories ?? null,
    };
  }
}
