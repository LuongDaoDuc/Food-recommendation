import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { PositiveIntPipe } from '../common/positive-int.pipe';
import { ML_RATE_LIMITS, RateLimit, RateLimitGuard } from '../common/rate-limit';
import { MlClientService } from '../ml/ml-client.service';
import { HiddenRecipesService } from '../ml/hidden-recipes.service';
import {
  LimitQueryDto,
  ListRatingsQueryDto,
  MyRecipeRatingDto,
  RateRecipeDto,
  RecipeDetailDto,
  RecipeListDto,
  RecipeRatingDto,
  RecipeNutritionDto,
  RecipeRatingListDto,
  RecipeSearchDto,
  RecipesByIngredientsDto,
  RecipesByIngredientsQueryDto,
  SearchRecipesQueryDto,
} from './dto/recipe.dto';
import { RatingsService } from './ratings.service';
import { nutrientsFromGrams, nutrientsFromPdv } from '../meal-plans/meal-planner';
import { ESTIMATED_MICRONUTRIENTS, EstimatedMicronutrients, RecipeSummary } from '../ml/ml.types';

/** Only the known nutrients, each a finite number ≥ 0 or null (ch.101). */
export function estimatedMicronutrients(
  value: EstimatedMicronutrients | null | undefined,
): EstimatedMicronutrients | null {
  if (!value || value.source !== 'usda_fdc_estimate' || typeof value.perServing !== 'object' || !value.perServing) {
    return null;
  }
  const perServing = {} as EstimatedMicronutrients['perServing'];
  for (const key of ESTIMATED_MICRONUTRIENTS) {
    const amount = value.perServing[key];
    perServing[key] = typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? amount : null;
  }
  return { source: 'usda_fdc_estimate', perServing };
}

const recipeIdPipe = new PositiveIntPipe();

const r1 = (x: number) => Math.round(x * 10) / 10;
const r1OrNull = (x: number | null | undefined) =>
  typeof x === 'number' && Number.isFinite(x) ? r1(x) : null;

/**
 * Per-serving nutrition for display: published Food.com grams when the ML
 * service has them, otherwise estimated from %DV (same factors as meal plans).
 */
export function recipeNutrition(
  recipe: Pick<RecipeSummary, 'nutrition' | 'nutritionPdv'>,
): RecipeNutritionDto | null {
  const grams = nutrientsFromGrams(recipe.nutrition);
  if (grams && recipe.nutrition) {
    return {
      source: 'foodcom_grams',
      proteinG: r1(grams.proteinG),
      fatG: r1(grams.fatG),
      carbohydrateG: r1(grams.carbohydrateG),
      saturatedFatG: r1(grams.saturatedFatG),
      sodiumMg: Math.round(grams.sodiumMg),
      fiberG: r1OrNull(recipe.nutrition.fiberG),
      sugarG: r1OrNull(recipe.nutrition.sugarG),
      cholesterolMg: r1OrNull(recipe.nutrition.cholesterolMg),
    };
  }
  const n = nutrientsFromPdv(recipe.nutritionPdv);
  if (!n) return null;
  return {
    source: 'pdv_estimate',
    proteinG: r1(n.proteinG),
    fatG: r1(n.fatG),
    carbohydrateG: r1(n.carbohydrateG),
    saturatedFatG: r1(n.saturatedFatG),
    sodiumMg: Math.round(n.sodiumMg),
    fiberG: null,
    sugarG: null,
    cholesterolMg: null,
  };
}

@ApiTags('recipes')
@ApiServiceUnavailableResponse({ description: 'Recommendation service unavailable.' })
@Access('public')
@Controller()
export class RecipesController {
  constructor(
    private readonly mlClient: MlClientService,
    private readonly ratingsService: RatingsService,
    private readonly hiddenRecipes: HiddenRecipesService,
  ) {}

