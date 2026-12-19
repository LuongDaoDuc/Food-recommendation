import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HiddenRecipesService, MAX_HIDDEN_RECIPES, ML_MAX_EXCLUDED_IDS, withHidden } from '../ml/hidden-recipes.service';
import { MlClientService } from '../ml/ml-client.service';
import { RecipeReportsService } from './recipe-reports.service';

const ADMIN = 'a0000000-0000-4000-8000-000000000001';
const USER = 'b0000000-0000-4000-8000-000000000001';
const REPORT = 'c0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-20T08:00:00.000Z');

describe('chapter 131: hidden recipes in every ranking request', () => {
  it('puts hidden recipes first and keeps what the ML service takes', () => {
    expect(withHidden([5, 6], [6, 7])).toEqual([5, 6, 7]);
    const many = Array.from({ length: ML_MAX_EXCLUDED_IDS }, (_, i) => i + 100);
    const merged = withHidden([1, 2], many);
    expect(merged).toHaveLength(ML_MAX_EXCLUDED_IDS);
    expect(merged.slice(0, 2)).toEqual([1, 2]);
  });

  const config = { get: (_key: string, fallback?: unknown) => fallback } as unknown as ConfigService;
  const hidden = { ids: jest.fn(async () => [11, 12]) } as unknown as HiddenRecipesService;
  const client = new MlClientService(config, hidden);
  let fetchMock: jest.SpyInstance;
  beforeEach(() => { fetchMock = jest.spyOn(globalThis, 'fetch'); });
  afterEach(() => jest.restoreAllMocks());
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const sent = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body as string) as Record<string, unknown>;

  it('adds them to recommendations and drops any that come back', async () => {
    fetchMock.mockResolvedValue(json({ items: [{ id: 11 }, { id: 3 }] }));
    const items = await client.profileRecommendations({ targetCalories: 500, excludeRecipeIds: [3, 4] } as never);
    expect(sent().excludeRecipeIds).toEqual([11, 12, 3, 4]);
    expect(items.map((item) => item.id)).toEqual([3]);
  });

  it('searches with POST /recipes/search so pages stay full', async () => {
    fetchMock.mockResolvedValue(json({ items: [{ id: 3 }], total: 1 }));
    await client.searchRecipes('soup', 20, 0);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/recipes\/search$/);
    expect(sent()).toEqual({ q: 'soup', limit: 20, offset: 0, excludeRecipeIds: [11, 12] });
  });

  it('leaves them out of similar recipes and recipes by ingredients', async () => {
    fetchMock.mockResolvedValue(json({ items: [{ id: 12 }, { id: 4 }] }));
    expect((await client.similarRecipes([1], 5)).map((item) => item.id)).toEqual([4]);
    expect(sent().excludeRecipeIds).toEqual([11, 12]);
    fetchMock.mockResolvedValue(json({ items: [{ id: 11 }], total: 1, withAll: 0, unknown: [] }));
    expect((await client.recipesByIngredients(['rice'], 20, 0)).items).toEqual([]);
    expect(sent(1).excludeRecipeIds).toEqual([11, 12]);
  });

  it('still returns a hidden recipe looked up by id (its page, saved plans)', async () => {
    fetchMock.mockResolvedValue(json({ items: [{ id: 11 }] }));
    expect((await client.recipesByIds([11])).map((item) => item.id)).toEqual([11]);
    expect(sent().excludeRecipeIds).toBeUndefined();
  });

  it('an ML service without POST /recipes/search is an error, not "no recipes"', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"not_found"}', { status: 404 }));
    const error = await client.searchRecipes('soup', 20, 0).catch((e) => e);
    expect(error.getResponse().code).toBe('ml_error');
  });

  it('keeps 2,000 ids of the person next to 1,000 hidden ones', () => {
    const own = Array.from({ length: 2000 }, (_, i) => i + 5000);
    const hiddenIds = Array.from({ length: MAX_HIDDEN_RECIPES }, (_, i) => i + 1);
    expect(withHidden(hiddenIds, own)).toHaveLength(3000);
  });

  it('a database outage keeps the last list instead of failing search', async () => {
    const findMany = jest.fn().mockResolvedValueOnce([{ recipeId: 7 }]).mockRejectedValue(new Error('down'));
    const service = new HiddenRecipesService({ hiddenRecipe: { findMany } } as never);
    jest.spyOn((service as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => {});
    expect(await service.ids(1000)).toEqual([7]);
    expect(await service.ids(1000 + 60_000)).toEqual([7]);
    service.invalidate();
    expect(await service.ids(1000 + 120_000)).toEqual([]);
  });

  it('caches the list and reads it again after a change', async () => {
    const findMany = jest.fn(async () => [{ recipeId: 7 }]);
    const service = new HiddenRecipesService({ hiddenRecipe: { findMany } } as never);
    expect(await service.ids(1000)).toEqual([7]);
    expect(await service.ids(2000)).toEqual([7]);
    expect(findMany).toHaveBeenCalledTimes(1);
    service.invalidate();
    await service.ids(3000);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0]).toEqual([expect.objectContaining({ take: MAX_HIDDEN_RECIPES })]);
  });
});

