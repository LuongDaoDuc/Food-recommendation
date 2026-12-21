import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsTimeZone, IsUUID,
  Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { HealthInputDto } from '../../nutrition/dto/health-input.dto';
import { PreferencesDto } from '../../profiles/dto/user-profile.dto';
import { RecipeIllustrationDto } from '../../recipes/dto/recipe.dto';
import { ADJUSTABLE_SERVING_OPTIONS } from '../meal-planner';
import { HEALTH_CONDITIONS, HealthCondition } from '../../nutrition/health-conditions';
import { POTASSIUM_STATUSES, PotassiumStatus } from '../potassium-limit';
import { BLOOD_TYPES, BloodType } from '../blood-type-foods';
import { YEAR_MAX_PLAN_DAYS } from '../../subscriptions/subscriptions';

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

  @ApiPropertyOptional({
    minimum: 1,
    maximum: YEAR_MAX_PLAN_DAYS,
    description: 'Free accounts: 1-7, Premium: 1-14, 12-month plan: 1-28 (plan_too_long above the tier), default 7. '
      + 'Guests: 1-3, default 3 (guest_plan_too_long above 3).',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(YEAR_MAX_PLAN_DAYS)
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

/** Ch.108: one dish as eaten (servings included), so an exported plan can be read without the web. */
export class ItemNutritionDto {
  @ApiProperty({ example: 21.5 }) proteinG!: number;
  @ApiProperty({ example: 12.3 }) fatG!: number;
  @ApiProperty({ example: 4.1 }) saturatedFatG!: number;
  @ApiProperty({ example: 48.2 }) carbohydrateG!: number;
  @ApiProperty({ example: 610 }) sodiumMg!: number;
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

  @ApiProperty({
    enum: ADJUSTABLE_SERVING_OPTIONS,
    example: 1.5,
    description: 'Portions of the recipe (Food.com servings). New plans use 0.5-2 in half steps; quarter steps come '
      + 'from a change by the user (ch.94).',
  })
  servings!: number;

  @ApiProperty({
    enum: ADJUSTABLE_SERVING_OPTIONS,
    example: 1.5,
    description: 'Servings the planner chose when the plan was made or the dish was swapped (ch.108); a change of '
      + 'servings keeps it. Plans made before ch.108 report their current servings.',
  })
  suggestedServings!: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 3.2,
    description: 'Fibre as eaten, g (published grams x servings; ch.98). Null for plans made before ch.98 or '
      + 'recipes without published grams.',
  })
  fiberG!: number | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 12.5,
    description: 'Total sugar as eaten, g (published grams x servings; ch.98). Null as for fiberG.',
  })
  sugarG!: number | null;

  @ApiProperty({
    nullable: true,
    type: ItemNutritionDto,
    description: 'Protein, fat, saturated fat, carbohydrate (g) and sodium (mg) as eaten, from Food.com %DV x servings '
      + '(ch.108); rounded to 0.1. Null when the recipe lacks one of them. Day totals are summed before rounding.',
  })
  nutrition!: ItemNutritionDto | null;

  @ApiProperty({ nullable: true, type: Number })
  score!: number | null;

  @ApiProperty({
    description: 'Ch.131: an administrator hid this recipe after a report. The saved plan keeps it; swapping is offered.',
  })
  hiddenByAdmin!: boolean;
}

export class SetServingsDto {
  @ApiProperty({ enum: ADJUSTABLE_SERVING_OPTIONS, example: 1.5 })
  @IsIn([...ADJUSTABLE_SERVING_OPTIONS])
  servings!: number;

  @ApiPropertyOptional({
    default: false,
    description:
      'Also change the portions of the other dishes of the same day (0.25 steps) so the day comes back to its calorie '
      + 'and nutrition targets (ch.94). The dish set here keeps these servings.',
  })
  @IsOptional()
  @IsBoolean()
  adjustOthers?: boolean;

  @ApiPropertyOptional({
    description: 'The dish these servings are for. 409 meal_plan_changed when the meal has another dish by now.',
  })
  @IsOptional()
  @IsInt()
  recipeId?: number;
}

