import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn } from 'class-validator';
import { PLAN_FEEDBACK_REASONS, PlanFeedbackReason } from '../plan-feedback';

export class SetPlanFeedbackDto {
  @ApiProperty({ description: 'Whether the plan suited the owner.' })
  @IsBoolean()
  satisfied!: boolean;

  @ApiProperty({
    enum: PLAN_FEEDBACK_REASONS, isArray: true,
    description: 'Only when not satisfied; may be empty.',
  })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(PLAN_FEEDBACK_REASONS.length)
  @IsIn(PLAN_FEEDBACK_REASONS, { each: true })
  reasons!: PlanFeedbackReason[];
}

export class PlanFeedbackDto {
  @ApiProperty() satisfied!: boolean;
  @ApiProperty({ enum: PLAN_FEEDBACK_REASONS, isArray: true }) reasons!: PlanFeedbackReason[];
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class PlanFeedbackResultDto {
  @ApiProperty({ nullable: true, type: PlanFeedbackDto, description: 'null = no feedback yet.' })
  feedback!: PlanFeedbackDto | null;
}
