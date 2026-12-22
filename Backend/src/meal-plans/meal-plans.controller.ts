import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiSecurity,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Access, CurrentPrincipal, Principal } from '../auth/access';
import { ML_RATE_LIMITS, RateLimit, RateLimitGuard } from '../common/rate-limit';
import {
  CreateMealPlanDto,
  DescribeMealPlanDto,
  ItemChoicesQueryDto,
  ListMealPlansQueryDto,
  MealPlanDto,
  MealPlanItemChoicesDto,
  MealPlanListDto,
  MealPlanPhotosDto,
  PlaceRecipeDto,
  RebuildMealPlanDto,
  RebuiltMealPlanDto,
  RecipePlacesDto,
  RecipePlacesQueryDto,
  ReplaceItemDto,
  ReplaceSideFoodDto,
  ReusedMealPlanDto,
  ReuseMealPlanDto,
  SetServingsDto,
} from './dto/meal-plan.dto';
import { MealPlansService } from './meal-plans.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

@ApiTags('meal-plans')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@ApiServiceUnavailableResponse({ description: 'Database or recommendation service unavailable.' })
@ApiSecurity('guest')
@ApiForbiddenResponse({ description: 'guest_expired: the 3-day guest trial has ended.' })
@Access('guest', 'user')
@Controller('meal-plans')
export class MealPlansController {
  constructor(private readonly mealPlansService: MealPlansService) {}

