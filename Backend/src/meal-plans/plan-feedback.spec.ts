import { BadRequestException, NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AdminFeedbackService } from '../admin/admin-feedback.service';
import { SetPlanFeedbackDto } from './dto/plan-feedback.dto';
import { PlanFeedbackService } from './plan-feedback.service';

const USER = 'b0000000-0000-4000-8000-000000000001';
const PLAN = 'c0000000-0000-4000-8000-000000000001';
const UPDATED = new Date('2026-12-20T08:00:00.000Z');

describe('chapter 134: feedback on a plan (U17)', () => {
  function setup(owned = true, feedback: { satisfied: boolean; reasons: string[]; updatedAt: Date } | null = null) {
    const tx = {
      mealPlan: { findFirst: jest.fn(async (_args: unknown) => (owned ? { id: PLAN, feedback } : null)) },
      planFeedback: {
        upsert: jest.fn(async (args: { create: { satisfied: boolean; reasons: string[] } }) => ({
          satisfied: args.create.satisfied, reasons: args.create.reasons, updatedAt: UPDATED,
        })),
        deleteMany: jest.fn(async (_args: unknown) => ({ count: 1 })),
      },
    };
    const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) };
    return { tx, service: new PlanFeedbackService(prisma as never) };
  }

  it('saves reasons in a fixed order, only on the owner\'s plan', async () => {
    const { service, tx } = setup();
    await expect(service.set(USER, PLAN, { satisfied: false, reasons: ['taste', 'hard_to_cook'] })).resolves.toEqual({
      satisfied: false, reasons: ['hard_to_cook', 'taste'], updatedAt: UPDATED.toISOString(),
    });
    expect(tx.mealPlan.findFirst.mock.calls[0][0]).toMatchObject({ where: { id: PLAN, userId: USER } });
    expect(tx.planFeedback.upsert.mock.calls[0][0]).toMatchObject({
      where: { mealPlanId: PLAN }, update: { satisfied: false, reasons: ['hard_to_cook', 'taste'] },
    });
  });

  it('refuses reasons with "satisfied" and the plan of someone else', async () => {
    const { service, tx } = setup();
    const error = await service.set(USER, PLAN, { satisfied: true, reasons: ['taste'] }).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ code: 'feedback_reasons_not_allowed' });
    expect(tx.planFeedback.upsert).not.toHaveBeenCalled();
    await expect(setup(false).service.set(USER, PLAN, { satisfied: true, reasons: [] })).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup(false).service.get(USER, PLAN)).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup(false).service.remove(USER, PLAN)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads and removes', async () => {
    await expect(setup().service.get(USER, PLAN)).resolves.toBeNull();
    const saved = setup(true, { satisfied: true, reasons: [], updatedAt: UPDATED });
    await expect(saved.service.get(USER, PLAN)).resolves.toEqual({ satisfied: true, reasons: [], updatedAt: UPDATED.toISOString() });
    await saved.service.remove(USER, PLAN);
    expect(saved.tx.planFeedback.deleteMany).toHaveBeenCalledWith({ where: { mealPlanId: PLAN, userId: USER } });
  });

  it('accepts only the fixed reasons, each once', async () => {
    const errors = async (body: unknown) => (await validate(plainToInstance(SetPlanFeedbackDto, body))).map((e) => e.property);
    await expect(errors({ satisfied: false, reasons: ['repeated', 'portions'] })).resolves.toEqual([]);
    await expect(errors({ satisfied: false, reasons: ['too salty'] })).resolves.toEqual(['reasons']);
    await expect(errors({ satisfied: false, reasons: ['taste', 'taste'] })).resolves.toEqual(['reasons']);
    await expect(errors({ satisfied: 'yes', reasons: [] })).resolves.toEqual(['satisfied']);
  });
});

describe('chapter 134: feedback counts for administrators (A9)', () => {
  function overview(rows: Array<{ userId: string; satisfied: boolean; reasons: string[] }>) {
    const prisma = {
      planFeedback: { findMany: jest.fn(async () => rows) },
      mealPlan: { count: jest.fn(async () => 40) },
    };
    return new AdminFeedbackService(prisma as never).overview();
  }
  const people = (count: number, satisfied: boolean, reasons: string[] = [], plansEach = 1) =>
    Array.from({ length: count * plansEach }, (_, i) => ({ userId: `${satisfied}-${i % count}`, satisfied, reasons }));

  it('counts plans when they come from at least 5 accounts', async () => {
    const result = await overview([...people(6, true), ...people(5, false, ['taste', 'repeated'], 2)]);
    expect(result).toMatchObject({ minGroup: 5, accountPlans: 40, accounts: 11, plans: 16, satisfied: 6, notSatisfied: 10 });
    expect(result.reasons).toContainEqual({ key: 'taste', count: 10 });
    expect(result.reasons).toContainEqual({ key: 'hard_to_buy', count: null });
  });

  it('hides satisfied and not satisfied together when one side has fewer than 5 accounts', async () => {
    // 3 accounts gave 9 plans "not satisfied": many plans, still few people.
    const result = await overview([...people(8, true), ...people(3, false, ['portions'], 3)]);
    expect(result).toMatchObject({ accounts: 11, plans: 17, satisfied: null, notSatisfied: null });
    expect(result.reasons).toContainEqual({ key: 'portions', count: null });
  });

  it('shows nothing about fewer than 5 accounts', async () => {
    const result = await overview(people(4, true, [], 3));
    expect(result).toMatchObject({ accountPlans: 40, accounts: null, plans: null, satisfied: null, notSatisfied: null });
  });
});
