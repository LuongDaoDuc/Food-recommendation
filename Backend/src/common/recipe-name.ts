/**
 * Same key as ML recommendation/dedup.normalized_name: lower case, non-ASCII
 * dropped, every run of non-alphanumerics -> one space, trimmed.
 */
export function recipeNameKey(name: string | null | undefined): string {
  if (typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
