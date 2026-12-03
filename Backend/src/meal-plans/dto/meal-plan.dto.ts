import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsTimeZone, Max, Min, ValidateNested } from 'class-validator';
import { HealthInputDto } from '../../nutrition/dto/health-input.dto';
import { PreferencesDto } from '../../profiles/dto/user-profile.dto';
import { RecipeIllustrationDto } from '../../recipes/dto/recipe.dto';

export class CreateMealPlanDto {
  @ApiPropertyOptional({
    type: HealthInputDto,
    description: 'Guests only, required for them: body metrics that set the calorie and nutrition targets (not stored). '
      + 'Accounts use /me/health-profile.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => HealthInputDto)
  health?: HealthInputDto;

  @ApiPropertyOptional({
    type: PreferencesDto,
    description: 'Guests only: food preferences, kept on the guest session for meal swaps. Accounts use /me/profile.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PreferencesDto)
  preferences?: PreferencesDto;

  @ApiPropertyOptional({ minimum: 1, maximum: 7, default: 7 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  days?: number;

  @ApiPropertyOptional({
    minimum: 3,
    maximum: 6,
    default: 3,
    description: '3 = breakfast/lunch/dinner; 4-6 add snacks.',
  })
  @IsOptional()
  @IsInt()
  @Min(3)
  @Max(6)
  mealsPerDay?: number;

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-12-01',
    description: 'Defaults to today in timeZone (or APP_TIME_ZONE, default Asia/Ho_Chi_Minh).',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  startDate?: string;

  @ApiPropertyOptional({
    example: 'Asia/Ho_Chi_Minh',
    description: 'IANA time zone of the user, used for "today" when startDate is omitted.',
  })
  @IsOptional()
  @IsTimeZone()
  timeZone?: string;
}

export class MealPlanItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 0 })
  position!: number;

  @ApiProperty({ enum: ['breakfast', 'lunch', 'dinner', 'snack'] })
  slot!: string;

  @ApiProperty({ example: 500 })
  targetCalories!: number;

  @ApiProperty({ example: 137739 })
  recipeId!: number;

  @ApiProperty()
  recipeName!: string;

  @ApiProperty({ nullable: true, type: String })
  category!: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Calories as eaten: caloriesPerServing x servings (day totals add these).',
  })
  calories!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'One Food.com serving.' })
  caloriesPerServing!: number | null;

  @ApiProperty({ enum: [0.5, 1, 1.5, 2], example: 1.5, description: 'Portions of the recipe (Food.com servings).' })
  servings!: number;

  @ApiProperty({ nullable: true, type: Number })
  score!: number | null;
}

export class SetServingsDto {
  @ApiProperty({ enum: [0.5, 1, 1.5, 2], example: 1.5 })
  @IsIn([0.5, 1, 1.5, 2])
  servings!: number;

  @ApiPropertyOptional({
    description: 'The dish these servings are for. 409 meal_plan_changed when the meal has another dish by now.',
  })
  @IsOptional()
  @IsInt()
  recipeId?: number;
}

export class ReplaceItemDto {
  @ApiPropertyOptional({
    description: 'The dish to swap. 409 meal_plan_changed when the meal has another dish by now.',
  })
  @IsOptional()
  @IsInt()
  recipeId?: number;
}

export class RangeGDto {
  @ApiProperty()
  min!: number;

  @ApiProperty()
  max!: number;
}

export class NutritionTargetsDto {
  @ApiProperty({ type: RangeGDto })
  proteinG!: RangeGDto;

  @ApiProperty({ required: false, description: 'Protein upper limit, g/day (35 % of energy; obese users losing weight: at most 2 g/kg adjusted body weight); absent in plans created before this field existed.' })
  proteinUpperLimitG?: number;

  @ApiProperty({ type: RangeGDto })
  fatG!: RangeGDto;

  @ApiProperty({ type: RangeGDto })
  carbohydrateG!: RangeGDto;

  @ApiProperty()
  saturatedFatMaxG!: number;

  @ApiProperty()
  sodiumMaxMg!: number;
}

export class OffTargetDto {
  @ApiProperty({ enum: ['protein', 'fat', 'carbohydrate', 'saturatedFat', 'sodium'] })
  nutrient!: 'protein' | 'fat' | 'carbohydrate' | 'saturatedFat' | 'sodium';

  @ApiProperty({ enum: ['below', 'above'] })
  direction!: 'below' | 'above';
}

export class DayNutritionDto {
  @ApiProperty({ example: 92 })
  proteinG!: number;

  @ApiProperty({ example: 60 })
  fatG!: number;

  @ApiProperty({ example: 250 })
  carbohydrateG!: number;

  @ApiProperty({ example: 18 })
  saturatedFatG!: number;

  @ApiProperty({ example: 1800 })
  sodiumMg!: number;

  @ApiProperty({ example: 19.5, description: 'Share of energy from protein (Atwater 4/9/4), %.' })
  proteinPct!: number;

  @ApiProperty({ example: 28.7 })
  fatPct!: number;

  @ApiProperty({ example: 51.8 })
  carbohydratePct!: number;

