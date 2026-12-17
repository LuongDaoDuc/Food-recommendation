/**
 * Ch.117 trial: DeepL API Free on recipe text, with every number masked (src/translation/number-mask.ts).
 *
 * Input: the segments of a translation_trial_*.json file (rows: id, kind, src), by default the 610
 * segments of the 30 recipes envit5 translated at ch.96, so the two can be read side by side; or
 * SAMPLE=<translation_sample json> SEED=<n> N=<recipes> for a new sample of recipes.
 * Checks per segment (machine checks only; meaning is judged by reading):
 *   template   every number tag came back once (else the segment would show in English)
 *   numbers    filled text has exactly the numbers of the English text (true by construction)
 *   unitSwitch a unit of the other system appears in the Vietnamese text (°C for °F, gam for ounce...)
 *   unchanged  the Vietnamese text equals the English one
 * Characters billed: /v2/usage before and after.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/translation-deepl-trial.ts <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import { deeplUsage, translateXml } from '../src/translation/deepl-client';
import { ensureGlossary, glossaryName } from '../src/translation/glossary';
import { fillNumbers, maskNumbers, templateFromXml } from '../src/translation/number-mask';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const ASSETS = join(__dirname, '..', '..', 'Report', 'report_assets');

interface Segment { id: number; kind: string; src: string; envit5?: string }

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function segments(): { segments: Segment[]; source: string } {
  if (process.env.SAMPLE) {
    const sample = JSON.parse(readFileSync(process.env.SAMPLE, 'utf8')) as { recipes: Record<string, unknown>[] };
    const random = mulberry32(Number(process.env.SEED));
    // Recipes already read in the dev trial (EXCLUDE=<trial json>) are left out of a held-out sample.
    const seen = new Set(process.env.EXCLUDE
      ? (JSON.parse(readFileSync(process.env.EXCLUDE, 'utf8')) as { rows: { id: number }[] }).rows.map((r) => r.id) : []);
    const recipes = [...sample.recipes].filter((r) => !seen.has(Number(r.id))).map((r) => ({ r, k: random() })).sort((a, b) => a.k - b.k)
      .slice(0, Number(process.env.N ?? 30)).map((x) => x.r);
    const out: Segment[] = [];
    for (const r of recipes) {
      const id = Number(r.id);
      out.push({ id, kind: 'name', src: String(r.name) });
      if (r.description) out.push({ id, kind: 'description', src: String(r.description) });
      for (const line of (r.ingredientLines as string[] | undefined) ?? []) out.push({ id, kind: 'ingredient_line', src: line });
      if (!((r.ingredientLines as string[] | undefined) ?? []).length) {
        for (const name of (r.ingredients as string[] | undefined) ?? []) out.push({ id, kind: 'ingredient', src: name });
      }
      for (const step of (r.steps as string[] | undefined) ?? []) out.push({ id, kind: 'step', src: step });
    }
    return { segments: out, source: `${process.env.SAMPLE} seed ${process.env.SEED} n ${process.env.N ?? 30}${seen.size ? `, ${seen.size} dev recipes left out` : ''}` };
  }
  const trial = JSON.parse(readFileSync(join(ASSETS, 'translation_trial_envit5_ch96.json'), 'utf8')) as {
    rows: { id: number; kind: string; src: string; vi: string }[];
  };
  return {
    segments: trial.rows.map((r) => ({ id: r.id, kind: r.kind, src: r.src, envit5: r.vi })),
    source: 'translation_trial_envit5_ch96.json (30 recipes of seed 20261214)',
  };
}

// Whole words with Unicode letters: \\b would see "g" in "gà" or "gói".
const W = (words: string) => new RegExp(`(?<![\\p{L}\\d])(?:${words})(?![\\p{L}])`, 'iu');
const UNIT_SWITCH: [RegExp, RegExp][] = [
  [/°(?! ?C)|degrees?|(?<![\p{L}])F(?![\p{L}])/u, /°C|độ C(?![\p{L}])/u],
  [W('ounces?|oz|pounds?|lbs?'), W('gam|gram|g|kg|ki-lô-gam')],
  [/inch|["”″]/i, W('cm|centimet|xăng-ti-mét|mm')],
  [W('cups?|quarts?|pints?|gallons?|fluid ounces?'), W('ml|mililít|lít')],
];

function digits(text: string): string[] {
  return (text.match(/\d+/g) ?? []).sort();
}

async function main() {
  const key = process.env.DEEPL_AUTH_KEY;
  if (!key) throw new Error('DEEPL_AUTH_KEY is not set');
  const { segments: segs, source } = segments();
  const masked = segs.map((s) => maskNumbers(s.src));
  const before = await deeplUsage(key);
  const started = Date.now();
  const glossaryId = process.env.GLOSSARY === '1' ? await ensureGlossary(key) : undefined;
  const xml = await translateXml(masked.map((m) => m.xml), key, { glossaryId });
  const seconds = (Date.now() - started) / 1000;
  const after = await deeplUsage(key);
  const rows = segs.map((s, i) => {
    const template = templateFromXml(xml[i], masked[i]);
    const vi = template === null ? null : fillNumbers(template, masked[i].numbers);
    const unitSwitch = vi !== null && UNIT_SWITCH.some(([en, other]) => en.test(s.src) && !other.test(s.src) && other.test(vi));
    return {
      id: s.id, kind: s.kind, src: s.src, vi, ...(s.envit5 !== undefined ? { envit5: s.envit5 } : {}),
      template: template !== null,
      numbersKept: vi !== null && digits(vi).join() === digits(s.src).join(),
      unitSwitch, unchanged: vi !== null && vi.trim() === s.src.trim(),
    };
  });
  const count = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).length;
  const summary = {
    engine: 'DeepL API Free (v2/translate, tag_handling xml, ignore_tags x, EN -> VI)',
    glossary: glossaryId ? glossaryName() : null,
    source, recipes: new Set(segs.map((s) => s.id)).size, segments: rows.length,
    chars: segs.reduce((n, s) => n + s.src.length, 0),
    charsBilled: after.count - before.count, usageAfter: after,
    seconds, segmentsWithNumbers: count((r) => /\d/.test(r.src)),
    templateFailed: count((r) => !r.template), numbersChanged: count((r) => r.template && !r.numbersKept),
    unitSwitch: count((r) => r.unitSwitch), unchanged: count((r) => r.unchanged),
    // Garlic vs the spice (the dev trial's main ingredient error); machine check on the words only.
    garlicLines: count((r) => /garlic/i.test(r.src) && /clove/i.test(r.src)),
    garlicWrong: count((r) => /garlic/i.test(r.src) && /clove/i.test(r.src) && r.vi !== null && (!/tỏi/.test(r.vi) || /đinh hương/.test(r.vi))),
    spiceCloveLines: count((r) => !/garlic/i.test(r.src) && /\bcloves?\b/i.test(r.src)),
    spiceCloveWrong: count((r) => !/garlic/i.test(r.src) && /\bcloves?\b/i.test(r.src) && r.vi !== null && !/đinh hương/.test(r.vi)),
    byKind: Object.fromEntries([...new Set(rows.map((r) => r.kind))].map((kind) => [kind, count((r) => r.kind === kind)])),
  };
  writeFileSync(process.argv[2], JSON.stringify({ summary, rows }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
}

main().catch((e) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exit(1);
});