  @Post()
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.createPlan)
  @ApiOperation({
    summary: 'Generate and store a calorie-balanced meal plan (1-7 days on Free, 1-14 on Premium, 1-28 on the 12-month plan, 1-3 for guests; 3-6 meals/day)',
  })
  @ApiCreatedResponse({ type: MealPlanDto })
  @ApiUnprocessableEntityResponse({
    description: 'No calorie target, or not enough recipes match the preferences.',
  })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() input: CreateMealPlanDto,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.create(principal, input);
  }

  @Get()
  @ApiOperation({ summary: 'List meal plans, newest first, one page at a time' })
  @ApiOkResponse({ type: MealPlanListDto })
  @ApiBadRequestResponse({ description: 'page or limit is out of range.' })
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: ListMealPlansQueryDto,
  ): Promise<MealPlanListDto> {
    return this.mealPlansService.list(principal, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a meal plan with daily totals' })
  @ApiOkResponse({ type: MealPlanDto })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.get(principal, id);
  }

  @Get(':id/photos')
  @ApiOperation({
    summary: 'Photos of the dishes in a meal plan',
    description: 'Separate from the plan, which can be read without the recommendation service.',
  })
  @ApiOkResponse({ type: MealPlanPhotosDto })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  photos(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
  ): Promise<MealPlanPhotosDto> {
    return this.mealPlansService.photos(principal, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a meal plan' })
  @ApiNoContentResponse({ description: 'Meal plan deleted.' })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
  ): Promise<void> {
    await this.mealPlansService.remove(principal, id);
  }

  @Patch(':id')
  @Access('user')
  @ApiOperation({ summary: 'Name a plan or write a note on it (accounts only, ch.124)' })
  @ApiOkResponse({ type: MealPlanDto })
  @ApiBadRequestResponse({ description: 'name is longer than 80 characters or note than 1,000.' })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  describe(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Body() input: DescribeMealPlanDto,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.describe(principal, id, input);
  }

  @Post(':id/rebuild')
  @Access('user')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.createPlan)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Keep some dishes and plan the rest again, for the whole plan or one day (accounts only, ch.125)',
    description: 'Every dish that is not kept is replaced. A day changes only when its new dishes meet every target '
      + '(or are no further off than a day that already misses some); the others are listed in unchangedDays.',
  })
  @ApiOkResponse({ type: RebuiltMealPlanDto })
  @ApiBadRequestResponse({ description: 'nothing_to_rebuild: every dish is kept.' })
  @ApiForbiddenResponse({
    description: 'plan_limit_reached: Free plans of this month used. plan_too_long: the plan has more days than this '
      + 'account\'s tier allows now (ch.158 reuse, ch.168 rebuild).',
  })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  @ApiUnprocessableEntityResponse({
    description: 'no_rebuild_keeps_targets: no day could change. not_enough_recipes: too few recipes match.',
  })
  @ApiConflictResponse({
    description: 'meal_plan_changed, meal_plan_filters_missing (see replace); meal_plan_targets_missing: the plan was '
      + 'made from typed calories.',
  })
  rebuild(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Body() input: RebuildMealPlanDto,
  ): Promise<RebuiltMealPlanDto> {
    return this.mealPlansService.rebuild(principal, id, input);
  }

  @Post(':id/reuse')
  @Access('user')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.createPlan)
  @ApiOperation({
    summary: 'A new plan from an old one, for a new date (accounts only, ch.125)',
    description: 'Checked against the account as it is now: targets from the current health profile, food '
      + 'restrictions, recipes not suggested. Dishes that no longer fit are replaced and listed.',
  })
  @ApiCreatedResponse({ type: ReusedMealPlanDto })
  @ApiForbiddenResponse({
    description: 'plan_limit_reached: Free plans of this month used. plan_too_long: the plan has more days than this '
      + 'account\'s tier allows now (ch.158 reuse, ch.168 rebuild).',
  })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  @ApiUnprocessableEntityResponse({ description: 'No health profile, or not enough recipes match the preferences.' })
  reuse(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Body() input: ReuseMealPlanDto,
  ): Promise<ReusedMealPlanDto> {
    return this.mealPlansService.reuse(principal, id, input);
  }

  @Get(':id/places')
  @Access('user')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.swapDish)
  @ApiOperation({ summary: 'The meals of a plan where a recipe fits (accounts only, ch.125)' })
  @ApiOkResponse({ type: RecipePlacesDto })
  @ApiNotFoundResponse({ description: 'Meal plan or recipe not found.' })
  @ApiConflictResponse({ description: 'meal_plan_filters_missing (see replace).' })
  places(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Query() query: RecipePlacesQueryDto,
  ): Promise<RecipePlacesDto> {
    return this.mealPlansService.places(principal, id, query.recipeId);
  }

  @Post(':id/items/:itemId/place')
  @Access('user')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.swapDish)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Put a recipe in the place of one dish (accounts only, ch.125)' })
  @ApiOkResponse({ type: MealPlanDto })
  @ApiNotFoundResponse({ description: 'Meal plan, item or recipe not found.' })
  @ApiUnprocessableEntityResponse({
    description: 'dish_not_allowed (details.reason as refusal of places); dish_breaks_targets (details.offTargets).',
  })
  @ApiConflictResponse({ description: 'meal_plan_changed, meal_plan_filters_missing (see replace).' })
  place(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Param('itemId', uuidPipe) itemId: string,
    @Body() input: PlaceRecipeDto,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.placeRecipe(principal, id, itemId, input);
  }

  @Post(':id/items/:itemId/replace')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.swapDish)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Swap one meal for another recipe that keeps the day on target' })
  @ApiOkResponse({ type: MealPlanDto })
  @ApiNotFoundResponse({ description: 'Meal plan or item not found.' })
  @ApiBadRequestResponse({ description: 'recipeId is not a whole number.' })
  @ApiUnprocessableEntityResponse({ description: 'No alternative recipe available.' })
  @ApiConflictResponse({
    description: 'meal_plan_changed: the meal no longer has the dish given in recipeId, or another request '
      + 'changed the plan during the swap; reload it. meal_plan_filters_missing: the plan was made before its '
      + 'food restrictions were saved (swapAvailable is false); create a new plan. dish_choice_unavailable (ch.121): '
      + 'the dish in chosenRecipeId no longer keeps the day on target; ask for the choices again.',
  })
  replaceItem(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Param('itemId', uuidPipe) itemId: string,
    @Body() input: ReplaceItemDto,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.replaceItem(principal, id, itemId, input.recipeId, input.chosenRecipeId);
  }

  @Get(':id/items/:itemId/choices')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.swapDish)
  @ApiOperation({
    summary: 'Dishes the person may pick for one meal (ch.121, "Choose own dish")',
    description: 'Judged like Swap dish: the plan\'s food restrictions, no dish already in the plan, the portion '
      + 'Swap dish would give, and the day stays on every target it meets (calories within ±5 % and each '
      + 'nutrient target). Pick one with POST .../replace and chosenRecipeId.',
  })
  @ApiOkResponse({ type: MealPlanItemChoicesDto })
  @ApiNotFoundResponse({ description: 'Meal plan or item not found.' })
  @ApiBadRequestResponse({ description: 'recipeId is not a whole number.' })
  @ApiConflictResponse({
    description: 'meal_plan_changed: the meal no longer has the dish given in recipeId. '
      + 'meal_plan_filters_missing: the plan was made before its food restrictions were saved.',
  })
  itemChoices(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Param('itemId', uuidPipe) itemId: string,
    @Query() query: ItemChoicesQueryDto,
  ): Promise<MealPlanItemChoicesDto> {
    return this.mealPlansService.itemChoices(principal, id, itemId, query.recipeId);
  }

  @Post(':id/side-foods/replace')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.swapDish)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Swap one side food of a day for another that keeps the day on its targets (ch.114)',
    description: 'The day stays within its calorie tolerance and upper limits and misses no target it meets now; '
      + 'among the foods that pass, the one covering most of the missing vitamins and minerals is chosen.',
  })
  @ApiOkResponse({ type: MealPlanDto })
  @ApiNotFoundResponse({ description: 'Meal plan not found.' })
  @ApiBadRequestResponse({ description: 'dayIndex or key is not valid.' })
  @ApiUnprocessableEntityResponse({ description: 'no_alternative_side_food: no other side food keeps the day on target.' })
  @ApiConflictResponse({
    description: 'meal_plan_changed: the day no longer has this side food, or another request changed the day '
      + 'during the swap; reload it. meal_plan_filters_missing: the plan was made before its food restrictions '
      + 'were saved.',
  })
  replaceSideFood(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Body() input: ReplaceSideFoodDto,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.replaceSideFood(principal, id, input.dayIndex, input.key);
  }

  @Patch(':id/items/:itemId')
  @ApiOperation({ summary: 'Set the portions of one meal (0.5, 1, 1.5 or 2 servings)' })
  @ApiOkResponse({ type: MealPlanDto })
  @ApiNotFoundResponse({ description: 'Meal plan or item not found.' })
  @ApiBadRequestResponse({ description: 'servings is not 0.5, 1, 1.5 or 2.' })
  @ApiConflictResponse({ description: 'meal_plan_changed: the meal no longer has the dish given in recipeId.' })
  setServings(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Param('itemId', uuidPipe) itemId: string,
    @Body() input: SetServingsDto,
  ): Promise<MealPlanDto> {
    return this.mealPlansService.setServings(principal, id, itemId, input);
  }
}
