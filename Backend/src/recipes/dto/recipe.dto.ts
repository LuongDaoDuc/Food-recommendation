import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class RecipeIllustrationDto {
  @ApiProperty({ description: 'https://img.sndimg.com/... or a path on this site (/dish-photos/...).' })
  url!: string;

  @ApiProperty({
    enum: ['same_name', 'similar_name', 'dish_type'],
    description:
      'same_name = Food.com photo of another recipe with the same name; similar_name = Food.com photo of the ' +
      'recipe with the most similar name; dish_type = openly licensed photo ' +
      '(Wikimedia Commons or Flickr) of this kind of dish or of the recipe category (cropped and resized).',
  })
  kind!: 'same_name' | 'similar_name' | 'dish_type';

  @ApiProperty({ nullable: true, type: String, description: 'Name of the other recipe, or title of the Commons file.' })
  title!: string | null;

  @ApiProperty({ nullable: true, type: String })
  author!: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'CC BY-SA 4.0' })
  license!: string | null;

  @ApiProperty({ nullable: true, type: String })
  licenseUrl!: string | null;

  @ApiProperty({ nullable: true, type: String, description: '/recipes/<id> for same_name and similar_name, the Commons or Flickr page for dish_type.' })
  pageUrl!: string | null;
}

export class RecipeSummaryDto {
  @ApiProperty({ example: 137739 })
  id!: number;

  @ApiProperty({ example: 'arriba baked winter squash mexican style' })
  name!: string;

  @ApiProperty({ nullable: true, type: Number, example: 55 })
  minutes!: number | null;

  @ApiProperty({ nullable: true, type: String, example: 'side_dish' })
  category!: string | null;

  @ApiProperty({ nullable: true, type: Number, example: 51.5 })
  calories!: number | null;

  @ApiProperty({
    description:
      'Nutrition as % daily value (PDV): whole numbers published by Food.com for foodcom_raw; for foodcom_kaggle, ' +
      'unrounded grams / reference * 100 (US FDA pre-2016; sugar 25.28 g, not an FDA value). Round for display.',
    type: 'object',
    additionalProperties: { type: 'number', nullable: true },
  })
  nutritionPdv!: Record<string, number | null>;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    example: 4,
    description: 'Servings published by Food.com (values above 100 are treated as missing).',
  })
  servings?: number | null;

  @ApiPropertyOptional({ nullable: true, type: String, description: 'First Food.com image URL (https only).' })
  imageUrl?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: RecipeIllustrationDto,
    description: 'Stand-in photo, only without imageUrl. It does not show this recipe, so clients must label it.',
  })
  illustration?: RecipeIllustrationDto | null;

  @ApiProperty({
    description: 'Dietary flags derived from recipe tags; not an allergen guarantee.',
    type: 'object',
    additionalProperties: { type: 'boolean' },
  })
  dietary!: Record<string, boolean>;

  @ApiProperty({ type: [String] })
  ingredients!: string[];

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ example: 42 })
  ratingsCount!: number;

  @ApiPropertyOptional({
    enum: ['foodcom_raw', 'foodcom_kaggle'],
    description:
      'foodcom_raw = RAW_recipes.csv (tags, ratings used by the models); foodcom_kaggle = only in the Kaggle ' +
      'export: meal category predicted by a classifier, no dietary flags (all false), ratingsCount = Kaggle ReviewCount.',
  })
  catalogue?: 'foodcom_raw' | 'foodcom_kaggle';

  @ApiPropertyOptional({
    example: 0,
    description:
      'Ingredient lines whose names the Kaggle export lost (RecipeIngredientQuantities entries minus ' +
      'RecipeIngredientParts); 0 for RAW recipes and when the full list is known from another dataset and passed ' +
      'every check. Recipes with lost lines are left out of results that ' +
      'use excludedIngredients, because the lost names may be the excluded ingredient.',
  })
  missingIngredientLines?: number;

  @ApiPropertyOptional({ description: 'Ranking score; comparable only within one response.' })
  score?: number;
}

