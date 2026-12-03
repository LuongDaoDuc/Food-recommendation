import { ApiProperty } from '@nestjs/swagger';

export class RangeDto {
  @ApiProperty({ example: 70 })
  min!: number;

  @ApiProperty({ example: 93 })
  max!: number;
}

export class MacroTargetsDto {
  @ApiProperty({
    type: RangeDto,
    description: 'Recommended protein, g/day: g/kg range, minimum at least the goal energy share, at most 35 % of energy. '
      + 'Obese users with a weight-loss goal: 1.0-1.5 g/kg adjusted body weight, at least 60 g and 10 % of energy (EASO/EFAD/ECPO 2026).',
  })
  proteinG!: RangeDto;

  @ApiProperty({ description: 'Protein upper limit, g/day (35 % of energy, IOM AMDR; obese users with a weight-loss goal: '
    + 'the lower of that and 2 g/kg adjusted body weight). Above the recommended maximum but below this limit is not a violation.' })
  proteinUpperLimitG!: number;

  @ApiProperty({ type: RangeDto, description: 'Fat, g/day (20-30 % of energy).' })
  fatG!: RangeDto;

  @ApiProperty({ type: RangeDto, description: 'Carbohydrate, g/day (remaining energy, within 45-65 %).' })
  carbohydrateG!: RangeDto;

  @ApiProperty({ type: RangeDto, description: 'Protein range actually applied, g per kg of actual body weight.' })
  proteinGPerKg!: RangeDto;

  @ApiProperty({
    description: 'True when the g/kg protein range was raised to the minimum (energy share 25 % loss, 15 % gain, 10 % maintain; '
      + 'obese weight loss: 10 % and 60 g) or lowered to the 35 % limit.',
  })
  proteinClampedToEnergyShare!: boolean;

  @ApiProperty({
    enum: ['body_weight', 'adjusted_body_weight'],
    description: 'Weight the g/kg protein range applies to: adjusted body weight for obese users with a weight-loss goal.',
  })
  proteinBasis!: 'body_weight' | 'adjusted_body_weight';

  @ApiProperty({
    nullable: true, type: Number, example: null,
    description: 'Adjusted body weight, kg: weight at BMI 25 + 0.33 x the excess (EASO/EFAD/ECPO 2026); null otherwise.',
  })
  adjustedBodyWeightKg!: number | null;

  @ApiProperty({ example: 22, description: 'Saturated fat upper limit, g/day (< 10 % of energy, WHO).' })
  saturatedFatMaxG!: number;

  @ApiProperty({ example: 2000, description: 'Sodium upper limit, mg/day (WHO).' })
  sodiumMaxMg!: number;
}

export class WeightProjectionDto {
  @ApiProperty({ example: -10.5, description: 'Rough eventual change if the adjustment is kept (Hall et al. 2011).' })
  eventualChangeKg!: number;

  @ApiProperty({ example: -5.2, description: 'About half of the change within the first year.' })
  firstYearChangeKg!: number;

  @ApiProperty({ example: 18.9 })
  eventualBmi!: number;

  @ApiProperty({ nullable: true, type: String })
  warning!: string | null;
}

export class HealthMetricsDto {
  @ApiProperty({ example: 22.29 })
  bmi!: number;

  @ApiProperty({ example: 'Normal', enum: ['Underweight', 'Normal', 'Overweight', 'Obese'] })
  bmiCategory!: string;

  @ApiProperty({
    example: 27.8, nullable: true, type: Number,
    description: 'Estimate from BMI, age and sex; null when the formula gives a value outside 3-70 %.',
  })
  bodyFatPercentage!: number | null;

  @ApiProperty({ example: 'Average', nullable: true, type: String })
  bodyFatCategory!: string | null;

  @ApiProperty({ example: 1297 })
  bmrKcal!: number;

  @ApiProperty({ example: 2011 })
  tdeeKcal!: number;

  @ApiProperty({ example: 2011 })
  targetDailyCalories!: number;

  @ApiProperty({
    description: 'True when the goal-adjusted target was raised to the minimum safe intake.',
  })
  calorieFloorApplied!: boolean;

  @ApiProperty({ type: MacroTargetsDto })
  macroTargets!: MacroTargetsDto;

  @ApiProperty({ type: WeightProjectionDto })
  weightProjection!: WeightProjectionDto;
}
