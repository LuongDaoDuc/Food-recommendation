import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeepLError } from './deepl-client';
import { TranslationDeps, TranslationService } from './translation.service';

const recipe = (id: number) => ({
  id, name: `dish ${id}`, description: 'nice', ingredients: ['salt'], ingredientLines: ['1 pinch salt'], steps: ['Mix.'],
});
const CHARS = 'dish 1'.length + 'nice'.length + 'salt'.length + '1 pinch salt'.length + 'Mix.'.length;

function setup(env: Record<string, string> = {}, deps: TranslationDeps = {}) {
  const rows = new Map<string, { recipeId: number; content: unknown; chars: number; createdAt: Date }>();
  const prisma = {
    recipeTranslation: {
      findMany: jest.fn(async ({ where }: { where: { recipeId: { in: number[] }; glossary: string } }) =>
        [...rows.values()].filter((r) => where.recipeId.in.includes(r.recipeId))),
      aggregate: jest.fn(async () => ({ _sum: { chars: [...rows.values()].reduce((n, r) => n + r.chars, 0) || null } })),
      upsert: jest.fn(async ({ create }: { create: { recipeId: number; content: unknown; chars: number } }) => {
        rows.set(String(create.recipeId), { ...create, createdAt: new Date() });
      }),
    },
  };
  const ml = { getRecipe: jest.fn(async (id: number) => {
    if (id === 404) throw new NotFoundException();
    return recipe(id);
  }) };
  const translate = jest.fn(deps.translate ?? (async (xml: string[]) => xml.map((x) => `vi ${x}`)));
  const config = new ConfigService({ DEEPL_AUTH_KEY: 'k:fx', TRANSLATION_GLOSSARY: '0', ...env });
  const service = new TranslationService(prisma as never, ml as never, config, { ...deps, translate });
  return { service, prisma, ml, translate, rows };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TranslationService (ch.117)', () => {
  it('is unavailable without DEEPL_AUTH_KEY and never calls DeepL', async () => {
    const { service, translate } = setup({ DEEPL_AUTH_KEY: '' });
    expect(await service.forRecipe(1, 'vi')).toEqual({ status: 'unavailable', reason: 'not_configured' });
    expect(translate).not.toHaveBeenCalled();
  });

  it('translates a recipe once, stores it and reads it back afterwards', async () => {
    const { service, translate, prisma } = setup();
    const first = await service.forRecipe(1, 'vi');
    expect(first.status).toBe('ready');
    expect(first.status === 'ready' && first.content.name.vi).toBe('vi dish 1');
    expect(prisma.recipeTranslation.upsert.mock.calls[0][0].create.chars).toBe(CHARS);
    await service.forRecipe(1, 'vi');
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('sends a recipe asked twice at once only once (single flight)', async () => {
    const { service, translate } = setup();
    await Promise.all([service.forRecipe(1, 'vi'), service.forRecipe(1, 'vi')]);
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('queues a meal plan\'s recipes and translates them in the background', async () => {
    const { service, translate } = setup();
    const first = await service.forRecipes([1, 2, 2], 'vi');
    expect([...first.values()].map((s) => s.status)).toEqual(['pending', 'pending']);
    await flush(); await flush(); await flush(); await flush();
    const later = await service.forRecipes([1, 2], 'vi');
    expect([...later.values()].map((s) => s.status)).toEqual(['ready', 'ready']);
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it('stops at the daily character cap and shows English', async () => {
    const { service, translate } = setup({ TRANSLATION_DAILY_CHARS: String(CHARS + 5) });
    expect((await service.forRecipe(1, 'vi')).status).toBe('ready');
    expect(await service.forRecipe(2, 'vi')).toEqual({ status: 'unavailable', reason: 'daily_limit' });
    expect(await service.forRecipe(3, 'vi')).toEqual({ status: 'unavailable', reason: 'daily_limit' });
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('stops after DeepL 456 (monthly limit) until the next UTC day', async () => {
    let now = Date.UTC(2026, 11, 17, 10);
    const { service, translate } = setup({}, {
      now: () => now,
      translate: async () => { throw new DeepLError(456, 'quota'); },
    });
    expect(await service.forRecipe(1, 'vi')).toEqual({ status: 'unavailable', reason: 'quota' });
    expect(await service.forRecipe(2, 'vi')).toEqual({ status: 'unavailable', reason: 'quota' });
    expect(translate).toHaveBeenCalledTimes(1);
    now = Date.UTC(2026, 11, 18, 0, 1);
    await service.forRecipe(2, 'vi');
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it('does not retry a failed recipe for a while, but other recipes go on', async () => {
    let fail = true;
    const { service } = setup({}, {
      translate: async (xml) => { if (fail) throw new DeepLError(503, 'down'); return xml; },
    });
    expect(await service.forRecipe(1, 'vi')).toEqual({ status: 'unavailable', reason: 'failed' });
    fail = false;
    expect(await service.forRecipe(1, 'vi')).toEqual({ status: 'unavailable', reason: 'failed' });
    expect((await service.forRecipe(2, 'vi')).status).toBe('ready');
  });

  it('passes the ML 404 of an unknown recipe through', async () => {
    const { service } = setup();
    await expect(service.forRecipe(404, 'vi')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers pending when the translation takes longer than the wait, and still stores it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { service, rows } = setup({}, { translate: async (xml) => { await gate; return xml; } });
    expect(await service.forRecipe(1, 'vi', 5)).toEqual({ status: 'pending' });
    release();
    await flush(); await flush();
    expect(rows.size).toBe(1);
  });
});
