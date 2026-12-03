/**
 * Live check for chapter 47 (fixes after the user's trial run): recipe search
 * paging, cooking steps and per-serving nutrition, measured over HTTP through
 * the Backend (public routes, no account needed).
 *
 * Needs the Backend (BASE_URL, default http://127.0.0.1:3100/api/v1) with the
 * ML service loaded. Output: Report/report_assets/recipe_browse_check_<CHECK_TAG>.json
 * (CHECK_TAG default "ch47").
 *
 *   1. search: total and page sizes for a few queries, pages 1/2 do not overlap,
 *      the last page is short, offset past the end is empty, offset 10001 is 400;
 *   2. detail: for a sample of recipe ids (the first two pages of every query
 *      plus pages at fixed offsets of "chicken"), how many have steps, the
 *      nutrition source, servings, yield text and a photo.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const TAG = process.env.CHECK_TAG ?? 'ch47';
const ASSETS = join(resolve(__dirname, '..', '..'), 'Report', 'report_assets');
const QUERIES = ['chicken', 'beef', 'salad', 'tofu', 'pho', 'banh mi', 'zzqxv'];
const LIMIT = 20;

type Summary = { id: number; name: string; servings?: number | null; imageUrl?: string | null };
type Page = { items: Summary[]; total: number; offset: number; limit: number };
type Detail = Summary & {
  steps: string[];
  yieldText: string | null;
  nutrition: { source: string; fiberG: number | null; sugarG: number | null; cholesterolMg: number | null } | null;
  ingredients: string[];
};

async function get<T>(path: string): Promise<{ status: number; body: T; ms: number }> {
  const t0 = performance.now();
  const res = await fetch(BASE + path, { headers: { Accept: 'application/json' } });
  const body = (await res.json()) as T;
  return { status: res.status, body, ms: Math.round((performance.now() - t0) * 10) / 10 };
}

const search = (q: string, offset: number) =>
  get<Page>(`/recipes?q=${encodeURIComponent(q)}&limit=${LIMIT}&offset=${offset}`);

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

async function main(): Promise<void> {
  const searches = [];
  const sampleIds = new Set<number>();
  const searchMs: number[] = [];
  for (const q of QUERIES) {
    const p1 = await search(q, 0);
    const p2 = await search(q, LIMIT);
    searchMs.push(p1.ms, p2.ms);
    const total = p1.body.total;
    const lastOffset = total > 0 ? Math.min(Math.floor((total - 1) / LIMIT) * LIMIT, 10_000) : 0;
    const last = await search(q, lastOffset);
    const past = total + LIMIT <= 10_000 ? await search(q, total + LIMIT) : null;
    const ids1 = p1.body.items.map((i) => i.id);
    const ids2 = p2.body.items.map((i) => i.id);
    for (const id of [...ids1, ...ids2]) sampleIds.add(id);
    searches.push({
      q,
      status: p1.status,
      total,
      page1: ids1.length,
      page2: ids2.length,
      overlap12: ids1.filter((id) => ids2.includes(id)).length,
      lastPage: { offset: lastOffset, items: last.body.items?.length ?? null, status: last.status },
      pastEnd: past ? { offset: total + LIMIT, items: past.body.items?.length ?? null, status: past.status } : null,
      firstNames: p1.body.items.slice(0, 3).map((i) => i.name),
    });
  }
  // Deeper pages of a large result set, so the sample is not only top hits.
  for (const offset of [100, 1000, 5000, 10_000]) {
    const page = await search('chicken', offset);
    searchMs.push(page.ms);
    for (const item of page.body.items ?? []) sampleIds.add(item.id);
  }
  const tooFar = await search('chicken', 10_001);
  const negative = await get<unknown>('/recipes?q=chicken&limit=20&offset=-1');

  const details: Detail[] = [];
  const detailMs: number[] = [];
  const detailStatuses: Record<string, number> = {};
  for (const id of sampleIds) {
    const r = await get<Detail>(`/recipes/${id}`);
    detailStatuses[r.status] = (detailStatuses[r.status] ?? 0) + 1;
    detailMs.push(r.ms);
    if (r.status === 200) details.push(r.body);
  }
  const count = (f: (d: Detail) => boolean) => details.filter(f).length;
  const sources: Record<string, number> = {};
  for (const d of details) {
    const s = d.nutrition?.source ?? 'none';
    sources[s] = (sources[s] ?? 0) + 1;
  }
  const stepCounts = details.map((d) => d.steps.length);
  const out = {
    chapter: 47,
    tag: TAG,
    generatedUtc: new Date().toISOString(),
    setup: { base: BASE, limit: LIMIT, network: 'loopback; Backend → ML on the same machine' },
    search: {
      queries: searches,
      offset10001: { status: tooFar.status, code: (tooFar.body as unknown as { error?: { code?: string } }).error?.code ?? null },
      offsetNegative: {
        status: negative.status,
        code: (negative.body as { error?: { code?: string } }).error?.code ?? null,
      },
      latencyMs: { n: searchMs.length, median: median(searchMs), max: Math.max(...searchMs) },
    },
    detail: {
      sampled: sampleIds.size,
      statuses: detailStatuses,
      withSteps: count((d) => d.steps.length > 0),
      stepsMedian: median(stepCounts),
      stepsMax: Math.max(...stepCounts),
      stepsAreStrings: details.every((d) => d.steps.every((s) => typeof s === 'string')),
      withIngredients: count((d) => d.ingredients.length > 0),
      nutritionSource: sources,
      withFiberSugarCholesterol: count(
        (d) => d.nutrition?.fiberG != null && d.nutrition?.sugarG != null && d.nutrition?.cholesterolMg != null,
      ),
      withServings: count((d) => d.servings != null),
      withYieldText: count((d) => d.yieldText != null && d.yieldText !== ''),
      withImage: count((d) => !!d.imageUrl),
      imageHosts: [...new Set(details.filter((d) => d.imageUrl).map((d) => new URL(d.imageUrl as string).host))],
      latencyMs: { n: detailMs.length, median: median(detailMs), max: Math.max(...detailMs) },
    },
  };
  const file = join(ASSETS, `recipe_browse_check_${TAG}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ search: searches.map((s) => [s.q, s.total, s.page1, s.page2, s.overlap12]), detail: { ...out.detail, imageHosts: undefined } }));
  console.log('wrote ' + file);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
