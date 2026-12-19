import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsIn, IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { HEALTH_CONDITIONS, HealthCondition, POTASSIUM_LIMIT_MG } from '../health-conditions';
import {
  ACTIVITY_LEVELS,
  ActivityLevel,
  GENDERS,
  Gender,
  Goal,
  GOALS,
  MAX_AGE,
  MIN_AGE,
} from '../nutrition.calculator';

export class HealthInputDto {
  @ApiProperty({ enum: GENDERS, example: 'female' })
  @IsIn(GENDERS)
  gender!: Gender;

  @ApiProperty({
    minimum: MIN_AGE,
    maximum: MAX_AGE,
    example: 28,
    description: 'The system targets adults aged 18-45.',
  })
  @IsInt()
  @Min(MIN_AGE)
  @Max(MAX_AGE)
  age!: number;

  @ApiProperty({ minimum: 120, maximum: 230, example: 162 })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 1 })
  @Min(120)
  @Max(230)
  heightCm!: number;

  @ApiProperty({ minimum: 30, maximum: 300, example: 58.5 })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 1 })
  @Min(30)
  @Max(300)
  weightKg!: number;

  @ApiProperty({ enum: ACTIVITY_LEVELS, example: 'moderate' })
  @IsIn(ACTIVITY_LEVELS)
  activityLevel!: ActivityLevel;

  @ApiProperty({
    enum: GOALS,
    example: 'maintain',
    description:
      'Allowed per BMI category: underweight -> maintain/gain_weight_mild/gain_weight; normal -> lose_weight_mild/maintain/gain_weight_mild/gain_weight; overweight/obese -> lose_weight/lose_weight_mild/maintain.',
  })
  @IsIn(GOALS)
  goal!: Goal;

  @ApiPropertyOptional({
    enum: HEALTH_CONDITIONS,
    isArray: true,
    description:
      'Ch.122: health conditions. Each changes the daily targets or the dishes of a plan; no plan is made with ckd_dialysis '
      + '(health-conditions.ts). Left out on /me/health-profile: the stored list is kept. Not medical advice.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(HEALTH_CONDITIONS, { each: true })
  conditions?: HealthCondition[];

  @ApiPropertyOptional({
    type: 'integer', nullable: true, minimum: POTASSIUM_LIMIT_MG.min, maximum: POTASSIUM_LIMIT_MG.max, example: 2000,
    description:
      'Ch.129: the most potassium a day (mg) the person was told by a doctor; used only with ckd_limit_potassium. '
      + 'null = no amount. Left out on /me/health-profile: the stored amount is kept.',
  })
  @IsOptional()
  @IsInt()
  @Min(POTASSIUM_LIMIT_MG.min)
  @Max(POTASSIUM_LIMIT_MG.max)
  potassiumLimitMg?: number | null;
}
