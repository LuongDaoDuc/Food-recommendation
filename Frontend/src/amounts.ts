/**
 * Ingredient amounts for the servings in a meal plan (ch.75).
 *
 * Recipe lines give amounts for the whole recipe. A line is only recalculated
 * when its one amount is unmistakable: a number at the start and no other
 * number anywhere. Everything else keeps its own words and is listed as an
 * amount for the whole recipe. Units are never guessed or converted.
 * Measured on every recipe by scripts/amount-scaling-audit.mjs.
 */

const NUMBER = String.raw`(?:\d+ \d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)`;
/** "1 1/2 cups flour", "1 -2 teaspoon oil" (the dataset's way to write a range). */
const LINE = new RegExp(`^(${NUMBER})(?: ?- ?(${NUMBER}))? +(\\D+)$`);

const NUMBER_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|half|quarter|third|couple|few|several';
/** A second amount in words, or an amount per something else. */
const SECOND_AMOUNT = new RegExp(
  String.raw`\b(?:${NUMBER_WORD}|plus|each|per|percent)\b|(?:\b(?:and|with|or)|&) an?\b|[¼-¾⅐-⅞%]`, 'i');
/** "half-and-half" is a kind of cream and "dozen" can be the unit, so neither is a second amount. */
const NOT_AN_AMOUNT = /\bhalf(?: ?-? ?(?:and|&|n) ?-? ?)half\b|^dozen\b/gi;

