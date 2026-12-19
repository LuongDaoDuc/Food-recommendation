import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HybridRecommendationRequest,
  MlServiceStatus,
  PantryResult,
  ProfileRecommendationRequest,
  RecipeDetail,
  RecipeSummary,
} from './ml.types';
import { HiddenRecipesService, withHidden } from './hidden-recipes.service';

const DEFAULT_ML_SERVICE_URL = 'http://127.0.0.1:8001';
const DEFAULT_TIMEOUT_MS = 15000;
/** A health check answers at once; an admin should not wait 15 s for a dead service. */
const STATUS_TIMEOUT_MS = 3000;

/**
 * HTTP client for the Python recommendation service (ML/src/service).
 * The ML service owns the recipe catalogue and the trained models; the
 * Backend owns users, preferences, ratings and meal plans.
 */
@Injectable()
export class MlClientService {
  private readonly logger = new Logger(MlClientService.name);

  constructor(
    private readonly configService: ConfigService,
    /** Ch.131: optional so a client built in a unit test without a database still works. */
    @Optional() private readonly hiddenRecipes?: HiddenRecipesService,
  ) {}

  /** Ch.131: recipes hidden by administrators (empty without the service). */
  private async hidden(): Promise<number[]> {
    return this.hiddenRecipes ? this.hiddenRecipes.ids() : [];
  }

  /** A ranking answer never holds a hidden recipe, even past the 2,000 ids the ML service takes. */
  private static visible<T extends { id: number }>(items: T[], hidden: readonly number[]): T[] {
    if (hidden.length === 0) return items;
    const set = new Set(hidden);
    return items.filter((item) => !set.has(item.id));
  }

  async getRecipe(recipeId: number): Promise<RecipeDetail> {
    const recipe = await this.request<RecipeDetail>(`/recipes/${recipeId}`);
    if (recipe === null) {
      throw new NotFoundException({ code: 'recipe_not_found', message: 'Recipe not found.' });
    }
    return recipe;
  }

  async searchRecipes(
    query: string,
    limit: number,
    offset = 0,
  ): Promise<{ items: RecipeSummary[]; total: number }> {
    const hidden = await this.hidden();
    // Ch.131: hidden recipes are left out by the ML service before paging (POST /recipes/search).
    const body = hidden.length === 0
      ? await this.request<{ items: RecipeSummary[]; total?: number }>(
        `/recipes?${new URLSearchParams({ q: query, limit: String(limit), offset: String(offset) }).toString()}`,
      )
      : await this.request<{ items: RecipeSummary[]; total?: number }>('/recipes/search', {
        q: query, limit, offset, excludeRecipeIds: withHidden(hidden, []),
      });
    // An ML service older than ch.131 does not know POST /recipes/search: an error, not "no recipes".
    if (hidden.length > 0 && !body) {
      throw new BadGatewayException({ code: 'ml_error', message: 'Recommendation service error.' });
    }
    const items = MlClientService.visible(body?.items ?? [], hidden);
    // An ML service older than ch.47 sends no total.
    return { items, total: typeof body?.total === 'number' ? body.total : offset + items.length };
  }

  async profileRecommendations(
    payload: ProfileRecommendationRequest,
  ): Promise<RecipeSummary[]> {
    return this.ranked('/recommendations/profile', payload);
  }

  async hybridRecommendations(
    payload: HybridRecommendationRequest,
  ): Promise<RecipeSummary[]> {
    return this.ranked('/recommendations/hybrid', payload);
  }

  /** Ch.131: every ranking request leaves out the hidden recipes. */
  private async ranked(path: string, payload: { excludeRecipeIds?: number[] }): Promise<RecipeSummary[]> {
    const hidden = await this.hidden();
    if (hidden.length === 0) return this.post(path, payload);
    const items = await this.post(path, { ...payload, excludeRecipeIds: withHidden(hidden, payload.excludeRecipeIds) });
    return MlClientService.visible(items, hidden);
  }

