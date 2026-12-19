import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { PlanFeedbackDto, SetPlanFeedbackDto } from './dto/plan-feedback.dto';
import { PLAN_FEEDBACK_REASONS, PlanFeedbackReason } from './plan-feedback';

type Row = { satisfied: boolean; reasons: string[]; updatedAt: Date };

/** Chapter 134 (U17): feedback on an account's own plans. Never read by the planner or the recommender. */
@Injectable()
export class PlanFeedbackService {
  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string, planId: string): Promise<PlanFeedbackDto | null> {
    const plan = await withDatabase(() => this.prisma.mealPlan.findFirst({
      where: { id: planId, userId },
      select: { feedback: { select: { satisfied: true, reasons: true, updatedAt: true } } },
    }));
    if (!plan) throw notFound();
    return plan.feedback ? toDto(plan.feedback) : null;
  }

  async set(userId: string, planId: string, input: SetPlanFeedbackDto): Promise<PlanFeedbackDto> {
    if (input.satisfied && input.reasons.length > 0) {
      throw new BadRequestException({
        code: 'feedback_reasons_not_allowed', message: 'Reasons can only be given when the plan did not suit you.',
      });
    }
    // Same order every time, whatever order they were ticked in.
    const reasons = PLAN_FEEDBACK_REASONS.filter((reason) => input.reasons.includes(reason));
    const row = await withDatabase(() => this.prisma.$transaction(async (tx) => {
      const plan = await tx.mealPlan.findFirst({ where: { id: planId, userId }, select: { id: true } });
      if (!plan) throw notFound();
      return tx.planFeedback.upsert({
        where: { mealPlanId: planId },
        create: { mealPlanId: planId, userId, satisfied: input.satisfied, reasons },
        update: { satisfied: input.satisfied, reasons },
        select: { satisfied: true, reasons: true, updatedAt: true },
      });
    }));
    return toDto(row);
  }

  async remove(userId: string, planId: string): Promise<void> {
    await this.get(userId, planId);
    await withDatabase(() => this.prisma.planFeedback.deleteMany({ where: { mealPlanId: planId, userId } }));
  }
}

function toDto(row: Row): PlanFeedbackDto {
  return { satisfied: row.satisfied, reasons: row.reasons as PlanFeedbackReason[], updatedAt: row.updatedAt.toISOString() };
}

function notFound() {
  return new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
}