/** Ch.121: the dish whose alternatives are asked for (optional, as on replace). */
export class ItemChoicesQueryDto {
  @ApiPropertyOptional({ description: 'The dish on screen. 409 meal_plan_changed when the meal has another dish by now.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  recipeId?: number;
}

export class MealPlanItemChoiceDto {
  @ApiProperty({ example: 137739 })
  recipeId!: number;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true, type: String })
  category!: string | null;

  @ApiProperty({ nullable: true, type: Number })
  minutes!: number | null;

  @ApiProperty({ type: [String], description: 'Cuisines of the dish (as in the profile).' })
  cuisines!: string[];

  @ApiProperty({ nullable: true, type: Number })
  caloriesPerServing!: number | null;

  @ApiProperty({ example: 1, description: 'Servings the dish would get (0.5-2), as Swap dish would give it.' })
  servings!: number;

  @ApiProperty({ nullable: true, type: Number, description: 'caloriesPerServing x servings.' })
  calories!: number | null;

  @ApiProperty({ nullable: true, type: String })
  imageUrl!: string | null;

  @ApiProperty({
    nullable: true,
    type: RecipeIllustrationDto,
    description: 'Stand-in photo, only without imageUrl. It does not show this recipe, so clients must label it.',
  })
  illustration!: RecipeIllustrationDto | null;
}

export class MealPlanItemChoicesDto {
  @ApiProperty()
  itemId!: string;

  @ApiProperty({ description: 'The dish the meal has now.' })
  recipeId!: number;

  @ApiProperty({
    description: 'Whether the day meets every target now. If so, every listed dish keeps it so; '
      + 'if not, no listed dish takes it further from its targets.',
  })
  dayOnTarget!: boolean;

  @ApiProperty({
    type: [MealPlanItemChoiceDto],
    description: 'At most 10 dishes that respect the plan\'s food restrictions, dishes of the favourite cuisines '
      + 'first. Empty when no dish keeps the day on target.',
  })
  choices!: MealPlanItemChoiceDto[];
}

export class ReplaceItemDto {
  @ApiPropertyOptional({
    description: 'The dish to swap. 409 meal_plan_changed when the meal has another dish by now.',
  })
  @IsOptional()
  @IsInt()
  recipeId?: number;

  @ApiPropertyOptional({
    description: 'Ch.121: the dish picked from GET .../choices. Without it the best dish is chosen (Swap dish). '
      + 'Checked again: 409 dish_choice_unavailable when it no longer keeps the day on target.',
  })
  @IsOptional()
  @IsInt()
  chosenRecipeId?: number;
}

/** ch.114: the side food the person wants to swap, as shown (dayIndex + key). */
export class ReplaceSideFoodDto {
  @ApiProperty({ example: 0, description: 'dayIndex of the day (0 = first day).' })
  @IsInt()
  @Min(0)
  @Max(YEAR_MAX_PLAN_DAYS - 1)
  dayIndex!: number;

  @ApiProperty({
    example: 'greek_yogurt',
    description: 'key of the side food on screen. 409 meal_plan_changed when the day no longer has it.',
  })
  @Matches(/^[a-z0-9_]{1,64}$/)
  key!: string;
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

  @ApiProperty({
    required: false,
    description: 'Fibre minimum, g/day (14 g per 1,000 kcal of the calorie target, ch.99). Absent in plans made '
      + 'before it, unless every dish has published fibre (plans of ch.98).',
  })
  fiberMinG?: number;
}

export class OffTargetDto {
  @ApiProperty({ enum: ['protein', 'fat', 'carbohydrate', 'saturatedFat', 'sodium', 'fiber'] })
  nutrient!: 'protein' | 'fat' | 'carbohydrate' | 'saturatedFat' | 'sodium' | 'fiber';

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

/**
 * Fibre and sugar of the day (ch.98). Sugar is advice only. Fibre is also a plan target since ch.99
 * (nutritionTargets.fiberMinG, offTargets); more_fiber uses the same minimum.
 */
export class DayFiberSugarDto {
  @ApiProperty({ nullable: true, type: Number, example: 24, description: 'Fibre as eaten, g; null when a dish has no value.' })
  fiberG!: number | null;

