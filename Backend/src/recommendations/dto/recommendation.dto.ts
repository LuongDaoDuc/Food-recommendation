import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { RECIPE_CATEGORIES } from '../../ml/ml.types';
import { PreferencesDto } from '../../profiles/dto/user-profile.dto';
import { RecipeSummaryDto } from '../../recipes/dto/recipe.dto';

export const RECOMMENDATION_STRATEGIES = ['hybrid', 'profile'] as const;
export type RecommendationStrategy = (typeof RECOMMENDATION_STRATEGIES)[number];

export class RecommendationQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ enum: RECIPE_CATEGORIES })
  @IsOptional()
  @IsIn(RECIPE_CATEGORIES)
  category?: string;

  @ApiPropertyOptional({
    description:
      'Rank by closeness to (daily calorie target / 3); needs a health profile (without one it is ignored and ' +
      'targetCaloriesPerMeal in the response is null). Applies to both strategies.',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  calorieAware?: boolean;
}

export class GuestRecommendationDto extends PreferencesDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 20, default: 10 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;

  @ApiPropertyOptional({ enum: RECIPE_CATEGORIES })
  @IsOptional()
  @IsIn(RECIPE_CATEGORIES)
  category?: string;

  @ApiPropertyOptional({ minimum: 100, maximum: 2500, example: 600 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(100)
  @Max(2500)
  targetCaloriesPerMeal?: number;
}

export class RecommendationListDto {
  @ApiProperty({
    enum: RECOMMENDATION_STRATEGIES,
    description:
      'hybrid = ML hybrid strategy seeded by liked recipes (default blend_rrf: reciprocal rank fusion of item-based CF, TF-IDF content similarity and popularity; see ML/API.md); profile = cold-start ranking by calorie fit, preferences and popularity.',
  })
  strategy!: RecommendationStrategy;

  @ApiProperty({ type: [RecipeSummaryDto] })
  items!: RecipeSummaryDto[];

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 633,
    description:
      'Per-meal calorie target the ranking used (kcal), or null when none was applied: not requested, or ' +
      'calorieAware=true without a health profile.',
  })
  targetCaloriesPerMeal!: number | null;
}
