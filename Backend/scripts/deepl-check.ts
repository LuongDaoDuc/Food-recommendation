/**
 * Read-only check of the DeepL API key (ch.117): which host the key belongs to, whether Vietnamese is a
 * target language, and the character count/limit of the current period. Never prints the key; translates
 * nothing (no characters used).
 *
 *   (Backend)  npx ts-node --transpile-only scripts/deepl-check.ts [output.json]
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

async function main() {
  const key = process.env.DEEPL_AUTH_KEY?.trim();
  if (!key) throw new Error('DEEPL_AUTH_KEY is not set');
  const free = key.endsWith(':fx');
  const host = free ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const headers = { Authorization: `DeepL-Auth-Key ${key}` };
  const get = async (path: string) => {
    const response = await fetch(`${host}${path}`, { headers });
    return { status: response.status, body: response.ok ? await response.json() : null };
  };
  const usage = await get('/v2/usage');
  const targets = await get('/v2/languages?type=target');
  const sources = await get('/v2/languages?type=source');
  const list = (r: { body: unknown }) => (Array.isArray(r.body) ? (r.body as { language: string; name: string }[]) : []);
  const result = {
    checkedAt: new Date().toISOString(),
    keyIsFree: free,
    host,
    usage: { status: usage.status, ...(usage.body as object | null) },
    targetLanguages: { status: targets.status, count: list(targets).length },
    vietnameseTarget: list(targets).find((l) => l.language.toUpperCase().startsWith('VI')) ?? null,
    englishSource: list(sources).find((l) => l.language.toUpperCase() === 'EN') ?? null,
  };
  const out = process.argv[2];
  if (out) writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result, null, 1));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
