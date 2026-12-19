import { Injectable } from '@nestjs/common';
import { withDatabase } from '../common/prisma-errors';
import { PLAN_FEEDBACK_REASONS } from '../meal-plans/plan-feedback';
import { PrismaService } from '../prisma/prisma.service';
import { PlanFeedbackOverviewDto } from './dto/admin-feedback.dto';
import { MIN_GROUP } from './small-groups';

/**
 * Chapter 134 (A9): what accounts think of their plans, as counts only. A count
 * is of plans, but it is shown only when the plans come from at least
 * MIN_GROUP accounts, so that it never describes one person. Satisfied and not
 * satisfied add up to the shown total, so they are hidden together.
 */
@Injectable()
export class AdminFeedbackService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(): Promise<PlanFeedbackOverviewDto> {
    const [rows, accountPlans] = await withDatabase(() => Promise.all([
      this.prisma.planFeedback.findMany({ select: { userId: true, satisfied: true, reasons: true } }),
      this.prisma.mealPlan.count({ where: { userId: { not: null } } }),
    ]));
    type Row = (typeof rows)[number];
    const group = (test: (row: Row) => boolean) => {
      const chosen = rows.filter(test);
      return { plans: chosen.length, accounts: new Set(chosen.map((row) => row.userId)).size };
    };
    const shown = (counted: { plans: number; accounts: number }) => counted.accounts >= MIN_GROUP ? counted.plans : null;
    const all = group(() => true);
    const yes = group((row) => row.satisfied);
    const no = group((row) => !row.satisfied);
    const pair = yes.accounts >= MIN_GROUP && no.accounts >= MIN_GROUP;
    return {
      minGroup: MIN_GROUP,
      accountPlans,
      accounts: all.accounts >= MIN_GROUP ? all.accounts : null,
      plans: shown(all),
      satisfied: pair ? yes.plans : null,
      notSatisfied: pair ? no.plans : null,
      reasons: PLAN_FEEDBACK_REASONS.map((key) => ({ key, count: shown(group((row) => row.reasons.includes(key))) })),
    };
  }
}
