import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MlClientService } from '../ml/ml-client.service';
import { PrismaService } from '../prisma/prisma.service';
import { DeepLError, translateXml } from './deepl-client';
import { ensureGlossary, glossaryName } from './glossary';
import {
  buildContent,
  parseContent,
  RecipeText,
  RecipeTranslationContent,
  recipeSource,
  textsToSend,
} from './recipe-segments';

/**
 * Ch.117: Vietnamese recipe text on demand (user choice: only recipes that are shown, DeepL API Free).
 *  - A recipe is translated once and stored in app.recipe_translations; later views read the row.
 *  - The recipe page waits for its translation (up to DETAIL_WAIT_MS); a meal plan's dishes are queued
 *    and translated one recipe at a time in the background while the page asks again.
 *  - Only the recipe's public text goes to DeepL, never anything about the person.
 *  - Spending is capped: TRANSLATION_DAILY_CHARS English characters per UTC day (default 30,000, about
 *    a thirtieth of the Free plan's 1,000,000 a month); DeepL's 456 (monthly limit reached) stops
 *    translating until the next UTC day. Whatever is not translated is shown in English.
 */

export type TranslationLanguage = 'vi';
export type TranslationUnavailable = 'not_configured' | 'daily_limit' | 'quota' | 'failed';

export type TranslationState =
  | { status: 'ready'; content: RecipeTranslationContent }
  | { status: 'pending' }
  | { status: 'unavailable'; reason: TranslationUnavailable };

export const DEFAULT_DAILY_CHARS = 30_000;
export const DETAIL_WAIT_MS = 12_000;
/** A recipe whose translation failed is not tried again before this (ML down, DeepL error...). */
export const RETRY_AFTER_MS = 10 * 60 * 1000;
export const MAX_QUEUE = 500;

class DailyLimitError extends Error {}

export interface TranslationDeps {
  translate?: (xml: string[], key: string, glossaryId?: string) => Promise<string[]>;
  glossary?: (key: string) => Promise<string>;
  now?: () => number;
}

/** Tests replace the DeepL calls and the clock through this token. */
export const TRANSLATION_DEPS = Symbol('TRANSLATION_DEPS');

