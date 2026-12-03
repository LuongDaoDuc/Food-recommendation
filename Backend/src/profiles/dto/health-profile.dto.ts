import { ApiProperty } from '@nestjs/swagger';
import { HealthMetricsDto } from '../../nutrition/dto/health-metrics.dto';

export class HealthProfileDto extends HealthMetricsDto {
  @ApiProperty({ example: 'female' })
  gender!: string;

  @ApiProperty({ example: 28 })
  age!: number;

  @ApiProperty({ example: 162 })
  heightCm!: number;

  @ApiProperty({ example: 58.5 })
  weightKg!: number;

  @ApiProperty({ example: 'moderate' })
  activityLevel!: string;

  @ApiProperty({ example: 'maintain' })
  goal!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}
