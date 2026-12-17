import { createHash } from 'node:crypto';
import { deeplHost, DeepLError } from './deepl-client';

/**
 * Ch.117: DeepL glossary EN -> VI, chosen by hand (Claude) from errors read in the dev trial (30 recipes of
 * seed 20261214), not from the held-out sample. Each entry fixes a term DeepL translated wrongly there:
 *   clove(s)       "6 cloves" (the spice) became "6 tép" (garlic cloves); garlic lines are listed too so
 *                  "3 cloves garlic" stays "tép tỏi"
 *   apple cider    became "rượu táo" (an alcohol); in US recipes it is unfiltered apple juice; "cider"
 *                  alone too (cider vinegar listed so it stays "giấm táo")
 *   buttermilk     became "sữa chua" (yogurt)
 *   baking soda    became "bột nở" like baking powder
 *   cumin          became "thì là", the same word as dill
 *   ginger ale     became "nước gừng" (ginger water); it is a soft drink
 * The English word is kept in brackets where Vietnamese has no common name, so the reader can find it.
 */
export const GLOSSARY_EN_VI: readonly (readonly [string, string])[] = [
  ['clove', 'đinh hương'],
  ['cloves', 'đinh hương'],
  ['whole cloves', 'đinh hương nguyên nụ'],
  ['ground cloves', 'bột đinh hương'],
  ['garlic clove', 'tép tỏi'],
  ['garlic cloves', 'tép tỏi'],
  ['clove garlic', 'tép tỏi'],
  ['cloves garlic', 'tép tỏi'],
  ['clove of garlic', 'tép tỏi'],
  ['cloves of garlic', 'tép tỏi'],
  ['apple cider', 'nước táo ép (apple cider)'],
  ['cider', 'nước táo ép (cider)'],
  ['apple cider vinegar', 'giấm táo'],
  ['cider vinegar', 'giấm táo'],
  ['buttermilk', 'sữa bơ (buttermilk)'],
  ['baking soda', 'muối nở (baking soda)'],
  ['baking powder', 'bột nở (baking powder)'],
  ['cumin', 'thì là Ai Cập (cumin)'],
  ['ground cumin', 'bột thì là Ai Cập (cumin)'],
  ['dill', 'thì là'],
  ['ginger ale', 'nước ngọt gừng (ginger ale)'],
];

const PREFIX = 'frs-en-vi-';

export function glossaryName(entries = GLOSSARY_EN_VI): string {
  const tsv = entries.map(([en, vi]) => `${en}\t${vi}`).join('\n');
  return PREFIX + createHash('sha256').update(tsv).digest('hex').slice(0, 12);
}

/**
 * The id of the DeepL glossary for these entries, created when missing. Older glossaries of this app (same
 * prefix, other entries) are deleted; glossaries with other names are left alone.
 */
export async function ensureGlossary(key: string, entries = GLOSSARY_EN_VI, fetchImpl: typeof fetch = fetch): Promise<string> {
  const host = deeplHost(key);
  const headers = { Authorization: `DeepL-Auth-Key ${key.trim()}` };
  const name = glossaryName(entries);
  const list = await fetchImpl(`${host}/v2/glossaries`, { headers, signal: AbortSignal.timeout(15_000) });
  if (!list.ok) throw new DeepLError(list.status, `DeepL answered ${list.status}`);
  const { glossaries } = (await list.json()) as { glossaries: { glossary_id: string; name: string; ready: boolean }[] };
  let id = glossaries.find((g) => g.name === name)?.glossary_id;
  for (const old of glossaries.filter((g) => g.name.startsWith(PREFIX) && g.name !== name)) {
    await fetchImpl(`${host}/v2/glossaries/${old.glossary_id}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(15_000) });
  }
  if (!id) {
    const created = await fetchImpl(`${host}/v2/glossaries`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, source_lang: 'en', target_lang: 'vi', entries_format: 'tsv',
        entries: entries.map(([en, vi]) => `${en}\t${vi}`).join('\n'),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!created.ok) throw new DeepLError(created.status, `DeepL answered ${created.status}`);
    id = ((await created.json()) as { glossary_id: string }).glossary_id;
  }
  return id;
}