  @ApiProperty({ nullable: true, type: Number, example: 48, description: 'Total sugar as eaten, g; null when a dish has no value.' })
  sugarG!: number | null;

  @ApiProperty({ nullable: true, type: Number, example: 9.6, description: 'Share of the day\'s calories from sugar, percent.' })
  sugarPct!: number | null;

  @ApiProperty({ example: 28, description: 'Fibre at least, g: 14 g per 1,000 kcal of the daily target (IOM 2005).' })
  fiberMinG!: number;

  @ApiProperty({
    example: 50,
    description: 'Sugar below, g: 10 % of the daily target (WHO, free sugars). The data has total sugar, so the '
      + 'comparison is stricter than the advice.',
  })
  sugarMaxG!: number;

  @ApiProperty({
    enum: ['more_fiber', 'less_sugar'],
    isArray: true,
    description: 'Advice for the known amounts (from unrounded values).',
  })
  advice!: Array<'more_fiber' | 'less_sugar'>;
}

/** ch.111: another food giving about as much of what a side food adds; shown only, not in the totals. */
/** ch.112: the day's other side food, with the portions to eat when the alternative is taken. */
export class SideFoodAdjustmentDto {
  @ApiProperty({ example: 'almonds' }) key!: string;
  @ApiProperty({ example: 'Almonds' }) name!: string;
  @ApiProperty({ example: '1 oz (23 almonds)', description: 'One USDA portion.' }) portion!: string;
  @ApiProperty({ example: 2, description: 'New number of portions (more than in the plan), up to 3.' }) portions!: number;
  @ApiProperty({ example: 56.7 }) grams!: number;
  @ApiProperty({ example: 328 }) calories!: number;
}

export class SideFoodAlternativeDto {
  @ApiProperty({ example: 'soymilk' }) key!: string;
  @ApiProperty({ example: 172456 }) fdcId!: number;
  @ApiProperty({ example: 'Soy milk, calcium and vitamin D added' }) name!: string;
  @ApiProperty({ example: '1 cup', description: 'One USDA portion.' }) portion!: string;
  @ApiProperty({ example: 1, description: 'Number of portions: 0.5 to 3 in steps of 0.5.' }) portions!: number;
  @ApiProperty({ example: 243 }) grams!: number;
  @ApiProperty({ example: 104 }) calories!: number;
  @ApiProperty({
    type: SideFoodAdjustmentDto,
    required: false,
    description: 'ch.112: present when this alternative also needs more portions of the other side food of the day.',
  })
  adjust?: SideFoodAdjustmentDto;
}

/** ch.111: a side food of the day (USDA FoodData Central SR Legacy), amounts for the portions eaten. */
export class SideFoodDto {
  @ApiProperty({ example: 'greek_yogurt' })
  key!: string;

  @ApiProperty({ example: 170894, description: 'USDA FoodData Central id (SR Legacy).' })
  fdcId!: number;

  @ApiProperty({ example: 'Plain nonfat Greek yogurt' })
  name!: string;

  @ApiProperty({ example: '1 container (170 g)', description: 'One USDA portion.' })
  portion!: string;

  @ApiProperty({ example: 1, description: 'Number of portions: 0.5, 1, 1.5 or 2.' })
  portions!: number;

  @ApiProperty({ example: 170 })
  grams!: number;

  @ApiProperty({ example: 100 })
  calories!: number;

  @ApiProperty() proteinG!: number;
  @ApiProperty() fatG!: number;
  @ApiProperty() carbohydrateG!: number;
  @ApiProperty() saturatedFatG!: number;
  @ApiProperty() sodiumMg!: number;
  @ApiProperty({ nullable: true, type: Number }) fiberG!: number | null;
  @ApiProperty({ nullable: true, type: Number }) sugarG!: number | null;

