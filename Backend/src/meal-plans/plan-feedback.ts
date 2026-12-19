/**
 * Chapter 134 (U17, user decision 2026-12-20): an account says whether a plan
 * suited them and, when it did not, picks reasons from a fixed list. No free
 * text, so nothing has to be moderated. Must match the CHECK of
 * app.plan_feedback.
 */
export const PLAN_FEEDBACK_REASONS = ['hard_to_cook', 'hard_to_buy', 'repeated', 'taste', 'portions', 'other'] as const;
export type PlanFeedbackReason = (typeof PLAN_FEEDBACK_REASONS)[number];
