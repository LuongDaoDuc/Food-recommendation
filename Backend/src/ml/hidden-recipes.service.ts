import { Injectable, Logger } from '@nestjs/common';
import { withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';

/** Ch.131: at most this many hidden recipes. */
export const MAX_HIDDEN_RECIPES = 1000;
/**
 * Ids the ML service takes in one request (MAX_EXCLUDED_IDS in ML/src/service/engine.py):
 * every hidden recipe plus the 2,000 a caller sends of its own (blocked, rated 1-2 stars,
 * earlier plans), so hidden recipes never push the person's own out.
 */
export const ML_MAX_EXCLUDED_IDS = MAX_HIDDEN_RECIPES + 2000;
/** Another Backend process sees a change at most this late; this one at once. */
const CACHE_MS = 30_000;

/** Hidden recipes first, then the others, without repeats, at most what the ML service takes. */
export function withHidden(hidden: readonly number[], others: readonly number[] | undefined): number[] {
  return [...new Set([...hidden, ...(others ?? [])])].slice(0, ML_MAX_EXCLUDED_IDS);
}

/**
 * Ch.131: recipes administrators hid after a report. Read by MlClientService on
 * every ranking request (search, recommendations, plans, swaps, similar,
 * by ingredients), so no path can forget them; looking up a recipe by id
 * (its page, a saved plan) is not filtered.
 */
@Injectable()
export class HiddenRecipesService {
  private readonly logger = new Logger(HiddenRecipesService.name);
  private cached: { ids: number[]; set: ReadonlySet<number>; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async ids(now = Date.now()): Promise<number[]> {
    return (await this.load(now)).ids;
  }

  async isHidden(recipeId: number): Promise<boolean> {
    return (await this.load()).set.has(recipeId);
  }

  /** Called after every change in this process. */
  invalidate(): void {
    this.cached = null;
  }

  private async load(now = Date.now()) {
    if (this.cached && now - this.cached.at < CACHE_MS) return this.cached;
    let rows: Array<{ recipeId: number }>;
    try {
      rows = await withDatabase(() =>
        this.prisma.hiddenRecipe.findMany({
          select: { recipeId: true },
          orderBy: { createdAt: 'desc' },
          take: MAX_HIDDEN_RECIPES,
        }),
      );
    } catch (error) {
      // Search and recipe pages need only the ML service: a database outage must not
      // stop them. The last list read is kept (empty if none was read yet) and asked
      // for again on the next request.
      this.logger.warn(`Hidden recipes could not be read (${error instanceof Error ? error.name : 'unknown'}); using the last list.`);
      return this.cached ?? { ids: [], set: new Set<number>(), at: 0 };
    }
    const ids = rows.map((row) => row.recipeId);
    this.cached = { ids, set: new Set(ids), at: now };
    return this.cached;
  }
}
