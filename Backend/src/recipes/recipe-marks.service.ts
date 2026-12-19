import { ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { withDatabase } from '../common/prisma-errors';
import { MlClientService } from '../ml/ml-client.service';
import { RecipeSummary } from '../ml/ml.types';
import { PrismaService } from '../prisma/prisma.service';
import {
  ListMyRecipesQueryDto, MyRecipeDto, MyRecipeItemDto, MyRecipeListDto, RecipeMarkKind, RecipeNoteDto,
} from './dto/my-recipe.dto';
import { DISLIKED_RATING } from './ratings.service';

/** Marks of one kind per account. Every blocked recipe is checked on each plan, so the list has an end. */
export const MAX_MARKS_PER_KIND = 1000;

/** A row of "not suggested" before its recipe data is read. */
interface ListRow { recipeId: number; recipeName: string | null; since: Date; marked: boolean; rating: number | null }

/**
 * Ch.124: recipes an account saved or does not want suggested, and its private
 * notes. A recipe has one mark at most, so marking it one way removes the
 * other. A recipe rated 1-2 stars is left out like a blocked one and appears in
 * the same list, but its rating stays a rating.
 */
@Injectable()
export class RecipeMarksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mlClient: MlClientService,
  ) {}

  async mine(userId: string, recipeId: number): Promise<MyRecipeDto> {
    const key = { userId_recipeId: { userId, recipeId } };
    const [mark, note] = await withDatabase(() => Promise.all([
      this.prisma.userRecipeMark.findUnique({ where: key }),
      this.prisma.userRecipeNote.findUnique({ where: key }),
    ]));
    return { recipeId, mark: (mark?.kind as RecipeMarkKind | undefined) ?? null, note: note?.note ?? null };
  }

  async mark(userId: string, recipeId: number, kind: RecipeMarkKind): Promise<MyRecipeDto> {
    const recipe = await this.mlClient.getRecipe(recipeId);
    const key = { userId_recipeId: { userId, recipeId } };
    const [rating, current, count] = await withDatabase(() => Promise.all([
      this.prisma.recipeRating.findUnique({ where: key }),
      this.prisma.userRecipeMark.findUnique({ where: key }),
      this.prisma.userRecipeMark.count({ where: { userId, kind } }),
    ]));
    if (kind === 'favourite' && rating && rating.rating <= DISLIKED_RATING) {
      throw new ConflictException({
        code: 'recipe_rated_low',
        message: 'This recipe is rated 1-2 stars, so it is not suggested; change the rating before saving it.',
      });
    }
    if (current?.kind !== kind) {
      if (count >= MAX_MARKS_PER_KIND) {
        throw new ConflictException({
          code: 'recipe_list_full',
          message: `This list holds at most ${MAX_MARKS_PER_KIND} recipes.`,
          details: { max: MAX_MARKS_PER_KIND },
        });
      }
      const data = { kind, recipeName: recipe.name.slice(0, 300), createdAt: new Date() };
      await withDatabase(() => this.prisma.userRecipeMark.upsert({
        where: key, create: { userId, recipeId, ...data }, update: data,
      }));
    }
    return this.mine(userId, recipeId);
  }

  /** Removing a mark that is not there is not an error: the result is the same. */
  async unmark(userId: string, recipeId: number): Promise<void> {
    await withDatabase(() => this.prisma.userRecipeMark.deleteMany({ where: { userId, recipeId } }));
  }

  async setNote(userId: string, recipeId: number, note: string): Promise<RecipeNoteDto> {
    await this.mlClient.getRecipe(recipeId);
    const stored = await withDatabase(() => this.prisma.userRecipeNote.upsert({
      where: { userId_recipeId: { userId, recipeId } },
      create: { userId, recipeId, note },
      update: { note },
    }));
    return { recipeId, note: stored.note };
  }

  async removeNote(userId: string, recipeId: number): Promise<void> {
    const result = await withDatabase(() => this.prisma.userRecipeNote.deleteMany({ where: { userId, recipeId } }));
    if (result.count === 0) {
      throw new NotFoundException({ code: 'recipe_note_not_found', message: 'There is no note for this recipe.' });
    }
  }

  /** One page, latest first. Without the ML service the recipe data is null and the names stay. */
  async list(userId: string, query: ListMyRecipesQueryDto): Promise<MyRecipeListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const rows = await this.rows(userId, query.kind);
    const shown = rows.slice((page - 1) * limit, page * limit);
    const ids = shown.map((row) => row.recipeId);
    const notes = ids.length === 0 ? [] : await withDatabase(() =>
      this.prisma.userRecipeNote.findMany({ where: { userId, recipeId: { in: ids } } }));
    const noteOf = new Map(notes.map((row) => [row.recipeId, row.note]));
    let recipes = new Map<number, RecipeSummary>();
    try {
      recipes = new Map((await this.mlClient.recipesByIds(ids)).map((recipe) => [recipe.id, recipe]));
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
    }
    const items = shown.map((row): MyRecipeItemDto => {
      const recipe = recipes.get(row.recipeId);
      return {
        recipeId: row.recipeId,
        recipeName: recipe?.name ?? row.recipeName,
        category: recipe?.category ?? null,
        calories: recipe?.calories ?? null,
        minutes: recipe?.minutes ?? null,
        imageUrl: recipe?.imageUrl ?? null,
        illustration: recipe?.imageUrl ? null : (recipe?.illustration ?? null),
        since: row.since.toISOString(),
        marked: row.marked,
        rating: row.rating,
        note: noteOf.get(row.recipeId) ?? null,
      };
    });
    return { items, page, limit, total: rows.length };
  }

  private async rows(userId: string, kind: RecipeMarkKind): Promise<ListRow[]> {
    const [marks, low] = await withDatabase(() => Promise.all([
      this.prisma.userRecipeMark.findMany({ where: { userId, kind } }),
      kind === 'blocked'
        ? this.prisma.recipeRating.findMany({ where: { userId, rating: { lte: DISLIKED_RATING } } })
        : Promise.resolve([]),
    ]));
    const byId = new Map<number, ListRow>(marks.map((mark) => [mark.recipeId, {
      recipeId: mark.recipeId, recipeName: mark.recipeName, since: mark.createdAt, marked: true, rating: null,
    }]));
    for (const row of low) {
      const marked = byId.get(row.recipeId);
      if (marked) marked.rating = row.rating;
      else {
        byId.set(row.recipeId, {
          recipeId: row.recipeId, recipeName: null, since: row.updatedAt, marked: false, rating: row.rating,
        });
      }
    }
    return [...byId.values()].sort((a, b) => b.since.getTime() - a.since.getTime() || b.recipeId - a.recipeId);
  }
}
