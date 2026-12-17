/**
 * Ch.117: the texts of a recipe that are translated, and the stored translation built from DeepL's answer.
 * Every segment keeps its English source: the web shows a segment in Vietnamese only when the English
 * text it has is that source, so a changed catalogue text falls back to English, never to a stale or
 * misplaced translation. A segment whose numbers did not come back intact (templateFromXml null) also
 * stays English.
 */
import { RecipeDetail } from '../ml/ml.types';
import { fillNumbers, maskNumbers, MaskedText, templateFromXml } from './number-mask';

export interface TranslatedSegment {
  en: string;
  /** Vietnamese with the English numbers, or null (shown in English). */
  vi: string | null;
}

export interface TranslatedLine extends TranslatedSegment {
  /** Vietnamese with {k} for number k of `numbers`; the web puts scaled amounts in it. */
  template: string | null;
  numbers: string[];
}

export interface RecipeTranslationContent {
  name: TranslatedSegment;
  description: TranslatedSegment | null;
  ingredients: TranslatedSegment[];
  ingredientLines: TranslatedLine[] | null;
  steps: TranslatedSegment[];
}

export type RecipeText = Pick<RecipeDetail, 'name' | 'description' | 'ingredients' | 'steps'> & {
  ingredientLines?: string[] | null;
};

interface Source {
  texts: string[];
  /** English characters that go to DeepL (the daily cap counts them). */
  chars: number;
}

/** All texts of a recipe in a fixed order: name, description, ingredients, lines, steps. */
function allTexts(recipe: RecipeText): string[] {
  return [
    recipe.name,
    recipe.description ?? '',
    ...recipe.ingredients,
    ...(recipe.ingredientLines ?? []),
    ...recipe.steps,
  ].map((text) => String(text ?? ''));
}

/** The XML texts to send; empty texts are not sent. */
export function recipeSource(recipe: RecipeText): Source & { masked: MaskedText[] } {
  const texts = allTexts(recipe);
  const masked = texts.map(maskNumbers);
  const sent = texts.filter((text) => text.trim() !== '');
  return { texts, masked, chars: sent.reduce((n, text) => n + text.length, 0) };
}

export function textsToSend(source: { texts: string[]; masked: MaskedText[] }): string[] {
  return source.masked.filter((_, i) => source.texts[i].trim() !== '').map((m) => m.xml);
}

/** The stored content from the translated XML of `textsToSend` (same order). */
export function buildContent(
  recipe: RecipeText,
  source: { texts: string[]; masked: MaskedText[] },
  translatedXml: readonly string[],
): RecipeTranslationContent {
  let next = 0;
  const segments: TranslatedLine[] = source.texts.map((en, i) => {
    const masked = source.masked[i];
    if (en.trim() === '') return { en, vi: en, template: en, numbers: [] };
    const xml = translatedXml[next++];
    const template = typeof xml === 'string' ? templateFromXml(xml, masked) : null;
    const vi = template === null ? null : fillNumbers(template, masked.numbers).trim();
    return { en, vi: vi === '' ? null : vi, template: vi ? template : null, numbers: masked.numbers };
  });
  if (next !== translatedXml.length) throw new Error('Translation count does not match the recipe');
  const plain = ({ en, vi }: TranslatedLine): TranslatedSegment => ({ en, vi });
  let at = 0;
  const take = (n: number) => segments.slice(at, (at += n));
  const [name] = take(1);
  const [description] = take(1);
  const ingredients = take(recipe.ingredients.length).map(plain);
  const lines = recipe.ingredientLines ? take(recipe.ingredientLines.length) : null;
  const steps = take(recipe.steps.length).map(plain);
  return {
    name: plain(name),
    description: recipe.description ? plain(description) : null,
    ingredients,
    ingredientLines: lines,
    steps,
  };
}

function isSegment(value: unknown): value is TranslatedSegment {
  const s = value as TranslatedSegment;
  return !!s && typeof s.en === 'string' && (s.vi === null || typeof s.vi === 'string');
}

/** Stored JSON read back; anything malformed is null (translated again). */
export function parseContent(value: unknown): RecipeTranslationContent | null {
  const c = value as RecipeTranslationContent;
  if (!c || typeof c !== 'object' || !isSegment(c.name)) return null;
  if (c.description !== null && !isSegment(c.description)) return null;
  if (!Array.isArray(c.ingredients) || !c.ingredients.every(isSegment)) return null;
  if (!Array.isArray(c.steps) || !c.steps.every(isSegment)) return null;
  if (c.ingredientLines !== null && !(Array.isArray(c.ingredientLines) && c.ingredientLines.every(
    (l) => isSegment(l) && (l.template === null || typeof l.template === 'string')
      && Array.isArray(l.numbers) && l.numbers.every((n) => typeof n === 'string')))) return null;
  return c;
}
