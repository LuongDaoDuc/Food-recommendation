/**
 * Ch.117: numbers are never translated. Every number of a recipe text (with its fraction, range and a
 * temperature or inch mark written on it) is sent inside <x i="k">…</x>, with ignore_tags=x: DeepL
 * sees the number, so it does not add one of its own ("1 cup" stayed "1 1 cốc" with empty tags), and
 * cannot change or convert it (the ch.96 trial: envit5 turned °F into C and changed oz/inch amounts).
 * The translation comes back as a template with {k} where the numbers were; fillNumbers puts the
 * original numbers back (or scaled ones).
 */

const FRACTION = '[¼½¾⅐-⅞]';
/** "1 1/2", "1 3 / 4", "3/4", "1½", "2,400", "0.5". Fractions first, so "1/2" is not "1" then "/2". */
const NUMBER = String.raw`(?:\d+ \d+ ?\/ ?\d+|\d+ ?\/ ?\d+|\d+(?:[.,]\d+)*(?: ?${FRACTION})?|${FRACTION})`;
/** "1 -2", "2-3", "1/8-1/4" stay one span ("23 to 25" is two, so "to" is translated); "350°", "350°F", "9-inch", '9"' keep their mark. */
const SPAN = new RegExp(
  String.raw`${NUMBER}(?: ?(?:-|–) ?${NUMBER})?(?: ?°(?: ?[FC](?![A-Za-z]))?|-inch(?![A-Za-z])|["”″])?`, 'g');

export const NUMBER_TAG = 'x';

export interface MaskedText {
  /** XML text for the translator: special characters escaped, numbers as <x i="k">number</x>. */
  xml: string;
  /** The numbers in order, as written. */
  numbers: string[];
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeXml(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function maskNumbers(text: string): MaskedText {
  const numbers: string[] = [];
  let xml = '';
  let last = 0;
  for (const match of text.matchAll(SPAN)) {
    const start = match.index ?? 0;
    // A digit glued to letters ("7up", "v8", "a1") is part of a name, not an amount.
    if (/[A-Za-z]$/.test(text.slice(0, start)) || /^[A-Za-z]/.test(text.slice(start + match[0].length))) continue;
    xml += escapeXml(text.slice(last, start)) + `<${NUMBER_TAG} i="${numbers.length}">${escapeXml(match[0])}</${NUMBER_TAG}>`;
    numbers.push(match[0]);
    last = start + match[0].length;
  }
  return { xml: xml + escapeXml(text.slice(last)), numbers };
}

/** Digits outside the number tags (part of a name such as "7up"), sorted. */
function digitsOutside(xml: string): string {
  return (xml.replace(/<x\s+i="\d+"\s*>[\s\S]*?<\/x>/g, ' ').match(/\d+/g) ?? []).sort().join();
}

/**
 * The translated XML as a template ({k} for number k), or null when a number tag is missing, repeated,
 * unknown or holds another number, digits outside the tags differ from the English text (the
 * translator added a number) or another tag came back: such a translation is not used.
 */
export function templateFromXml(xml: string, masked: MaskedText): string | null {
  const numbers = masked.numbers;
  if (digitsOutside(xml) !== digitsOutside(masked.xml)) return null;
  const seen = new Set<number>();
  let broken = false;
  // Braces of the text itself would read as placeholders: written as {{ and }} first.
  const tagged = xml.replace(/[{}]/g, (brace) => brace + brace).replace(
    /<x\s+i="(\d+)"\s*>([\s\S]*?)<\/x>|<\/?[^>]*>/g,
    (tag, index?: string, inner?: string) => {
      if (index === undefined) {
        broken = true;
        return '';
      }
      const k = Number(index);
      if (k >= numbers.length || seen.has(k) || unescapeXml((inner ?? '').replace(/([{}])\1/g, '$1')) !== numbers[k]) {
        broken = true;
      }
      seen.add(k);
      return `\u0000${k}\u0000`;
    });
  if (broken || seen.size !== numbers.length) return null;
  // "350°" means °F in Food.com, but the recipe does not say so: a unit the translator wrote after it
  // ("350° F") is removed, units are never guessed.
  const text = unescapeXml(tagged).replace(/\u0000(\d+)\u0000\s*(?:độ\s*)?[FC](?![\p{L}])/gu,
    (all, k: string) => (numbers[Number(k)].endsWith('°') ? `\u0000${k}\u0000` : all));
  // Vietnamese writes a space between a number and a word; the translator sometimes drops it at a tag.
  return text
    .replace(/(\p{L})\u0000(\d+)\u0000/gu, '$1 \u0000$2\u0000')
    .replace(/\u0000(\d+)\u0000(\p{L})/gu, '\u0000$1\u0000 $2')
    .replace(/\u0000(\d+)\u0000/g, '{$1}');
}

/** The template with its numbers; `numbers[k]` may be a scaled amount. */
export function fillNumbers(template: string, numbers: readonly string[]): string {
  return template.replace(/\{\{|\}\}|\{(\d+)\}/g, (all, k?: string) =>
    k === undefined ? all[0] : numbers[Number(k)] ?? all);
}
