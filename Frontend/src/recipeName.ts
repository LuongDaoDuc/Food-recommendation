/**
 * Ch.148: Food.com recipe names lost their apostrophes and are lower case
 * ("japanese mum s chicken", "tortilla soup ii"); the pages capitalise each
 * word, which gave "Mum S" and "Ii". Put the apostrophe back for 's and n't
 * and write roman numerals in capitals. Idempotent; other text is unchanged.
 */
const POSSESSIVE = /\b([a-z]{2,}) s\b/gi;
const NEGATION = /\b(don|can|won|isn|doesn|didn|ain) t\b/gi;
const ROMAN = /\b(ii|iii|iv|vi|vii|viii|ix|xi|xii)\b/gi;

export function tidyRecipeName(name: string): string {
  return name
    .replace(POSSESSIVE, "$1's")
    .replace(NEGATION, "$1't")
    .replace(ROMAN, (numeral) => numeral.toUpperCase());
}

/**
 * JSON.parse reviver: recipe names are `recipeName`, or `name` on an object
 * that is a recipe (it has `minutes` or `recipeId`).
 */
export function reviveRecipeNames(this: unknown, key: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (key === 'recipeName') return tidyRecipeName(value);
  if (key === 'name' && this !== null && typeof this === 'object' && ('minutes' in this || 'recipeId' in this)) {
    return tidyRecipeName(value);
  }
  return value;
}