function startOfUtcDay(now: number): Date {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);
  private readonly inflight = new Map<number, Promise<RecipeTranslationContent>>();
  private readonly queue: number[] = [];
  private readonly queued = new Set<number>();
  private readonly failedUntil = new Map<number, number>();
  private working = false;
  /** Set after DeepL's 456 or when today's cap is reached: no new translation before this time. */
  private blocked: { until: number; reason: 'daily_limit' | 'quota' } | null = null;
  private reservedChars = 0;
  private glossaryId: Promise<string> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ml: MlClientService,
    private readonly config: ConfigService,
    @Optional() @Inject(TRANSLATION_DEPS) private readonly deps: TranslationDeps = {},
  ) {
    this.deps = deps ?? {};
  }

  private key(): string | null {
    const key = this.config.get<string>('DEEPL_AUTH_KEY')?.trim();
    return key && this.config.get<string>('TRANSLATION', '1') !== '0' ? key : null;
  }

  private useGlossary(): boolean {
    return this.config.get<string>('TRANSLATION_GLOSSARY', '1') !== '0';
  }

  /** Glossary version of the rows that are used: rows of another glossary are translated again. */
  glossaryVersion(): string {
    return this.useGlossary() ? glossaryName() : 'none';
  }

  private dailyChars(): number {
    const raw = Number(this.config.get<string>('TRANSLATION_DAILY_CHARS', String(DEFAULT_DAILY_CHARS)));
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : DEFAULT_DAILY_CHARS;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Why nothing new can be translated now, or null. */
  private unavailable(): TranslationUnavailable | null {
    if (!this.key()) return 'not_configured';
    if (this.blocked && this.blocked.until > this.now()) return this.blocked.reason;
    this.blocked = null;
    return null;
  }

  private async stored(ids: number[], language: TranslationLanguage): Promise<Map<number, RecipeTranslationContent>> {
    const rows = await this.prisma.recipeTranslation.findMany({
      where: { recipeId: { in: ids }, language, glossary: this.glossaryVersion() },
      select: { recipeId: true, content: true },
    });
    const out = new Map<number, RecipeTranslationContent>();
    for (const row of rows) {
      const content = parseContent(row.content);
      if (content) out.set(row.recipeId, content);
    }
    return out;
  }

  private stateWithoutRow(id: number): TranslationState {
    const reason = this.unavailable();
    if (reason) return { status: 'unavailable', reason };
    if ((this.failedUntil.get(id) ?? 0) > this.now()) return { status: 'unavailable', reason: 'failed' };
    return { status: 'pending' };
  }

  /**
   * One recipe, translated now if needed and waited for up to `waitMs`; `pending` when it takes longer
   * (the translation goes on and is stored). A recipe the ML service does not know throws its 404.
   */
  async forRecipe(id: number, language: TranslationLanguage, waitMs = DETAIL_WAIT_MS): Promise<TranslationState> {
    const row = (await this.stored([id], language)).get(id);
    if (row) return { status: 'ready', content: row };
    const state = this.stateWithoutRow(id);
    if (state.status !== 'pending') return state;
    const work = this.translate(id, language);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), waitMs); });
    try {
      const result = await Promise.race([work, timeout]);
      if (result === 'timeout') return { status: 'pending' };
      return { status: 'ready', content: result };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 404) throw error;
      return this.stateWithoutRow(id);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Several recipes (a meal plan): stored ones now, the others queued in the background. */
  async forRecipes(ids: number[], language: TranslationLanguage): Promise<Map<number, TranslationState>> {
    const unique = [...new Set(ids)];
    const rows = await this.stored(unique, language);
    const out = new Map<number, TranslationState>();
    for (const id of unique) {
      const row = rows.get(id);
      if (row) {
        out.set(id, { status: 'ready', content: row });
        continue;
      }
      const state = this.stateWithoutRow(id);
      if (state.status === 'pending') this.enqueue(id, language);
      out.set(id, state);
    }
    return out;
  }

  private enqueue(id: number, language: TranslationLanguage): void {
    if (this.queued.has(id) || this.inflight.has(id) || this.queue.length >= MAX_QUEUE) return;
    this.queued.add(id);
    this.queue.push(id);
    if (!this.working) void this.work(language);
  }

  private async work(language: TranslationLanguage): Promise<void> {
    this.working = true;
    try {
      while (this.queue.length) {
        const id = this.queue.shift() as number;
        try {
          if (!this.unavailable()) await this.translate(id, language);
        } catch {
          // Already logged; the recipe stays English and is tried again after RETRY_AFTER_MS.
        } finally {
          this.queued.delete(id);
        }
      }
    } finally {
      this.working = false;
    }
  }

  /** Single flight per recipe: a recipe asked twice is sent to DeepL once. */
  private translate(id: number, language: TranslationLanguage): Promise<RecipeTranslationContent> {
    const running = this.inflight.get(id);
    if (running) return running;
    const work = this.translateNow(id, language).finally(() => this.inflight.delete(id));
    this.inflight.set(id, work);
    return work;
  }

  private async translateNow(id: number, language: TranslationLanguage): Promise<RecipeTranslationContent> {
    const key = this.key();
    if (!key) throw new Error('DEEPL_AUTH_KEY is not set');
    let reserved = 0;
    try {
      const recipe: RecipeText = await this.ml.getRecipe(id);
      const source = recipeSource(recipe);
      const today = await this.prisma.recipeTranslation.aggregate({
        _sum: { chars: true },
        where: { createdAt: { gte: startOfUtcDay(this.now()) } },
      });
      if ((today._sum.chars ?? 0) + this.reservedChars + source.chars > this.dailyChars()) {
        throw new DailyLimitError('daily translation limit reached');
      }
      reserved = source.chars;
      this.reservedChars += reserved;
      const glossaryId = this.useGlossary() ? await this.glossary(key) : undefined;
      const xml = await (this.deps.translate
        ? this.deps.translate(textsToSend(source), key, glossaryId)
        : translateXml(textsToSend(source), key, { glossaryId }));
      const content = buildContent(recipe, source, xml);
      const data = {
        recipeId: id, language, glossary: this.glossaryVersion(),
        content: content as object, chars: source.chars,
      };
      await this.prisma.recipeTranslation.upsert({
        where: { recipeId_language_glossary: { recipeId: id, language, glossary: data.glossary } },
        create: data,
        update: { content: data.content, chars: data.chars },
      });
      this.failedUntil.delete(id);
      return content;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 404) throw error;
      const nextDay = startOfUtcDay(this.now()).getTime() + 24 * 60 * 60 * 1000;
      if (error instanceof DailyLimitError) {
        this.blocked = { until: nextDay, reason: 'daily_limit' };
      } else if (error instanceof DeepLError && error.status === 456) {
        this.blocked = { until: nextDay, reason: 'quota' };
        this.logger.warn('DeepL monthly character limit reached; recipes are shown in English.');
      } else {
        if (this.failedUntil.size > 10_000) this.failedUntil.clear();
        this.failedUntil.set(id, this.now() + RETRY_AFTER_MS);
        this.logger.warn(`Recipe translation failed (${error instanceof DeepLError ? `DeepL ${error.status}` : error instanceof Error ? error.name : 'unknown'}).`);
      }
      throw error;
    } finally {
      this.reservedChars -= reserved;
    }
  }

  private glossary(key: string): Promise<string> {
    if (!this.glossaryId) {
      this.glossaryId = (this.deps.glossary ? this.deps.glossary(key) : ensureGlossary(key)).catch((error: unknown) => {
        this.glossaryId = null;
        throw error;
      });
    }
    return this.glossaryId;
  }
}