  @ApiProperty({
    type: [SideFoodAlternativeDto],
    description:
      'Up to 2 foods to eat instead, giving about as much of the vitamins and minerals this one adds ' +
      'and keeping the day within its targets; not counted in the totals. Empty when none qualifies.',
  })
  alternatives!: SideFoodAlternativeDto[];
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

  @ApiProperty({ type: DayFiberSugarDto, description: 'Fibre and sugar (ch.98); sugar is advice only, fibre is also a target (ch.99).' })
  fiberSugar!: DayFiberSugarDto;

  @ApiProperty({ type: [MealPlanItemDto] })
  items!: MealPlanItemDto[];

  @ApiProperty({
    type: [SideFoodDto],
    description: 'Side foods (ch.111), counted in the totals above; empty for plans made before them.',
  })
  sideFoods!: SideFoodDto[];
}

export class MealPlanDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true, type: String, description: 'Ch.124: given by the account; null = none.' })
  name!: string | null;

  @ApiProperty({ nullable: true, type: String })
  note!: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 0.1,
    description: 'Share of the daily calories kept for side foods (ch.111); null when the plan has none.',
  })
  sideFoodShare!: number | null;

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

  @ApiProperty({
    enum: HEALTH_CONDITIONS, isArray: true,
    description: 'Ch.122: the health conditions the plan was made for (its nutritionTargets follow them).',
  })
  healthConditions!: HealthCondition[];

  @ApiProperty({ type: 'integer', nullable: true, description: 'Ch.129: the daily potassium limit (mg) the plan was made for, given by a doctor; null = none.' })
  potassiumLimitMg!: number | null;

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

export class PlanDayPotassiumDto {
  @ApiProperty({ example: 2000 })
  limitMg!: number;

  @ApiProperty({ example: 1840, description: 'Dishes with an estimate and side foods; a lower bound when dishesWithoutFigure > 0.' })
  mg!: number;

  @ApiProperty()
  dishesWithoutFigure!: number;

  @ApiProperty({ enum: POTASSIUM_STATUSES, description: 'unknown = the known part fits, but a dish has no figure.' })
  status!: PotassiumStatus;
}

export class PlanDayMicronutrientsDto {
  @ApiProperty()
  dayIndex!: number;

  @ApiProperty({ description: 'Dishes of the day the recommendation service knows.' })
  dishes!: number;

  @ApiProperty({ description: 'How many of them have a trusted USDA estimate of vitamins and minerals (ch.101).' })
  dishesWithEstimate!: number;

  @ApiProperty({ description: 'Side foods of the day (ch.111); their USDA amounts are included below.' })
  sideFoods!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { vitaminC: 41.2, iron: 6.3 },
    description:
      'Sum over the dishes with an estimate (times their servings) and the side foods, in the units of ' +
      'micronutrientTargets (12 nutrients, no sodium). Dishes without an estimate add nothing, so this is ' +
      'a lower bound for the day, never a full count.',
  })
  estimatedFromDishesWithEstimate!: Record<string, number>;

  @ApiProperty({ type: PlanDayPotassiumDto, nullable: true, description: "Ch.129: the day against the doctor's potassium limit; null without one." })
  potassium!: PlanDayPotassiumDto | null;
}

/** ch.112: a day's need of one vitamin or mineral, as the plan was made for (sex and age, DRI). */
export class MicronutrientNeedDto {
  @ApiProperty({ example: 'vitaminD' })
  nutrient!: string;

  @ApiProperty({ example: 15, description: 'RDA, or AI (potassium), in the units of micronutrientTargets.' })
  need!: number;

