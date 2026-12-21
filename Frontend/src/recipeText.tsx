/**
 * Ch.117: recipe text in Vietnamese (machine translation, DeepL), only for recipes that are shown: the
 * recipe page, and the dishes of a meal plan. In English nothing is asked for.
 *
 * A translation is used only next to the English text it was made for (`en`): when the catalogue text
 * differs, or a line could not be translated safely (vi null), the English text is shown. Numbers come
 * from the English text, or are the recalculated amounts of amounts.ts; the translator never writes them.
 * Ingredient lines also show the English line, because allergies are checked against it.
 */
import { useQueries, useQuery } from '@tanstack/react-query';
import { ReactNode } from 'react';
import { RecipeTranslation, recipeApi } from './api/endpoints';
import { scaledAmount } from './amounts';
import { tidyRecipeName } from './recipeName';
import { t, useLang } from './i18n';

/** While a translation is being made, ask again this often, at most this many times. */
const POLL_MS = 3000;
const POLL_TRIES = 40;

export interface RecipeText {
  /** Vietnamese for this English text (name, description, ingredient name, step), or null. */
  text(en: string): string | null;
  /** Vietnamese for this ingredient line; `factor` recalculates its amount as amounts.ts does. */
  line(en: string, factor?: number): string | null;
  status: RecipeTranslation['status'] | 'off';
  reason: RecipeTranslation['reason'];
}

const OFF: RecipeText = { text: () => null, line: () => null, status: 'off', reason: null };

function fill(template: string, numbers: readonly string[]): string {
  return template.replace(/\{\{|\}\}|\{(\d+)\}/g, (all, k?: string) =>
    k === undefined ? all[0] : numbers[Number(k)] ?? all);
}

export function recipeText(translation: RecipeTranslation | undefined): RecipeText {
  if (!translation) return { ...OFF, status: 'pending' };
  const content = translation.content;
  if (translation.status !== 'ready' || !content) {
    return { ...OFF, status: translation.status, reason: translation.reason };
  }
  const texts = new Map<string, string>();
  for (const s of [content.name, content.description, ...content.ingredients, ...content.steps]) {
    if (s && s.vi) texts.set(s.en, s.vi);
  }
  // Ch.148: names reach the pages tidied (recipeName.ts); look them up either way.
  if (content.name?.vi) texts.set(tidyRecipeName(content.name.en), content.name.vi);
  const lines = new Map((content.ingredientLines ?? []).map((l) => [l.en, l]));
  return {
    status: 'ready',
    reason: null,
    text: (en) => texts.get(en) ?? null,
    line: (en, factor) => {
      const l = lines.get(en);
      if (!l || !l.vi || l.template === null) return null;
      if (factor === undefined || factor === 1) return l.vi;
      const amount = scaledAmount(en, factor);
      if (amount === null) return l.vi;
      // The recalculated amount replaces the line's only number, which starts the line.
      if (l.numbers.length !== 1 || !en.trim().startsWith(l.numbers[0])) return null;
      return fill(l.template, [amount]);
    },
  };
}

/** One recipe (the recipe page, the ingredients of a dish). */
export function useRecipeText(id: number, enabled = true): RecipeText {
  const vi = useLang() === 'vi';
  const query = useQuery({
    queryKey: ['recipe-vi', id],
    queryFn: () => recipeApi.translation(id),
    enabled: vi && enabled && Number.isInteger(id),
    staleTime: Infinity,
    retry: false,
    refetchInterval: (q) => (q.state.data?.status === 'pending' && q.state.dataUpdateCount < POLL_TRIES ? POLL_MS : false),
  });
  if (!vi) return OFF;
  if (query.isError) return { ...OFF, status: 'unavailable', reason: 'failed' };
  return recipeText(query.data);
}

/** Dish names of a meal plan; dishes not translated yet are asked for again. */
/** As MAX_TRANSLATION_IDS of the Backend. */
const MAX_NAMES = 60;

export function useRecipeNames(ids: number[]): (id: number, en: string) => string | null {
  const vi = useLang() === 'vi';
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  // Ch.166: one request takes MAX_NAMES ids; a long meal plan has more dishes (before, the rest stayed English).
  const parts = Array.from({ length: Math.ceil(unique.length / MAX_NAMES) }, (_, i) => unique.slice(i * MAX_NAMES, (i + 1) * MAX_NAMES));
  const queries = useQueries({
    queries: parts.map((part) => ({
      queryKey: ['recipe-vi-names', part.join(',')],
      queryFn: () => recipeApi.translations(part),
      enabled: vi,
      staleTime: Infinity,
      retry: false,
      refetchInterval: (q: { state: { data?: { items: RecipeTranslation[] }; dataUpdateCount: number } }) => (
        q.state.data?.items.some((i) => i.status === 'pending') && q.state.dataUpdateCount < POLL_TRIES ? POLL_MS : false),
    })),
  });
  const items = queries.flatMap((query) => query.data?.items ?? []);
  if (!vi || items.length === 0) return () => null;
  const byId = new Map(items.map((item) => [item.id, recipeText(item)]));
  return (id, en) => byId.get(id)?.text(en) ?? null;
}

/** Vietnamese text marked as such, or the English text marked as English. */
export function Shown({ vi, en }: { vi: string | null; en: string }): ReactNode {
  return vi === null ? <span lang="en">{en}</span> : <span lang="vi">{vi}</span>;
}

/** An ingredient line: Vietnamese with the English line next to it (allergies), or English only. */
export function IngredientItem({ vi, en }: { vi: string | null; en: string }) {
  if (vi === null) return <li lang="en">{en}</li>;
  return <li><span lang="vi">{vi}</span> <span className="muted small" lang="en">({en})</span></li>;
}

/** Under a translated recipe: what the text is, and why some of it may still be English. */
export function TranslationNote({ text }: { text: RecipeText }) {
  if (text.status === 'off') return null;
  if (text.status === 'pending') {
    return <p className="muted small" data-translation="pending" role="status">{t('Translating the recipe into Vietnamese…')}</p>;
  }
  if (text.status === 'unavailable') {
    return (
      <p className="muted small" data-translation="unavailable">
        {text.reason === 'not_configured'
          ? t('Recipe text is shown in English: translation is not set up on this server.')
          : text.reason === 'daily_limit' || text.reason === 'quota'
            ? t('Recipe text is shown in English: the translation limit has been reached. Try again tomorrow.')
            : t('Recipe text is shown in English: the translation failed. Try again later.')}
      </p>
    );
  }
  return (
    <p className="muted small" data-translation="ready">
      {t('Recipe text machine-translated from English by DeepL and not checked by a person.')}{' '}
      {t('Each ingredient line also shows the English original: check it if you must avoid an ingredient.')}
    </p>
  );
}