  /** Up to 200 summaries in one call (unknown IDs are skipped by the ML service). */
  async recipesByIds(
    recipeIds: number[],
    options: { includeMicronutrients?: boolean } = {},
  ): Promise<RecipeSummary[]> {
    if (recipeIds.length === 0) return [];
    return this.post('/recipes/batch', {
      recipeIds: recipeIds.slice(0, 200),
      // ch.102: estimatedMicronutrients on every summary (null = no trusted estimate).
      ...(options.includeMicronutrients ? { includeMicronutrients: true } : {}),
    });
  }

  async recipesByIngredients(ingredients: string[], limit: number, offset: number): Promise<PantryResult> {
    const hidden = await this.hidden();
    const body = await this.request<PantryResult>('/recipes/by-ingredients', {
      ingredients, limit, offset, ...(hidden.length ? { excludeRecipeIds: withHidden(hidden, []) } : {}),
    });
    // An ML service older than ch.126 does not know the route.
    if (!body) {
      throw new BadGatewayException({ code: 'ml_error', message: 'Recommendation service error.' });
    }
    return { ...body, items: MlClientService.visible(body.items, hidden) };
  }

  async similarRecipes(
    recipeIds: number[],
    limit: number,
  ): Promise<RecipeSummary[]> {
    return this.ranked('/recommendations/similar', { recipeIds, limit } as { excludeRecipeIds?: number[] });
  }

  /** State of the ML service for admins; never throws (GET /health needs no token). */
  async status(): Promise<MlServiceStatus> {
    const baseUrl = this.configService.get<string>('ML_SERVICE_URL', DEFAULT_ML_SERVICE_URL);
    try {
      const response = await fetch(new URL('/health', baseUrl), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      const body = (await response.json()) as { status?: unknown; recipes?: unknown } | null;
      if (response.ok && body?.status === 'ready') {
        return { status: 'ready', recipes: typeof body.recipes === 'number' ? body.recipes : null };
      }
      if (response.status === 503 && (body?.status === 'loading' || body?.status === 'failed')) {
        return { status: body.status, recipes: null };
      }
    } catch {
      // No answer, a timeout or a body that is not JSON.
    }
    return { status: 'unreachable', recipes: null };
  }

  private async post(path: string, payload: object): Promise<RecipeSummary[]> {
    const body = await this.request<{ items: RecipeSummary[] }>(path, payload);
    return body?.items ?? [];
  }

  /** Returns null for 404; maps transport and upstream errors to HTTP errors. */
  private async request<T>(path: string, payload?: object): Promise<T | null> {
    const baseUrl = this.configService.get<string>(
      'ML_SERVICE_URL',
      DEFAULT_ML_SERVICE_URL,
    );
    const timeoutMs = this.configService.get<number>(
      'ML_SERVICE_TIMEOUT_MS',
      DEFAULT_TIMEOUT_MS,
    );
    const token = this.configService.get<string>('ML_SERVICE_TOKEN');
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers['X-Service-Token'] = token;

    let response: Response;
    try {
      response = await fetch(new URL(path, baseUrl), {
        method: payload === undefined ? 'GET' : 'POST',
        headers,
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.logger.warn(
        `ML service request failed (${error instanceof Error ? error.name : 'unknown'}).`,
      );
      throw new ServiceUnavailableException({ code: 'ml_unavailable', message: 'Recommendation service unavailable.' });
    }

    if (response.status === 404) {
      return null;
    }
    if (response.status === 503) {
      // The ML service also answers 503 when its data failed to load. Waiting
      // does not help then: it stays failed until it is restarted.
      const body = (await response.json().catch(() => null)) as { status?: unknown } | null;
      if (body?.status === 'failed') {
        this.logger.error('The ML service failed to load its data; check its log and restart it.');
        throw new ServiceUnavailableException({ code: 'ml_unavailable', message: 'Recommendation service unavailable.' });
      }
      throw new ServiceUnavailableException({ code: 'ml_loading', message: 'Recommendation service is loading.' });
    }
    if (!response.ok) {
      this.logger.warn(`ML service responded with HTTP ${response.status}.`);
      throw new BadGatewayException({ code: 'ml_error', message: 'Recommendation service error.' });
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new BadGatewayException({ code: 'ml_error', message: 'Recommendation service error.' });
    }
  }
}