  @Get('recipes')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.search)
  @ApiOperation({ summary: 'Search recipes by name (most-rated first)' })
  @ApiOkResponse({ type: RecipeSearchDto })
  async search(@Query() query: SearchRecipesQueryDto): Promise<RecipeSearchDto> {
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const page = await this.mlClient.searchRecipes(query.q, limit, offset);
    return { ...page, offset, limit };
  }

  @Get('recipes/by-ingredients')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.search)
  @ApiOperation({
    summary: 'Find recipes by the ingredients at hand (ch.126)',
    description: 'Most given ingredients first, then fewest others. A search, not a recommendation: the '
      + 'restrictions of a profile are not applied.',
  })
  @ApiOkResponse({ type: RecipesByIngredientsDto })
  async byIngredients(@Query() query: RecipesByIngredientsQueryDto): Promise<RecipesByIngredientsDto> {
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const page = await this.mlClient.recipesByIngredients(query.ingredients, limit, offset);
    return { ...page, offset, limit };
  }

  @Get('recipes/:id')
  @ApiOperation({ summary: 'Get recipe details, ingredients, steps and nutrition' })
  @ApiOkResponse({ type: RecipeDetailDto })
  @ApiNotFoundResponse({ description: 'Recipe not found.' })
  async get(@Param('id', recipeIdPipe) id: number): Promise<RecipeDetailDto> {
    const [recipe, hiddenByAdmin] = await Promise.all([this.mlClient.getRecipe(id), this.hiddenRecipes.isHidden(id)]);
    return {
      hiddenByAdmin,
      ...recipe,
      servings: recipe.servings ?? null,
      imageUrl: recipe.imageUrl ?? null,
      illustration: recipe.illustration ?? null,
      yieldText: recipe.yieldText ?? null,
      ingredientLines: recipe.ingredientLines ?? null,
      ingredientLinesMayOmitChoices: recipe.ingredientLinesMayOmitChoices ?? false,
      otherIngredientNames: recipe.otherIngredientNames ?? [],
      nutrition: recipeNutrition(recipe),
      estimatedMicronutrients: estimatedMicronutrients(recipe.estimatedMicronutrients),
    };
  }

  @Get('recipes/:id/similar')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.similar)
  @ApiOperation({ summary: 'Content-based similar recipes (TF-IDF cosine)' })
  @ApiOkResponse({ type: RecipeListDto })
  async similar(
    @Param('id', recipeIdPipe) id: number,
    @Query() query: LimitQueryDto,
  ): Promise<RecipeListDto> {
    return {
      items: await this.mlClient.similarRecipes([id], query.limit ?? 10),
    };
  }

  @Get('recipes/:id/rating')
  @Access('user')
  @ApiBearerAuth()
  @ApiOperation({ summary: "The current user's rating of one recipe (rating null when not rated)" })
  @ApiOkResponse({ type: MyRecipeRatingDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  myRating(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', recipeIdPipe) id: number,
  ): Promise<MyRecipeRatingDto> {
    return this.ratingsService.forRecipe(user.id, id);
  }

  @Put('recipes/:id/rating')
  @Access('user')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Rate a recipe 1-5 (feedback for personalization and retraining)' })
  @ApiOkResponse({ type: RecipeRatingDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  @ApiNotFoundResponse({ description: 'Recipe not found.' })
  rate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', recipeIdPipe) id: number,
    @Body() input: RateRecipeDto,
  ): Promise<RecipeRatingDto> {
    return this.ratingsService.rate(user.id, id, input.rating);
  }

  @Delete('recipes/:id/rating')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a rating' })
  @ApiNoContentResponse({ description: 'Rating removed.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  async removeRating(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', recipeIdPipe) id: number,
  ): Promise<void> {
    await this.ratingsService.remove(user.id, id);
  }

  @Get('me/ratings')
  @Access('user')
  @ApiBearerAuth()
  @ApiTags('me')
  @ApiOperation({ summary: 'List the current user ratings, latest first, one page at a time' })
  @ApiOkResponse({ type: RecipeRatingListDto })
  @ApiBadRequestResponse({ description: 'page or limit is out of range.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  ratings(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListRatingsQueryDto,
  ): Promise<RecipeRatingListDto> {
    return this.ratingsService.list(user.id, query);
  }
}
