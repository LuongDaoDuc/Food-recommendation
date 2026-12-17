import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const TRANSLATION_LANGUAGES = ['vi'] as const;
export const MAX_TRANSLATION_IDS = 60;

export class TranslationQueryDto {
  @ApiPropertyOptional({ enum: TRANSLATION_LANGUAGES, default: 'vi' })
  @IsOptional()
  @IsIn(TRANSLATION_LANGUAGES)
  lang?: 'vi';
}

export class TranslationListQueryDto extends TranslationQueryDto {
  @ApiProperty({ description: `Recipe ids separated by commas (1-${MAX_TRANSLATION_IDS}).`, example: '137739,31490' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').map((part) => (/^\s*\d+\s*$/.test(part) ? Number(part) : NaN)) : value)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TRANSLATION_IDS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2_147_483_647, { each: true })
  ids!: number[];
}

export class TranslatedSegmentDto {
  @ApiProperty({ description: 'The English text this translation is for; show it only next to that text.' })
  en!: string;

  @ApiProperty({ nullable: true, type: String, description: 'Vietnamese, or null when this text could not be translated safely (show English).' })
  vi!: string | null;
}

export class TranslatedLineDto extends TranslatedSegmentDto {
  @ApiProperty({ nullable: true, type: String, description: 'Vietnamese with {k} where number k of `numbers` goes (scaled amounts).' })
  template!: string | null;

  @ApiProperty({ type: [String], description: 'Numbers of the English line, in order, as written.' })
  numbers!: string[];
}

export class RecipeTranslationContentDto {
  @ApiProperty({ type: TranslatedSegmentDto })
  name!: TranslatedSegmentDto;

  @ApiProperty({ type: TranslatedSegmentDto, nullable: true })
  description!: TranslatedSegmentDto | null;

  @ApiProperty({ type: [TranslatedSegmentDto] })
  ingredients!: TranslatedSegmentDto[];

  @ApiProperty({ type: [TranslatedLineDto], nullable: true })
  ingredientLines!: TranslatedLineDto[] | null;

  @ApiProperty({ type: [TranslatedSegmentDto] })
  steps!: TranslatedSegmentDto[];
}

export class RecipeTranslationDto {
  @ApiProperty({ example: 137739 })
  id!: number;

  @ApiProperty({ enum: TRANSLATION_LANGUAGES })
  language!: 'vi';

  @ApiProperty({
    enum: ['ready', 'pending', 'unavailable'],
    description: 'ready: content is set; pending: being translated, ask again; unavailable: show English.',
  })
  status!: 'ready' | 'pending' | 'unavailable';

  @ApiProperty({
    nullable: true, type: String, enum: ['not_configured', 'daily_limit', 'quota', 'failed'],
    description: 'Why the recipe is not translated (status unavailable).',
  })
  reason!: 'not_configured' | 'daily_limit' | 'quota' | 'failed' | null;

  @ApiProperty({ type: RecipeTranslationContentDto, nullable: true })
  content!: RecipeTranslationContentDto | null;
}

export class RecipeTranslationListDto {
  @ApiProperty({ type: [RecipeTranslationDto] })
  items!: RecipeTranslationDto[];
}
