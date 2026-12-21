import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { PlanShareDto } from './dto/plan-share.dto';
import { MealPlanDto, MealPlanPhotosDto } from './dto/meal-plan.dto';
import { MealPlansService } from './meal-plans.service';
import { newShareToken, SHARE_TOKEN_PATTERN, shareExpiry, shareTokenHash } from './plan-share';

/**
 * Chapter 150 (U20): a read-only link to one account meal plan. Anyone with the link can read
 * the plan until it expires or the owner stops sharing; the owner's health is never in it.
 */
@Injectable()
export class PlanShareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mealPlans: MealPlansService,
  ) {}

  /** The token is only in the answer to create; later the owner sees whether a link is on. */
  async get(userId: string, planId: string, now = new Date()): Promise<PlanShareDto> {
    const plan = await withDatabase(() => this.prisma.mealPlan.findFirst({
      where: { id: planId, userId },
      select: { share: { select: { createdAt: true, expiresAt: true } } },
    }));
    if (!plan) throw planNotFound();
    const share = plan.share && plan.share.expiresAt > now ? plan.share : null;
    return {
      shared: share !== null,
      token: null,
      createdAt: share?.createdAt.toISOString() ?? null,
      expiresAt: share?.expiresAt.toISOString() ?? null,
    };
  }

  async create(userId: string, planId: string, now = new Date()): Promise<PlanShareDto> {
    const token = newShareToken();
    const expiresAt = shareExpiry(now);
    await withDatabase(() => this.prisma.$transaction(async (tx) => {
      const plan = await tx.mealPlan.findFirst({ where: { id: planId, userId }, select: { id: true } });
      if (!plan) throw planNotFound();
      const data = { tokenHash: shareTokenHash(token), createdAt: now, expiresAt };
      await tx.planShare.upsert({ where: { mealPlanId: planId }, create: { mealPlanId: planId, userId, ...data }, update: data });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: userId, targetUserId: userId,
          eventType: 'plan.share_created', outcome: 'success', metadata: { mealPlanId: planId },
        },
      });
    }));
    return { shared: true, token, createdAt: now.toISOString(), expiresAt: expiresAt.toISOString() };
  }

  async remove(userId: string, planId: string): Promise<void> {
    await withDatabase(() => this.prisma.$transaction(async (tx) => {
      const plan = await tx.mealPlan.findFirst({ where: { id: planId, userId }, select: { id: true } });
      if (!plan) throw planNotFound();
      const removed = await tx.planShare.deleteMany({ where: { mealPlanId: planId, userId } });
      if (removed.count > 0) {
        await tx.auditEvent.create({
          data: {
            id: randomUUID(), actorUserId: userId, targetUserId: userId,
            eventType: 'plan.share_revoked', outcome: 'success', metadata: { mealPlanId: planId },
          },
        });
      }
    }));
  }

  async readPlan(token: string, now = new Date()): Promise<MealPlanDto> {
    return this.mealPlans.sharedPlan(await this.planIdOf(token, now));
  }

  async readPhotos(token: string, now = new Date()): Promise<MealPlanPhotosDto> {
    return this.mealPlans.sharedPhotos(await this.planIdOf(token, now));
  }

  /** Unknown, expired, stopped, or the owner's account is disabled: all the same 404. */
  private async planIdOf(token: string, now: Date): Promise<string> {
    if (!SHARE_TOKEN_PATTERN.test(token)) throw linkNotFound();
    const share = await withDatabase(() => this.prisma.planShare.findUnique({
      where: { tokenHash: shareTokenHash(token) },
      select: { mealPlanId: true, expiresAt: true, user: { select: { isActive: true } } },
    }));
    if (!share || share.expiresAt <= now || !share.user.isActive) throw linkNotFound();
    return share.mealPlanId;
  }
}

function planNotFound() {
  return new NotFoundException({ code: 'meal_plan_not_found', message: 'Meal plan not found.' });
}

function linkNotFound() {
  return new NotFoundException({
    code: 'share_link_not_found', message: 'This link does not exist, has expired, or its owner stopped sharing.',
  });
}
