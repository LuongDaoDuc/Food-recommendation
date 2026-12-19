import { ApiProperty } from '@nestjs/swagger';
import { GroupCountDto } from './admin-health.dto';

export class PlanFeedbackOverviewDto {
  @ApiProperty({ example: 5, description: 'Counts from fewer accounts than this are hidden.' }) minGroup!: number;
  @ApiProperty({ description: 'Saved plans of all accounts (with or without feedback).' }) accountPlans!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Accounts that gave feedback.' }) accounts!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Plans with feedback.' }) plans!: number | null;
  @ApiProperty({ nullable: true, type: Number }) satisfied!: number | null;
  @ApiProperty({ nullable: true, type: Number }) notSatisfied!: number | null;
  @ApiProperty({ type: [GroupCountDto], description: 'Plans per reason; one plan can have several.' })
  reasons!: GroupCountDto[];
}