  @ApiProperty({
    nullable: true,
    type: Boolean,
    description:
      'All macro ranges and limits met; null when the plan has no targets. '
      + 'Calories are not part of it: see withinTolerance of the day.',
  })
  withinTargets!: boolean | null;

  @ApiProperty({
    nullable: true,
    type: [OffTargetDto],
    description:
      'The nutrients that make withinTargets false; null when the plan has no targets. Checked on unrounded '
      + 'amounts. Protein is above only past proteinUpperLimitG (or the recommended maximum if that is higher).',
  })
  offTargets!: OffTargetDto[] | null;
}

export class MealPlanDayDto {
  @ApiProperty({ example: 0 })
  dayIndex!: number;

  @ApiProperty({ format: 'date' })
  date!: string;

  @ApiProperty({ example: 2000 })
  targetCalories!: number;

  @ApiProperty({ example: 1965 })
  totalCalories!: number;

  @ApiProperty({ example: -1.8, description: '(total - target) / target, in percent.' })
  deviationPct!: number;

  @ApiProperty({ description: 'True when |deviation| <= 5 % (checked when read, so also for plans made with the earlier 10 %).' })
  withinTolerance!: boolean;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Estimated from Food.com protein PDV (reference 50 g); null when data is missing.',
  })
  estimatedProteinG!: number | null;

  @ApiProperty({
    nullable: true,
    type: DayNutritionDto,
    description: 'Estimated from Food.com %DV; null when a recipe lacks nutrition data.',
  })
  nutrition!: DayNutritionDto | null;

  @ApiProperty({ type: [MealPlanItemDto] })
  items!: MealPlanItemDto[];
}

export class MealPlanDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'date' })
  startDate!: string;

  @ApiProperty()
  days!: number;

  @ApiProperty()
  mealsPerDay!: number;

  @ApiProperty()
  targetDailyCalories!: number;

  @ApiProperty({ example: 'maintain' })
  goal!: string;

  @ApiProperty({ example: 'slot-greedy+liked+macro' })
  strategy!: string;

  @ApiProperty({
    nullable: true,
    type: NutritionTargetsDto,
    description: 'Daily targets from the health profile; null for custom-calorie plans.',
  })
  nutritionTargets!: NutritionTargetsDto | null;

  @ApiProperty({
    description: 'False for plans made before their food restrictions were saved: '
      + 'their dishes cannot be swapped (409 meal_plan_filters_missing).',
  })
  swapAvailable!: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: [MealPlanDayDto] })
  dayPlans!: MealPlanDayDto[];

  @ApiProperty({ type: [String], description: 'Disclaimers in English (API readers).' })
  notes!: string[];

  @ApiProperty({
    type: [String],
    description: 'Stable keys of the same notes, same order, so clients can show their own language.',
    example: ['calorie_source', 'macro_estimate', 'dietary_flags_screening', 'not_medical_advice'],
  })
  noteCodes!: string[];
}

export class MealPlanPhotoDto {
  @ApiProperty({ example: 137739 })
  recipeId!: number;

  @ApiProperty({ nullable: true, type: String, description: 'Food.com photo of this recipe.' })
  imageUrl!: string | null;

  @ApiProperty({
    nullable: true,
    type: RecipeIllustrationDto,
    description: 'Stand-in photo, only without imageUrl. It does not show this recipe, so clients must label it.',
  })
  illustration!: RecipeIllustrationDto | null;
}

export class CuisineDishesDto {
  @ApiProperty({ example: 'vietnamese', description: 'As in the profile.' })
  cuisine!: string;

  @ApiProperty({ description: 'Dishes of this cuisine. A dish may belong to several cuisines.' })
  dishes!: number;
}

export class SlotCuisineMatchDto {
  @ApiProperty({ example: 'breakfast' })
  slot!: string;

  @ApiProperty({ description: 'Dishes the recommendation service knows.' })
  dishes!: number;

  @ApiProperty({ description: 'How many of them belong to at least one of the cuisines.' })
  matching!: number;
}

export class CuisineMatchesDto {
  @ApiProperty({ type: [CuisineDishesDto] })
  cuisines!: CuisineDishesDto[];

  @ApiProperty({ type: [SlotCuisineMatchDto] })
  slots!: SlotCuisineMatchDto[];
}

export class MealPlanPhotosDto {
  @ApiProperty({
    nullable: true,
    type: CuisineMatchesDto,
    description: 'How the dishes match the favourite cuisines the plan was made with; null without any.',
  })
  cuisineMatches!: CuisineMatchesDto | null;

  @ApiProperty({
    type: [MealPlanPhotoDto],
    description: 'One entry per different dish; dishes the recommendation service does not know are left out.',
  })
  items!: MealPlanPhotoDto[];
}

export class MealPlanSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'date' })
  startDate!: string;

  @ApiProperty()
  days!: number;

  @ApiProperty()
  mealsPerDay!: number;

  @ApiProperty()
  targetDailyCalories!: number;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class MealPlanListDto {
  @ApiProperty({ type: [MealPlanSummaryDto] })
  items!: MealPlanSummaryDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 20 })
  limit!: number;

  @ApiProperty({ description: 'All plans of the caller, on every page.' })
  total!: number;
}

export class ListMealPlansQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 10000, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