  @ApiProperty({ enum: ['rda', 'ai'] })
  kind!: 'rda' | 'ai';

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 100,
    description:
      'Tolerable upper intake level, only when it applies to the total intake from food; null otherwise ' +
      '(vitamin A: preformed only; vitamin E and folate: synthetic only; magnesium: supplements only; none set).',
  })
  upperLimit!: number | null;

  @ApiProperty({
    nullable: true,
    enum: ['total', 'preformed_only', 'synthetic_only', 'supplements_only'],
    description:
      'ch.114: what scopedUpperLimit covers: total intake; preformed vitamin A (retinol) only; synthetic forms ' +
      '(supplements, fortified foods) only; supplements only. Null when no upper limit is set (vitamin B12, potassium).',
  })
  upperLimitScope!: 'total' | 'preformed_only' | 'synthetic_only' | 'supplements_only' | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 3000,
    description:
      'ch.114: the DRI upper limit whatever its scope, to be shown with upperLimitScope. Only upperLimit may be ' +
      'compared with the day\'s amounts.',
  })
  scopedUpperLimit!: number | null;
}

export class BloodTypeDishDto {
  @ApiProperty()
  recipeId!: number;

  @ApiProperty({ type: [String], example: ['Broccoli', 'Tofu'] })
  recommended!: string[];

  @ApiProperty({ type: [String], example: ['Potatoes'] })
  avoid!: string[];
}

/** ch.122: foods of the "blood type diet" list in the dishes. There is no scientific evidence for these diets. */
export class BloodTypeFoodsDto {
  @ApiProperty({ enum: BLOOD_TYPES })
  bloodType!: BloodType;

  @ApiProperty({ type: [BloodTypeDishDto] })
  items!: BloodTypeDishDto[];
}

/** ch.127: foods in one dish that the sources of a chosen condition say to limit. */
export class LimitedFoodsDto {
  @ApiProperty()
  recipeId!: number;

  @ApiProperty({ enum: HEALTH_CONDITIONS, example: 'gout' })
  condition!: HealthCondition;

  @ApiProperty({ type: [String], example: ['Beef', 'Alcohol'] })
  foods!: string[];
}

export class MealPlanPhotosDto {
  @ApiProperty({
    nullable: true,
    type: [LimitedFoodsDto],
    description: 'ch.127: dishes with a food to limit (gout, fatty_liver), found by ingredient names; null when the plan has neither condition.',
  })
  limitedFoods!: LimitedFoodsDto[] | null;

  @ApiProperty({
    nullable: true,
    type: BloodTypeFoodsDto,
    description: 'ch.122: listed foods found among the ingredient names; null when the plan was made without a blood type.',
  })
  bloodTypeFoods!: BloodTypeFoodsDto | null;

  @ApiProperty({
    nullable: true,
    type: [MicronutrientNeedDto],
    description:
      'ch.112: the needs the plan was made for (stored with its side foods, ch.111); null for older plans and ' +
      'plans without side foods. Compare with micronutrients[].estimatedFromDishesWithEstimate, a lower bound.',
  })
  micronutrientNeeds!: MicronutrientNeedDto[] | null;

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

  @ApiProperty({
    type: [PlanDayMicronutrientsDto],
    description: 'ch.102: per day, how many dishes have estimated vitamins and minerals, and their sum.',
  })
  micronutrients!: PlanDayMicronutrientsDto[];
}

export class MealPlanSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true, type: String })
  name!: string | null;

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

/** Text without surrounding spaces; nothing left = null (removes the name or note). */
const trimmedOrNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

/** Ch.124: PATCH /meal-plans/:id. */
export class DescribeMealPlanDto {
  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 80, description: 'null or empty removes it.' })
  @Transform(trimmedOrNull)
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 1000, description: 'null or empty removes it.' })
  @Transform(trimmedOrNull)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

/** Ch.125: POST /meal-plans/:id/rebuild. */
export class RebuildMealPlanDto {
  @ApiProperty({ type: [String], format: 'uuid', description: 'Items that stay as they are (dish and servings).' })
  @IsArray()
  @ArrayMaxSize(42)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  keepItemIds!: string[];