export class RecipeNutritionDto {
  @ApiProperty({
    enum: ['foodcom_grams', 'pdv_estimate'],
    description:
      'foodcom_grams = per-serving amounts published by Food.com (Kaggle "Food.com - Recipes and Reviews"); ' +
      'pdv_estimate = converted from %DV with US FDA pre-2016 Daily Values.',
  })
  source!: 'foodcom_grams' | 'pdv_estimate';

  @ApiProperty({ example: 45.5 })
  proteinG!: number;

  @ApiProperty({ example: 34.5 })
  fatG!: number;

  @ApiProperty({ example: 48 })
  carbohydrateG!: number;

  @ApiProperty({ example: 15 })
  saturatedFatG!: number;

  @ApiProperty({ example: 912 })
  sodiumMg!: number;

  @ApiProperty({ nullable: true, type: Number, description: 'Only with source foodcom_grams.' })
  fiberG!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'Only with source foodcom_grams.' })
  sugarG!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'Only with source foodcom_grams.' })
  cholesterolMg!: number | null;
}

export class EstimatedMicronutrientAmountsDto {
  @ApiProperty({ nullable: true, type: Number, description: 'µg retinol activity equivalents per serving.' })
  vitaminA!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  vitaminC!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'µg per serving.' })
  vitaminD!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg alpha-tocopherol per serving.' })
  vitaminE!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  vitaminB6!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'µg dietary folate equivalents per serving.' })
  folate!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'µg per serving.' })
  vitaminB12!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  calcium!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  iron!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  magnesium!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  zinc!: number | null;

  @ApiProperty({ nullable: true, type: Number, description: 'mg per serving.' })
  potassium!: number | null;
}

export class EstimatedMicronutrientsDto {
  @ApiProperty({ enum: ['usda_fdc_estimate'] })
  source!: 'usda_fdc_estimate';

  @ApiProperty({ type: EstimatedMicronutrientAmountsDto })
  perServing!: EstimatedMicronutrientAmountsDto;
}

export class RecipeDetailDto extends RecipeSummaryDto {
  @ApiProperty({
    description: 'Ch.131: an administrator hid this recipe after a report: it is not in search, recommendations or new plans. '
      + 'The page still opens, for saved plans that hold it.',
  })
  hiddenByAdmin!: boolean;

  @ApiProperty()
  description!: string;

  @ApiProperty({ type: [String] })
  steps!: string[];

  @ApiProperty({ nullable: true, type: String, example: '1 loaf', description: 'Food.com yield text.' })
  yieldText!: string | null;

  @ApiProperty({
    nullable: true,
    type: [String],
    example: ['4 cups water', '1 teaspoon salt'],
    description:
      'Ingredient lines with amounts and units for the whole recipe (see servings), worded as in the dataset ' +
      '"Food.com Recipes with Search Terms and Tags"; null when they could not be matched to this recipe.',
  })
  ingredientLines!: string[] | null;

  @ApiProperty({
    description:
      'A line offers a choice ("butter or margarine"). The dataset can leave out further options, so the lines ' +
      'may not name every possible ingredient.',
  })
  ingredientLinesMayOmitChoices!: boolean;

  @ApiProperty({
    type: [String],
    description: 'Names in ingredients that no line has; only filled when ingredientLinesMayOmitChoices is true.',
  })
  otherIngredientNames!: string[];

  @ApiProperty({
    type: RecipeNutritionDto,
    nullable: true,
    description:
      'Nutrition as published by Food.com (see source). Without published grams it is estimated from ' +
      'nutritionPdv with the US FDA pre-2016 Daily Values (protein 50 g, fat 65 g, carbohydrate 300 g, ' +
      'saturated fat 20 g, sodium 2400 mg); null when a value is missing. ' +
      'There is no nutrition per ingredient.',
  })
  nutrition!: RecipeNutritionDto | null;

