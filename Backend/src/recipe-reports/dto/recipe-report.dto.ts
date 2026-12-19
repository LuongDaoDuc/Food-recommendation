import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateBy, ValidateIf,
  ValidationArguments,
} from 'class-validator';
import { REPORT_CATEGORIES, REPORT_STATUSES, ReportCategory, ReportStatus } from '../recipe-reports';

/** "other" says nothing by itself: it needs a message of at least 5 characters. */
const OtherNeedsText = () => ValidateBy({
  name: 'otherNeedsText',
  validator: {
    validate: (value: unknown, args?: ValidationArguments) =>
      (args?.object as CreateRecipeReportDto).category !== 'other' || (typeof value === 'string' && value.length >= 5),
    defaultMessage: () => 'message must be at least 5 characters when category is other',
  },
});

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateRecipeReportDto {
  @ApiProperty({ enum: REPORT_CATEGORIES })
  @IsIn(REPORT_CATEGORIES)
  category!: ReportCategory;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: 'What is wrong. Required (at least 5 characters) when the category is "other".',
  })
  @Transform(trim)
  // Not @IsOptional: it would skip the rules below for "other" without a message.
  @ValidateIf((input: CreateRecipeReportDto) => input.category === 'other' || (input.message !== undefined && input.message !== null))
  @IsString()
  @MaxLength(1000)
  @OtherNeedsText()
  message?: string;
}

export class PageQueryDto {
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

export class AdminReportQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: REPORT_STATUSES, description: 'Default: open.' })
  @IsOptional()
  @IsIn(REPORT_STATUSES)
  status?: ReportStatus;
}

/** Every administrative change carries a reason that goes to the audit log. */
export class RecipeReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 200, example: 'Wrong photo, reported twice' })
  @Transform(trim)
  @IsString()
  @Length(3, 200)
  @Matches(/\S/)
  reason!: string;
}

export class ResolveRecipeReportDto extends RecipeReasonDto {
  @ApiProperty({
    enum: ['resolved', 'dismissed'],
    description: 'resolved = the problem is real; dismissed = nothing wrong was found.',
  })
  @IsIn(['resolved', 'dismissed'])
  status!: 'resolved' | 'dismissed';

  @ApiPropertyOptional({
    description: 'Hide the recipe too (only with resolved). Every open report of the recipe is resolved with this one.',
  })
  @IsOptional()
  @IsBoolean()
  hideRecipe?: boolean;

  @ApiPropertyOptional({ maxLength: 500, description: 'Shown to the person who reported it.' })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reply?: string;
}

export class MyRecipeReportDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() recipeId!: number;
  @ApiProperty() recipeName!: string;
  @ApiProperty({ enum: REPORT_CATEGORIES }) category!: ReportCategory;
  @ApiProperty() message!: string;
  @ApiProperty({ enum: REPORT_STATUSES }) status!: ReportStatus;
  @ApiProperty({ description: 'The recipe was hidden when the report was resolved.' }) recipeHidden!: boolean;
  @ApiProperty({ nullable: true, type: String }) reply!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ nullable: true, type: String }) resolvedAt!: string | null;
}

export class MyRecipeReportListDto {
  @ApiProperty({ type: [MyRecipeReportDto] }) items!: MyRecipeReportDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

export class AdminRecipeReportDto extends MyRecipeReportDto {
  @ApiProperty({ enum: ['account', 'guest'], description: 'Who reported it; never which account or session.' })
  reporter!: 'account' | 'guest';

  @ApiProperty({ description: 'Open reports of the same recipe, this one included.' })
  openForRecipe!: number;

  @ApiProperty({ description: 'The recipe is hidden now.' })
  hiddenNow!: boolean;
}

export class AdminRecipeReportListDto {
  @ApiProperty({ type: [AdminRecipeReportDto] }) items!: AdminRecipeReportDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'Open reports in all.' }) open!: number;
}

export class HiddenRecipeDto {
  @ApiProperty() recipeId!: number;
  @ApiProperty() recipeName!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() hiddenAt!: string;
}

export class HiddenRecipeListDto {
  @ApiProperty({ type: [HiddenRecipeDto] }) items!: HiddenRecipeDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'At most this many recipes can be hidden.' }) max!: number;
}
