import { ApiProperty } from '@nestjs/swagger';
import { NutrientShortDaysDto } from '../../meal-plans/dto/overview.dto';

/** Chapter 130. Null always means hidden: a small group, or one that would give a small group away. */
export class GroupCountDto {
  @ApiProperty({ example: 'Normal' }) key!: string;
  @ApiProperty({ nullable: true, type: Number, example: 12 }) count!: number | null;
}

export class HealthOverviewDto {
  @ApiProperty({ example: 5, description: 'Smaller counts are hidden.' }) minGroup!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Accounts with a health profile.' }) profiles!: number | null;
  @ApiProperty({ type: [GroupCountDto], description: 'Underweight, Normal, Overweight, Obese.' }) bmi!: GroupCountDto[];
  @ApiProperty({ nullable: true, type: Number, description: 'Accounts with at least one condition.' })
  withCondition!: number | null;
  @ApiProperty({ nullable: true, type: Number }) withoutCondition!: number | null;
  @ApiProperty({ type: [GroupCountDto], description: 'One account can count in several.' }) conditions!: GroupCountDto[];
}

export class PlanNutrientDto {
  @ApiProperty({ example: 'vitaminD' }) nutrient!: string;
  @ApiProperty({ description: 'Accounts whose latest plan has at least one day that can be checked.' }) accounts!: number;
  @ApiProperty({ description: 'Of these, accounts with at least half of those days below the need.' }) oftenShort!: number;
}

export class PlanNutrientsOverviewDto {
  @ApiProperty({ example: 5 }) minGroup!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Accounts whose latest plan was looked at (at most 300).' })
  accounts!: number | null;
  @ApiProperty({ type: [PlanNutrientDto], description: 'Only with at least minGroup accounts; most often short first.' })
  nutrients!: PlanNutrientDto[];
}

export class ViewedHealthDto {
  @ApiProperty() gender!: string;
  @ApiProperty() age!: number;
  @ApiProperty() heightCm!: number;
  @ApiProperty() weightKg!: number;
  @ApiProperty() bmi!: number;
  @ApiProperty() bmiCategory!: string;
  @ApiProperty() activityLevel!: string;
  @ApiProperty() goal!: string;
  @ApiProperty() targetDailyCalories!: number;
  @ApiProperty({ type: [String] }) conditions!: string[];
  @ApiProperty({ nullable: true, type: Number }) potassiumLimitMg!: number | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ViewedPlanDto {
  @ApiProperty({ format: 'date' }) startDate!: string;
  @ApiProperty() days!: number;
  @ApiProperty() targetDailyCalories!: number;
  @ApiProperty({ description: 'Days with calories within the tolerance and no target missed.' }) daysOnTarget!: number;
}

/** No dishes, no plan names or notes, no saved recipes. */
export class AdminHealthViewDto {
  @ApiProperty({ format: 'date-time' }) viewedAt!: string;
  @ApiProperty({ nullable: true, type: ViewedHealthDto, description: 'Null when the person saved no health profile.' })
  health!: ViewedHealthDto | null;
  @ApiProperty({ type: [String] }) excludedIngredients!: string[];
  @ApiProperty({ type: [ViewedPlanDto], description: 'Latest plans first, at most 3.' }) plans!: ViewedPlanDto[];
  @ApiProperty({
    nullable: true, type: [NutrientShortDaysDto],
    description: 'Vitamins and minerals these plans are often below the need of; null while the recommendation service is down.',
  })
  shortNutrients!: NutrientShortDaysDto[] | null;
}