describe('chapter 131: recipe reports (U2, G2, A3)', () => {
  const openReport = {
    id: REPORT, recipeId: 42, recipeName: 'Soup', category: 'photo', message: '', userId: USER, guestSessionId: null,
    status: 'open', recipeHidden: false, reply: null, resolvedBy: null, resolvedAt: null, createdAt: NOW,
  };

  function setup(opts: { report?: Record<string, unknown> | null; alreadyHidden?: boolean; hiddenCount?: number; open?: boolean } = {}) {
    const tx = {
      recipeReport: {
        findUnique: jest.fn(async () => (opts.report === undefined ? openReport : opts.report)),
        update: jest.fn(async (_a: unknown) => ({})),
        updateMany: jest.fn(async (_a: unknown) => ({ count: 2 })),
        findMany: jest.fn(async (_a: unknown) => [{ id: REPORT, userId: USER }, { id: 'r-guest', userId: null }]),
      },
      notification: { createMany: jest.fn(async (_a: { data: Array<Record<string, unknown>> }) => ({ count: 1 })) },
      hiddenRecipe: {
        findUnique: jest.fn(async () => (opts.alreadyHidden ? { recipeId: 42 } : null)),
        count: jest.fn(async () => opts.hiddenCount ?? 0),
        create: jest.fn(async (_a: unknown) => ({})),
        deleteMany: jest.fn(async () => ({ count: opts.alreadyHidden ? 1 : 0 })),
      },
      auditEvent: { create: jest.fn(async (_a: { data: Record<string, unknown> }) => ({})) },
    };
    const prisma = {
      ...tx,
      recipeReport: {
        ...tx.recipeReport,
        findFirst: jest.fn(async () => (opts.open ? { id: REPORT } : null)),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => ({ ...openReport, ...args.data, createdAt: NOW })),
        findUniqueOrThrow: jest.fn(async () => ({ ...openReport, status: 'resolved', resolvedAt: NOW })),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
    };
    const ml = { getRecipe: jest.fn(async (id: number) => ({ id, name: 'Soup' })) };
    const hidden = { invalidate: jest.fn(), isHidden: jest.fn(async () => true) };
    const service = new RecipeReportsService(prisma as never, ml as never, hidden as never);
    return { service, prisma, tx, hidden, ml };
  }
  const user = { kind: 'user', userId: USER, role: 'user' } as const;
  const guest = { kind: 'guest', guestSessionId: 'd0000000-0000-4000-8000-000000000001' } as const;

  it('stores the recipe name and who reported it (account or guest session)', async () => {
    const { service, prisma } = setup();
    await service.create(user, 42, { category: 'photo' });
    expect(prisma.recipeReport.create.mock.calls[0][0].data).toMatchObject({ recipeId: 42, recipeName: 'Soup', userId: USER, message: '' });
    await service.create(guest, 42, { category: 'other', message: 'Steps are in German' });
    expect(prisma.recipeReport.create.mock.calls[1][0].data).toMatchObject({ guestSessionId: guest.guestSessionId });
    expect(prisma.recipeReport.create.mock.calls[1][0].data).not.toHaveProperty('userId');
  });

  it('refuses a second open report of the same recipe', async () => {
    const error = await setup({ open: true }).service.create(user, 42, { category: 'photo' }).catch((e) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse().code).toBe('report_already_open');
  });

  it('hiding resolves every open report of the recipe, writes the audit log and refreshes the list', async () => {
    const { service, tx, hidden } = setup();
    await service.resolve(ADMIN, REPORT, { status: 'resolved', hideRecipe: true, reason: 'Wrong photo', reply: 'Hidden, thanks' }, NOW);
    expect(tx.hiddenRecipe.create.mock.calls[0][0]).toMatchObject({ data: { recipeId: 42, hiddenBy: ADMIN, reason: 'Wrong photo' } });
    expect(tx.recipeReport.updateMany.mock.calls[0][0]).toMatchObject({
      where: { recipeId: 42, status: 'open' }, data: { status: 'resolved', recipeHidden: true, reply: 'Hidden, thanks', resolvedBy: ADMIN },
    });
    expect(tx.auditEvent.create.mock.calls.map((call) => call[0].data.eventType))
      .toEqual(['admin.recipe_hidden', 'admin.recipe_report_resolved']);
    // Administrators read the audit log: it must not say who reported.
    expect(tx.auditEvent.create.mock.calls[1][0].data.targetUserId).toBeNull();
    expect(JSON.stringify(tx.auditEvent.create.mock.calls)).not.toContain(USER);
    expect(hidden.invalidate).toHaveBeenCalled();
    // Ch.133: the account whose report was closed gets a notice; the guest's report does not.
    expect(tx.notification.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ userId: USER, kind: 'report_closed', refId: REPORT, createdAt: NOW }),
    ]);
  });

  it('dismissing does not hide, and cannot be combined with hiding', async () => {
    const { service, tx, hidden } = setup();
    await service.resolve(ADMIN, REPORT, { status: 'dismissed', reason: 'Photo is right' }, NOW);
    expect(tx.recipeReport.update.mock.calls[0][0]).toMatchObject({ data: { status: 'dismissed', reply: null } });
    expect(tx.notification.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ userId: USER, refId: REPORT })]);
    expect(tx.hiddenRecipe.create).not.toHaveBeenCalled();
    expect(hidden.invalidate).not.toHaveBeenCalled();
    const error = await service.resolve(ADMIN, REPORT, { status: 'dismissed', hideRecipe: true, reason: 'x x' }).catch((e) => e);
    expect(error.getResponse().code).toBe('report_hide_needs_resolved');
  });

  it('a closed or unknown report cannot be resolved again', async () => {
    const closed = await setup({ report: { ...openReport, status: 'resolved' } }).service
      .resolve(ADMIN, REPORT, { status: 'resolved', reason: 'again' }).catch((e) => e);
    expect(closed.getResponse().code).toBe('report_closed');
    const missing = await setup({ report: null }).service.resolve(ADMIN, REPORT, { status: 'resolved', reason: 'gone' }).catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundException);
  });

  it('keeps the number of hidden recipes within what the ML service takes', async () => {
    const full = await setup({ hiddenCount: MAX_HIDDEN_RECIPES }).service.hide(ADMIN, 42, 'Wrong').catch((e) => e);
    expect(full.getResponse().code).toBe('hidden_recipes_full');
    const again = await setup({ alreadyHidden: true }).service.hide(ADMIN, 42, 'Wrong').catch((e) => e);
    expect(again.getResponse().code).toBe('recipe_already_hidden');
  });

  it('unhides with an audit event; an unhidden recipe is 404', async () => {
    const { service, tx, hidden } = setup({ alreadyHidden: true });
    await service.unhide(ADMIN, 42, 'Photo fixed upstream', NOW);
    expect(tx.auditEvent.create.mock.calls[0][0].data).toMatchObject({ eventType: 'admin.recipe_unhidden', metadata: { recipeId: 42 } });
    expect(hidden.invalidate).toHaveBeenCalled();
    const error = await setup().service.unhide(ADMIN, 42, 'nothing').catch((e) => e);
    expect(error.getResponse().code).toBe('recipe_not_hidden');
  });
});