  @ApiProperty({
    type: EstimatedMicronutrientsDto,
    nullable: true,
    description:
      'ESTIMATED vitamins and minerals per serving (chapter 101): ingredient lines matched to USDA FoodData ' +
      'Central (SR Legacy, FNDDS), amounts fitted so that 9 nutrients Food.com publishes agree within 15 %, ' +
      'with USDA cooking retention factors. Only for recipes that passed this check; null otherwise. ' +
      'A nutrient is null when the matched foods do not give it. Sodium is in nutrition (published by Food.com).',
  })
  estimatedMicronutrients!: EstimatedMicronutrientsDto | null;
}

export class RecipeListDto {
  @ApiProperty({ type: [RecipeSummaryDto] })
  items!: RecipeSummaryDto[];
}

export class RecipeSearchDto extends RecipeListDto {
  @ApiProperty({ example: 4120, description: 'Number of recipes whose name holds every word of q as a whole word (any order).' })
  total!: number;

  @ApiProperty({ example: 0 })
  offset!: number;

  @ApiProperty({ example: 20 })
  limit!: number;
}

export class SearchRecipesQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 80, example: 'chicken' })
  @IsString()
  @Length(2, 80)
  q!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10000, default: 0, description: 'Number of matches to skip (paging).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  offset?: number;
}

/** Ch.126: ?ingredients=egg,rice (or repeated); spaces around a name and empty names are dropped. */
const ingredientList = ({ value }: { value: unknown }) => {
  const parts: unknown[] = Array.isArray(value) ? value : [value];
  if (parts.some((part) => typeof part !== 'string')) return value;
  const names = (parts as string[]).flatMap((part) => part.split(',')).map((name) => name.trim().toLowerCase());
  return [...new Set(names.filter((name) => name !== ''))];
};

export class RecipesByIngredientsQueryDto {
  @ApiProperty({ example: 'egg,rice,tomato', description: '1-15 ingredient names in English, separated by commas.' })
  @Transform(ingredientList)
  @ArrayMinSize(1)
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @Length(2, 60, { each: true })
  ingredients!: string[];

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  offset?: number;
}

export class PantryRecipeDto extends RecipeSummaryDto {
  @ApiProperty({ example: 3, description: 'How many of the given ingredients the recipe uses.' })
  matchedTerms!: number;

  @ApiProperty({ type: [String], example: ['eggs', 'long-grain rice'] })
  atHand!: string[];

  @ApiProperty({ type: [String], example: ['sesame oil'], description: 'The rest, without water, salt and pepper.' })
  toBuy!: string[];

  @ApiProperty({ example: 0, description: 'Further ingredients whose names the source lost.' })
  unlistedIngredients!: number;
}

export class RecipesByIngredientsDto {
  @ApiProperty({ type: [PantryRecipeDto], description: 'Most given ingredients first, then fewest others.' })
  items!: PantryRecipeDto[];

  @ApiProperty({ description: 'Recipes with at least one of the ingredients.' })
  total!: number;

  @ApiProperty({ description: 'Recipes with all of them.' })
  withAll!: number;

  @ApiProperty({ type: [String], description: 'Given names no recipe lists.' })
  unknown!: string[];

  @ApiProperty() offset!: number;
  @ApiProperty() limit!: number;
}

export class LimitQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class RateRecipeDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;
}

export class RecipeRatingDto {
  @ApiProperty({ example: 137739 })
  recipeId!: number;

  @ApiProperty({ example: 5 })
  rating!: number;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Recipe name from the catalogue; null when the recommendation service is unavailable.',
  })
  recipeName!: string | null;

  @ApiProperty({ nullable: true, type: String })
  category!: string | null;

  @ApiProperty({ nullable: true, type: Number })
  calories!: number | null;
}

/** The current user's rating of one recipe; rating is null when not rated. */
export class MyRecipeRatingDto {
  @ApiProperty({ example: 137739 })
  recipeId!: number;

  @ApiProperty({ nullable: true, type: Number, example: 5 })
  rating!: number | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  updatedAt!: string | null;
}

export class RecipeRatingListDto {
  @ApiProperty({ type: [RecipeRatingDto] })
  items!: RecipeRatingDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 20 })
  limit!: number;

  @ApiProperty({ description: 'All ratings of the caller, on every page.' })
  total!: number;
}

export class ListRatingsQueryDto {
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
