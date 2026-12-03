import { UnprocessableEntityException } from '@nestjs/common';
import { HealthMetricsDto } from './dto/health-metrics.dto';
import {
  BODY_FAT_SHOWN_RANGE,
  calculateHealthMetrics,
  checkHealthInput,
  GoalNotAllowedError,
  HealthInput,
  HealthMetrics,
  NoDeficitPossibleError,
  UnlikelyMeasurementsError,
} from './nutrition.calculator';

/**
 * Health metrics for HTTP handlers; input that breaks a rule -> 422.
 * `stored`: reading a saved profile, which must work under older rules too
 * (otherwise its owner could not open it to correct it, chapter 84).
 */
export function healthMetricsOrHttpError(
  input: HealthInput,
  { stored = false } = {},
): HealthMetrics {
  try {
    return stored ? calculateHealthMetrics(input) : checkHealthInput(input);
  } catch (error) {
    if (error instanceof UnlikelyMeasurementsError) {
      throw new UnprocessableEntityException({
        code: 'unlikely_measurements',
        message: error.message,
        details: { bmi: error.bmi },
      });
    }
    if (error instanceof NoDeficitPossibleError) {
      throw new UnprocessableEntityException({
        code: 'weight_loss_not_possible',
        message: error.message,
        details: {
          tdeeKcal: error.tdeeKcal,
          minimumCalories: error.minimumCalories,
          allowedGoals: error.allowed,
        },
      });
    }
    if (error instanceof GoalNotAllowedError) {
      throw new UnprocessableEntityException({
        code: 'goal_not_allowed',
        message: error.message,
        details: { bmiCategory: error.category, allowedGoals: error.allowed },
      });
    }
    throw error;
  }
}

/** The metrics as the API returns them: an impossible body fat estimate becomes null. */
export function toHealthMetricsDto(metrics: HealthMetrics): HealthMetricsDto {
  const { bodyFatPercentage: fat } = metrics;
  const shown = fat >= BODY_FAT_SHOWN_RANGE.min && fat <= BODY_FAT_SHOWN_RANGE.max;
  return {
    ...metrics,
    bodyFatPercentage: shown ? fat : null,
    bodyFatCategory: shown ? metrics.bodyFatCategory : null,
  };
}