/** The number is a size, a time or part of a name: 9 inch crust, 5 spice powder, 7 up. */
const NOT_A_QUANTITY = /^(?:["”″'x]|-|(?:inch|inches|cm|mm|centimeters?|minutes?|mins?|hours?|days?|degrees?|spice|up|grain|bean|layer|ply|star)\b)/i;
/** Things used for cooking, not eaten; nobody needs 3/4 of a pan. */
const EQUIPMENT = /\b(?:pans?|skillet|baking (?:dish|sheet)|casserole dish|(?:pie|serving) (?:plate|dish)|foil|parchment|waxed paper|skewers?|toothpicks?|sticks? wooden|wooden sticks?|popsicle sticks?|twine|string|cheesecloth|ziploc|paper (?:towels?|liners?|cups?))\b/i;
const MEASURE = String.raw`(?:fluid )?(?:ounces?|oz|lbs?|pounds?|grams?|g|kg|kilograms?|ml|milliliters?|l|liters?|litres?|quarts?|pints?|gallons?)`;
const STARTS_WITH_MEASURE = new RegExp(`^${MEASURE}\\b`, 'i');
/** "6 ounce can": the number is the size of the can, and how many cans is not said. */
const SIZE_OF_CONTAINER = new RegExp(
  `^${MEASURE}\\b.*\\b(?:cans?|packages?|packets?|pkgs?|jars?|bags?|box(?:es)?|bottles?|containers?|cartons?|envelopes?|tubes?|tins?|blocks?|loaf|loaves|tubs?)\\b`, 'i');
/** "4 ounce fillets", not "4 ounces": probably the size of one piece. */
const SINGULAR_WEIGHT = /^(?:ounce|pound|gram)\b/i;
const METRIC = /^(?:g|kg|ml|cl|dl|l|grams?|kilograms?|milliliters?|millilitres?|liters?|litres?)\b/i;

/** Kitchen fractions; a fraction with another denominator is more likely a ratio (80/20 beef). */
const DENOMINATORS = [2, 3, 4, 5, 6, 8, 16];

function parseNumber(text: string): number | null {
  if (/^0\d/.test(text)) return null; // "00 flour"
  const parts = text.split(' ');
  const fraction = parts[parts.length - 1].split('/');
  if (fraction.length === 1) return Number(text) > 0 ? Number(text) : null;
  const [top, bottom] = fraction.map(Number);
  if (top <= 0 || top >= bottom || !DENOMINATORS.includes(bottom)) return null;
  return (parts.length === 2 ? Number(parts[0]) : 0) + top / bottom;
}

const FRACTIONS: Array<[number, string]> = [
  [0, ''], [1 / 8, '1/8'], [1 / 4, '1/4'], [1 / 3, '1/3'], [3 / 8, '3/8'], [1 / 2, '1/2'],
  [5 / 8, '5/8'], [2 / 3, '2/3'], [3 / 4, '3/4'], [7 / 8, '7/8'], [1, ''],
];

/** The nearest kitchen fraction when it is within 1 % of the value, otherwise null. */
function asFraction(value: number): string | null {
  const whole = Math.floor(value);
  let best: [number, string] = FRACTIONS[0];
  for (const entry of FRACTIONS) {
    if (Math.abs(whole + entry[0] - value) < Math.abs(whole + best[0] - value)) best = entry;
  }
  const [part, text] = best;
  if (whole + part === 0 || Math.abs(whole + part - value) > value * 0.01) return null;
  if (text === '') return String(whole + part);
  return whole > 0 ? `${whole} ${text}` : text;
}

function asDecimal(value: number): string {
  if (value < 1) return String(Number(value.toPrecision(2)));
  if (value < 10) return String(Number(value.toFixed(2)));
  return String(Number(value.toFixed(value < 100 ? 1 : 0)));
}

/** One amount, or both ends of a range, as kitchen fractions if all of them can be, otherwise as decimals. */
export function formatAmounts(values: number[], metric = false): string {
  const fractions = metric ? [null] : values.map(asFraction);
  const shown = fractions.includes(null) ? values.map(asDecimal) : fractions;
  return [...new Set(shown)].join(' to ');
}
/** The line with its amount × factor, or null when the amount cannot be read safely. */
export function scaleLine(line: string, factor: number): string | null {
  const match = LINE.exec(line.trim());
  if (!match) return null;
  const [, first, last, rest] = match;
  const low = parseNumber(first);
  const high = last === undefined ? null : parseNumber(last);
  if (low === null || (last !== undefined && high === null)) return null;
  if (SECOND_AMOUNT.test(rest.replace(NOT_AN_AMOUNT, ' '))) return null;
  if (NOT_A_QUANTITY.test(rest) || EQUIPMENT.test(rest) || SIZE_OF_CONTAINER.test(rest)) return null;
  if (low > 1 && SINGULAR_WEIGHT.test(rest)) return null;
  // "4 -5 ounce chicken breasts" can be 4 pieces of 5 ounces, "1 -14 ounce can" is one can.
  if (high !== null && (high <= low || high > low * 4 || STARTS_WITH_MEASURE.test(rest))) return null;

  const ends = (high === null ? [low] : [low, high]).map((value) => value * factor);
  return `${formatAmounts(ends, METRIC.test(rest))} ${rest}`;
}

/**
 * Ch.117: only the recalculated amount of scaleLine ("1 1/2"), to put into a translated line, or null
 * when scaleLine leaves the line as it is.
 */
export function scaledAmount(line: string, factor: number): string | null {
  const scaled = scaleLine(line, factor);
  const rest = LINE.exec(line.trim())?.[3];
  return scaled === null || rest === undefined ? null : scaled.slice(0, scaled.length - rest.length - 1);
}

const AMOUNT = new RegExp(
  String.raw`[\d¼-¾⅐-⅞]|\b(?:${NUMBER_WORD}|an?|some|pinch|pinches|dash|dashes|cups?|cans?|packages?|jars?|bags?|bottles?|box|slices?|cloves?|bunch|handful|sprigs?|teaspoons?|tablespoons?|${MEASURE})\b`, 'i');

export interface PortionLines {
  /** Amounts for the portion, and lines without any amount ("salt"). */
  portion: string[];
  /** Lines that could not be recalculated: still for the whole recipe. */
  wholeRecipe: string[];
  /** How many lines of `portion` were recalculated. */
  scaled: number;
  /** The recipe's own line behind each line of `portion` (ch.117: to find its translation). */
  portionFrom: string[];
}

/** Split a recipe's lines for `servings` eaten out of `recipeServings`. */
export function portionLines(lines: string[], servings: number, recipeServings: number): PortionLines {
  const result: PortionLines = { portion: [], wholeRecipe: [], scaled: 0, portionFrom: [] };
  for (const line of lines) {
    const scaled = scaleLine(line, servings / recipeServings);
    if (scaled !== null) {
      result.portion.push(scaled);
      result.portionFrom.push(line);
      result.scaled += 1;
    } else if (AMOUNT.test(line)) {
      result.wholeRecipe.push(line);
    } else {
      result.portion.push(line);
      result.portionFrom.push(line);
    }
  }
  return result;
}
