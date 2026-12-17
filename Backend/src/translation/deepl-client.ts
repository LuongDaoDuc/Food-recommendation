/**
 * Ch.117: DeepL API calls (user choice: DeepL API Free). The key comes from DEEPL_AUTH_KEY; a Free key
 * ends in ":fx" and is served by api-free.deepl.com. Only recipe text (public Food.com data) is sent,
 * never anything about the person. Texts are sent as XML so that the number tags of number-mask.ts
 * stay as they are.
 */

import { NUMBER_TAG } from './number-mask';

export const DEEPL_MAX_TEXTS = 50;
/** DeepL accepts 128 KiB per request; the JSON body is kept well under it. */
export const DEEPL_MAX_BODY_BYTES = 100 * 1024;

export class DeepLError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function deeplHost(key: string): string {
  return key.trim().endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
}

/** Groups of texts that fit one request each, in order. */
export function batches(texts: readonly string[]): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const text of texts) {
    const size = Buffer.byteLength(JSON.stringify(text)) + 1;
    if (current.length && (current.length >= DEEPL_MAX_TEXTS || bytes + size > DEEPL_MAX_BODY_BYTES)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(text);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

/**
 * English XML texts translated into `target`, in the same order. Throws DeepLError with the HTTP status
 * on failure (456 = the monthly character limit is reached; 429 = too many requests).
 */
export async function translateXml(
  texts: readonly string[],
  key: string,
  options: { target?: string; context?: string; glossaryId?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<string[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const out: string[] = [];
  for (const group of batches(texts)) {
    const response = await fetchImpl(`${deeplHost(key)}/v2/translate`, {
      method: 'POST',
      headers: { Authorization: `DeepL-Auth-Key ${key.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: group,
        source_lang: 'EN',
        target_lang: options.target ?? 'VI',
        tag_handling: 'xml',
        ignore_tags: [NUMBER_TAG],
        ...(options.context ? { context: options.context } : {}),
        ...(options.glossaryId ? { glossary_id: options.glossaryId } : {}),
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
    if (!response.ok) throw new DeepLError(response.status, `DeepL answered ${response.status}`);
    const body = (await response.json()) as { translations?: { text: string }[] };
    if (!Array.isArray(body.translations) || body.translations.length !== group.length) {
      throw new DeepLError(502, 'DeepL answer does not match the request');
    }
    out.push(...body.translations.map((t) => t.text));
  }
  return out;
}

export async function deeplUsage(key: string, fetchImpl: typeof fetch = fetch): Promise<{ count: number; limit: number }> {
  const response = await fetchImpl(`${deeplHost(key)}/v2/usage`, {
    headers: { Authorization: `DeepL-Auth-Key ${key.trim()}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new DeepLError(response.status, `DeepL answered ${response.status}`);
  const body = (await response.json()) as { character_count: number; character_limit: number };
  return { count: body.character_count, limit: body.character_limit };
}
