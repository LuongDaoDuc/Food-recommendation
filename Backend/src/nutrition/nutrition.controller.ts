import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Access } from '../auth/access';
import { HealthInputDto } from './dto/health-input.dto';
import { HealthMetricsDto } from './dto/health-metrics.dto';
import { healthMetricsOrHttpError, toHealthMetricsDto } from './health-metrics.http';
import {
  ALLOWED_GOALS,
  GOAL_ADJUSTMENTS,
  MAX_AGE,
  MIN_AGE,
  OBESE_LOSS_PROTEIN,
  PROTEIN_G_PER_KG,
  PROTEIN_MIN_ENERGY_SHARE,
} from './nutrition.calculator';

@ApiTags('nutrition')
@Access('public')
@Controller('nutrition')
export class NutritionController {
  @Get('goals')
  @ApiOperation({ summary: 'Goals, their kcal adjustment and the BMI categories allowed to choose them' })
  @ApiOkResponse({ description: 'Static rules (see nutrition.calculator.ts for sources).' })
  goals() {
    return {
      ageRange: { min: MIN_AGE, max: MAX_AGE },
      adjustmentsKcal: GOAL_ADJUSTMENTS,
      allowedGoalsByBmiCategory: ALLOWED_GOALS,
      proteinGPerKgByGoal: PROTEIN_G_PER_KG,
      proteinMinEnergyShareByGoal: PROTEIN_MIN_ENERGY_SHARE,
      // Chapter 87: obese users (BMI >= 30) with a loss goal use this instead.
      obeseWeightLossProtein: OBESE_LOSS_PROTEIN,
    };
  }

  @Post('calculate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Calculate BMI, body fat, BMR, TDEE and a daily calorie target (no storage)',
  })
  @ApiOkResponse({ type: HealthMetricsDto })
  @ApiBadRequestResponse({ description: 'Invalid health metrics.' })
  @ApiUnprocessableEntityResponse({
    description:
      'The goal is not available for the BMI category (goal_not_allowed), the minimum intake leaves no deficit '
      + '(weight_loss_not_possible), or the BMI is outside 10-80 (unlikely_measurements).',
  })
  calculate(@Body() input: HealthInputDto): HealthMetricsDto {
    return toHealthMetricsDto(healthMetricsOrHttpError(input));
  }
}
