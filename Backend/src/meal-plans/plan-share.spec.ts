import { NotFoundException } from '@nestjs/common';
import { newShareToken, SHARE_LINK_DAYS, SHARE_TOKEN_PATTERN, shareTokenHash } from './plan-share';
import { PlanShareService } from './plan-share.service';

const USER = '11111111-1111-4111-8111-111111111111';
const PLAN = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-21T08:00:00Z');

function setup(options: { owns?: boolean; share?: Record<string, unknown> | null } = {}) {
  const owns = options.owns ?? true;
  const tx = {
    mealPlan: { findFirst: jest.fn(async () => (owns ? { id: PLAN } : null)) },
    planShare: {
      upsert: jest.fn(async (_args: unknown) => ({})),
      deleteMany: jest.fn(async (_args: unknown) => ({ count: 1 })),
    },
    auditEvent: { create: jest.fn(async (_args: { data: Record<string, unknown> }) => ({})) },
  };
  const prisma = {
    $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    mealPlan: {
      findFirst: jest.fn(async () => (owns ? { share: options.share ?? null } : null)),
    },
    planShare: { findUnique: jest.fn(async (_args: { where: { tokenHash: string } }) => options.share ?? null) },
  };
  const mealPlans = {
    sharedPlan: jest.fn(async (id: string) => ({ id })),
    sharedPhotos: jest.fn(async (id: string) => ({ id })),
  };
  const service = new PlanShareService(prisma as never, mealPlans as never);
  return { service, prisma, tx, mealPlans };
}

describe('share link tokens (ch.150)', () => {
  it('are 43 url-safe characters, different each time, and only their SHA-256 is kept', () => {
    const a = newShareToken();
    const b = newShareToken();
    expect(a).toMatch(SHARE_TOKEN_PATTERN);
    expect(a).not.toBe(b);
    expect(shareTokenHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(shareTokenHash(a)).not.toContain(a);
  });
});

describe('PlanShareService (ch.150)', () => {
  it('makes a 30-day link, stores only the hash and writes an audit event', async () => {
    const { service, tx } = setup();
    const result = await service.create(USER, PLAN, NOW);
    expect(result.token).toMatch(SHARE_TOKEN_PATTERN);
    expect(new Date(result.expiresAt!).getTime() - NOW.getTime()).toBe(SHARE_LINK_DAYS * 86_400_000);
    const stored = JSON.stringify(tx.planShare.upsert.mock.calls[0][0]);
    expect(stored).toContain(shareTokenHash(result.token!));
    expect(stored).not.toContain(result.token!);
    expect(tx.auditEvent.create.mock.calls[0][0].data.eventType).toBe('plan.share_created');
  });

  it('refuses plans of other people', async () => {
    const { service, tx } = setup({ owns: false });
    await expect(service.create(USER, PLAN, NOW)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove(USER, PLAN)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.get(USER, PLAN, NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.planShare.upsert).not.toHaveBeenCalled();
  });

  it('never gives the token back later, and an expired link counts as none', async () => {
    const live = setup({ share: { createdAt: NOW, expiresAt: new Date(NOW.getTime() + 1000) } });
    expect(await live.service.get(USER, PLAN, NOW)).toEqual(
      expect.objectContaining({ shared: true, token: null }),
    );
    const old = setup({ share: { createdAt: NOW, expiresAt: NOW } });
    expect((await old.service.get(USER, PLAN, NOW)).shared).toBe(false);
  });

  it('opens the plan for a working link, by the hash of the token', async () => {
    const token = newShareToken();
    const { service, prisma, mealPlans } = setup({
      share: { mealPlanId: PLAN, expiresAt: new Date(NOW.getTime() + 1000), user: { isActive: true } },
    });
    await expect(service.readPlan(token, NOW)).resolves.toEqual({ id: PLAN });
    expect(prisma.planShare.findUnique.mock.calls[0][0].where.tokenHash).toBe(shareTokenHash(token));
    expect(mealPlans.sharedPlan).toHaveBeenCalledWith(PLAN);
  });

  it.each([
    ['unknown', null],
    ['expired', { mealPlanId: PLAN, expiresAt: NOW, user: { isActive: true } }],
    ['owner disabled', { mealPlanId: PLAN, expiresAt: new Date(NOW.getTime() + 1000), user: { isActive: false } }],
  ])('answers 404 share_link_not_found for an %s link', async (_name, share) => {
    const { service, mealPlans } = setup({ share });
    await expect(service.readPhotos(newShareToken(), NOW)).rejects.toMatchObject({
      response: { code: 'share_link_not_found' },
    });
    expect(mealPlans.sharedPhotos).not.toHaveBeenCalled();
  });

  it('does not look up malformed tokens', async () => {
    const { service, prisma } = setup();
    await expect(service.readPlan('../../etc', NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.planShare.findUnique).not.toHaveBeenCalled();
  });

  it('stopping sharing deletes the link and is audited only when there was one', async () => {
    const { service, tx } = setup();
    await service.remove(USER, PLAN);
    expect(tx.planShare.deleteMany).toHaveBeenCalledWith({ where: { mealPlanId: PLAN, userId: USER } });
    expect(tx.auditEvent.create.mock.calls[0][0].data.eventType).toBe('plan.share_revoked');
    tx.planShare.deleteMany.mockResolvedValueOnce({ count: 0 });
    await service.remove(USER, PLAN);
    expect(tx.auditEvent.create).toHaveBeenCalledTimes(1);
  });
});
