import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { RecipeIllustrationDto } from './recipe.dto';

/** favourite = saved to look at again; blocked = not suggested any more. */
export const RECIPE_MARKS = ['favourite', 'blocked'] as const;
export type RecipeMarkKind = (typeof RECIPE_MARKS)[number];

export const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class MarkRecipeDto {
  @ApiProperty({ enum: RECIPE_MARKS })
  @IsIn([...RECIPE_MARKS])
  kind!: RecipeMarkKind;
}

export class SetRecipeNoteDto {
  @ApiProperty({ minLength: 1, maxLength: 1000 })
  @Transform(trimmed)
  @IsString()
  @Length(1, 1000)
  note!: string;
}

/** Ch.124: what the account did with one recipe (its rating has its own route). */
export class MyRecipeDto {
  @ApiProperty({ example: 137739 }) recipeId!: number;
  @ApiProperty({ enum: RECIPE_MARKS, nullable: true }) mark!: RecipeMarkKind | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
}

export class RecipeNoteDto {
  @ApiProperty() recipeId!: number;
  @ApiProperty() note!: string;
}

export class MyRecipeItemDto {
  @ApiProperty({ example: 137739 }) recipeId!: number;
  @ApiProperty({ nullable: true, type: String, description: 'Null only for a low rating while the recommendation service is down.' })
  recipeName!: string | null;
  @ApiProperty({ nullable: true, type: String }) category!: string | null;
  @ApiProperty({ nullable: true, type: Number }) calories!: number | null;
  @ApiProperty({ nullable: true, type: Number }) minutes!: number | null;
  @ApiProperty({ nullable: true, type: String }) imageUrl!: string | null;
  @ApiProperty({ nullable: true, type: RecipeIllustrationDto }) illustration!: RecipeIllustrationDto | null;
  @ApiProperty({ format: 'date-time' }) since!: string;
  @ApiProperty({ description: 'False: in the blocked list only because of a 1-2 star rating.' }) marked!: boolean;
  @ApiProperty({ nullable: true, type: Number, description: 'The 1-2 star rating that also keeps it out; null otherwise.' })
  rating!: number | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
}

export class MyRecipeListDto {
  @ApiProperty({ type: [MyRecipeItemDto] }) items!: MyRecipeItemDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

export class ListMyRecipesQueryDto {
  @ApiProperty({ enum: RECIPE_MARKS })
  @IsIn([...RECIPE_MARKS])
  kind!: RecipeMarkKind;

  @ApiPropertyOptional({ minimum: 1, maximum: 10000, default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number;
}
