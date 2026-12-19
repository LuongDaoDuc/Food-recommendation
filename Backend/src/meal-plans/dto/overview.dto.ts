import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsTimeZone } from 'class-validator';
import { MealPlanDayDto, NutritionTargetsDto } from './meal-plan.dto';

export class OverviewQueryDto {
  @ApiPropertyOptional({ example: 'Asia/Ho_Chi_Minh', description: 'Decides which day is today.' })
  @IsOptional()
  @IsTimeZone()
  timeZone?: string;
}

export class OverviewTodayDto {
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty({ nullable: true, type: String }) planName!: string | null;
  @ApiProperty({ description: 'Days of the plan.' }) days!: number;
  @ApiProperty({ type: MealPlanDayDto }) day!: MealPlanDayDto;
  @ApiProperty({ nullable: true, type: NutritionTargetsDto, description: 'The targets the plan was made for.' })
  nutritionTargets!: NutritionTargetsDto | null;
}

export class OverviewPlanDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty({ format: 'date' }) startDate!: string;
  @ApiProperty() days!: number;
}

export class OverviewChecklistDto {
  @ApiProperty({ description: 'Body metrics are saved.' }) healthProfile!: boolean;
  @ApiProperty({ description: 'At least one food preference is saved.' }) preferences!: boolean;
  @ApiProperty({ description: 'The account has a meal plan.' }) mealPlan!: boolean;
  @ApiProperty({ description: 'The account rated or saved a recipe.' }) taste!: boolean;
}

/** Ch.126: the home page of an account. */
export class OverviewDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ nullable: true, type: OverviewTodayDto, description: 'The newest plan that covers today.' })
  today!: OverviewTodayDto | null;
  @ApiProperty({ nullable: true, type: OverviewPlanDto }) latestPlan!: OverviewPlanDto | null;
  @ApiProperty({ type: OverviewChecklistDto }) checklist!: OverviewChecklistDto;
}

export class NutrientShortDaysDto {
  @ApiProperty({ example: 'vitaminD' }) nutrient!: string;
  @ApiProperty({ example: 3, description: 'Planned days below the daily need.' }) shortDays!: number;
  @ApiProperty({ example: 9, description: 'Planned days in which every dish has an estimate of this nutrient.' })
  days!: number;
}

/** About the planned food only; it says nothing about a deficiency. */
export class OverviewNutrientsDto {
  @ApiProperty({ description: 'Latest plans looked at (at most 3).' }) plans!: number;
  @ApiProperty({ description: 'Their days in which every dish has a trusted estimate.' }) days!: number;
  @ApiProperty({ type: [NutrientShortDaysDto], description: 'Below the need most often first; only with shortDays > 0.' })
  nutrients!: NutrientShortDaysDto[];
}