  @ApiPropertyOptional({ minimum: 0, maximum: YEAR_MAX_PLAN_DAYS - 1, description: 'Only this day; without it, the whole plan.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(YEAR_MAX_PLAN_DAYS - 1)
  dayIndex?: number;
}

export class RebuiltMealPlanDto {
  @ApiProperty({ type: MealPlanDto }) plan!: MealPlanDto;
  @ApiProperty({ type: [Number] }) changedDays!: number[];
  @ApiProperty({
    type: [Number],
    description: 'Days left as they were: no other dishes around the kept ones meet the targets.',
  })
  unchangedDays!: number[];
}

/** Ch.125: POST /meal-plans/:id/reuse. */
export class ReuseMealPlanDto {
  @ApiPropertyOptional({ format: 'date', description: 'First day of the new plan. Defaults to today in timeZone.' })
  @IsOptional()
  @IsDateString({ strict: true })
  startDate?: string;

  @ApiPropertyOptional({ example: 'Asia/Ho_Chi_Minh' })
  @IsOptional()
  @IsTimeZone()
  timeZone?: string;
}

export class ReplacedDishDto {
  @ApiProperty() dayIndex!: number;
  @ApiProperty() slot!: string;
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty({
    enum: ['restrictions', 'blocked', 'condition', 'unavailable', 'targets', 'hidden'],
    description: 'restrictions: diet, excluded ingredients or cooking time of now; blocked: not suggested or rated '
      + '1-2 stars; unavailable: no longer in the catalogue; targets: its day could not meet today\'s targets with it.',
  })
  reason!: 'restrictions' | 'blocked' | 'condition' | 'unavailable' | 'targets' | 'hidden';
}

export class ReusedMealPlanDto {
  @ApiProperty({ type: MealPlanDto }) plan!: MealPlanDto;
  @ApiProperty() keptDishes!: number;
  @ApiProperty({ description: 'Kept dishes with other servings than before.' }) servingsChanged!: number;
  @ApiProperty({ type: [ReplacedDishDto] }) replaced!: ReplacedDishDto[];
}

export const PLACEMENT_REFUSALS = ['in_plan', 'blocked', 'hidden', 'no_calories', 'not_a_meal', 'restrictions'] as const;
export type PlacementRefusal = (typeof PLACEMENT_REFUSALS)[number];

/** Ch.125: GET /meal-plans/:id/places. */
export class RecipePlacesQueryDto {
  @ApiProperty({ example: 137739 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  recipeId!: number;
}

export class RecipePlaceDto {
  @ApiProperty({ format: 'uuid' }) itemId!: string;
  @ApiProperty() dayIndex!: number;
  @ApiProperty() slot!: string;
  @ApiProperty({ description: 'The dish the meal has now.' }) recipeId!: number;
  @ApiProperty() recipeName!: string;
  @ApiProperty({ description: 'The day stays on its targets (or gets no further from them if it misses some now).' })
  fits!: boolean;
  @ApiProperty({ description: 'Servings the recipe would get; without a fit, the closest try.' }) servings!: number;
  @ApiProperty({ description: 'Calories of the day with the recipe.' }) dayCalories!: number;
  @ApiProperty({ description: 'dayCalories is outside ±5 % of the target.' }) caloriesOff!: boolean;
  @ApiProperty({ type: [OffTargetDto] }) offTargets!: OffTargetDto[];
}

export class RecipePlacesDto {
  @ApiProperty() recipeId!: number;
  @ApiProperty({
    enum: PLACEMENT_REFUSALS, nullable: true,
    description: 'Why the recipe cannot be anywhere in the plan; null = see places.',
  })
  refusal!: PlacementRefusal | null;
  @ApiProperty({ type: [RecipePlaceDto] }) places!: RecipePlaceDto[];
}

/** Ch.125: POST /meal-plans/:id/items/:itemId/place. */
export class PlaceRecipeDto {
  @ApiProperty({ description: 'The dish the meal has now. 409 meal_plan_changed when it has another one.' })
  @IsInt()
  recipeId!: number;

  @ApiProperty({ description: 'The recipe that takes its place.' })
  @IsInt()
  @Min(1)
  newRecipeId!: number;
}
