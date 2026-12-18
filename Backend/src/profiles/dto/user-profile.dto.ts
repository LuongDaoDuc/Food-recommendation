import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BLOOD_TYPES, BloodType } from '../../meal-plans/blood-type-foods';
import { DIETARY_FLAGS } from '../../ml/ml.types';

export const CUISINES = [
  'italian',
  'mexican',
  'chinese',
  'indian',
  'french',
  'japanese',
  'thai',
  'mediterranean',
  'american',
  'middle_eastern',
  'spanish',
  'greek',
  'vietnamese',
  'korean',
] as const;

const normalizeList = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((item) =>
        typeof item === 'string' ? item.trim().toLowerCase() : item,
      )
    : value;

/** Preference fields shared by the stored profile and guest requests. */
export class PreferencesDto {
  @ApiPropertyOptional({ enum: DIETARY_FLAGS, isArray: true })
  @IsOptional()
  @Transform(normalizeList)
  @IsArray()
  @ArrayUnique()
  @IsIn(DIETARY_FLAGS, { each: true })
  dietaryFlags?: string[];

  @ApiPropertyOptional({ enum: CUISINES, isArray: true })
  @IsOptional()
  @Transform(normalizeList)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(CUISINES.length)
  @IsIn(CUISINES, { each: true })
  cuisines?: string[];

  @ApiPropertyOptional({ type: [String], example: ['chicken', 'broccoli'] })
  @IsOptional()
  @Transform(normalizeList)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(2, 60, { each: true })
  @Matches(/^[\p{L}\p{N} '-]+$/u, { each: true })
  favoriteIngredients?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ['peanut', 'shrimp'],
    description: 'Ingredients to exclude (allergies or dislikes). Substring match on the singular and plural, except reviewed words that are not the ingredient (egg: eggplant/veggie; nut: nutmeg/minutes; oil: boil/foil; corn: peppercorn; ham, pea, wheat). Group words (dairy, gluten, fish, shellfish, crustaceans, molluscs, seafood, nuts, tree nuts, soy, meat, poultry) also exclude common foods of the group. Not an allergen guarantee.',
  })
  @IsOptional()
  @Transform(normalizeList)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @Length(2, 60, { each: true })
  @Matches(/^[\p{L}\p{N} '-]+$/u, { each: true })
  excludedIngredients?: string[];

  @ApiPropertyOptional({ minimum: 5, maximum: 1440, example: 45, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440)
  maxCookMinutes?: number | null;

  @ApiPropertyOptional({
    enum: BLOOD_TYPES,
    nullable: true,
    description:
      'ch.122: prefer dishes with foods of the blood type diet list of this type; null (default) = off. ' +
      'There is no scientific evidence for these diets, so it never outweighs a target or a filter.',
  })
  @IsOptional()
  @IsIn(BLOOD_TYPES)
  bloodType?: BloodType | null;
}

export class UpdateUserProfileDto extends PreferencesDto {
  @ApiPropertyOptional({ maxLength: 80, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  displayName?: string | null;
}

export class UserProfileDto {
  @ApiProperty({ nullable: true, type: String })
  displayName!: string | null;

  @ApiProperty({ type: [String] })
  dietaryFlags!: string[];

  @ApiProperty({ type: [String] })
  cuisines!: string[];

  @ApiProperty({ type: [String] })
  favoriteIngredients!: string[];

  @ApiProperty({ type: [String] })
  excludedIngredients!: string[];

  @ApiProperty({ nullable: true, type: Number })
  maxCookMinutes!: number | null;

  @ApiProperty({ enum: BLOOD_TYPES, nullable: true, description: 'Blood type food list preferred in meal plans (ch.122); null = off.' })
  bloodType!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  updatedAt!: string | null;
}
