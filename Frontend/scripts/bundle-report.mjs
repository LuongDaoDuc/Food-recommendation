// Measures what the browser must download for each route (ch.41, code splitting).
// Builds the app into a temporary folder with a Vite manifest (Frontend/dist is
// not touched), then for every <Route> in src/App.tsx follows the manifest:
//   initial = entry chunk + its static imports (what index.html loads)
//   route   = the page's lazy chunk + its static imports, minus what initial has
// Sizes: raw bytes, gzip (level 9) and brotli (quality 11) of each file.
//   node scripts/bundle-report.mjs ../Report/report_assets/bundle_before_ch41.json
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const out = mkdtempSync(join(tmpdir(), 'frs-bundle-'));
const t0 = Date.now();
// "hidden" source maps: .map files are written but the JS gets no
// sourceMappingURL comment, so the measured bytes equal a normal build.
const build = spawnSync(`npx vite build --manifest --sourcemap hidden --outDir "${out}" --emptyOutDir`, {
  cwd: root, shell: true, encoding: 'utf8',
});
if (build.status !== 0) {
  console.error(build.stdout, build.stderr);
  process.exit(1);
}
const buildMs = Date.now() - t0;
const manifest = JSON.parse(readFileSync(join(out, '.vite', 'manifest.json'), 'utf8'));

const sizes = new Map();
const size = (file) => {
  if (!sizes.has(file)) {
    const buf = readFileSync(join(out, file));
    sizes.set(file, {
      bytes: buf.length,
      gzip: gzipSync(buf, { level: 9 }).length,
      brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    });
  }
  return sizes.get(file);
};
const strip = (file) => file.replace(/^assets\//, '').replace(/-[A-Za-z0-9_-]{8}\./, '.');

/** Files a manifest key pulls in through static imports (JS and CSS). */
function closure(key, seen = new Set()) {
  const e = manifest[key];
  if (!e || seen.has(e.file)) return seen;
  seen.add(e.file);
  for (const css of e.css ?? []) seen.add(css);
  for (const imp of e.imports ?? []) closure(imp, seen);
  return seen;
}
const total = (files) => [...files].reduce(
  (a, f) => { const s = size(f); return { bytes: a.bytes + s.bytes, gzip: a.gzip + s.gzip, brotli: a.brotli + s.brotli }; },
  { bytes: 0, gzip: 0, brotli: 0 },
);
const js = (files) => new Set([...files].filter((f) => f.endsWith('.js')));

const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
const initial = closure(entryKey);

// Route -> page component -> source module (only when the page is lazy).
const app = readFileSync(join(root, 'src', 'App.tsx'), 'utf8');
const lazyModule = {};
for (const m of app.matchAll(/const (\w+) = page\(\(\) => import\('\.\/([^']+)'\)/g)) {
  lazyModule[m[1]] = `src/${m[2]}.tsx`;
}
const routes = [];
for (const line of app.split('\n')) {
  const m = /<Route (index|path="([^"]+)")/.exec(line);
  if (!m) continue;
  const path = m[1] === 'index' ? '/' : `/${m[2]}`;
  const components = [...line.matchAll(/<(\w+Page)\b/g)].map((c) => c[1]);
  const component = components.at(-1) ?? null;
  const module = component ? lazyModule[component] ?? null : null;
  const own = module ? [...closure(module)].filter((f) => !initial.has(f)) : [];
  const routeFiles = new Set(own);
  routes.push({
    path,
    component,
    lazyModule: module,
    routeFiles: [...routeFiles].map(strip),
    routeJs: total(js(routeFiles)),
    firstLoadJs: total(js(new Set([...initial, ...routeFiles]))),
  });
}

// Composition of a JS chunk by origin (npm package or src/ file), from its
// source map: each mapping segment owns the generated columns up to the next
// segment. Counted in characters (UTF-16 units), then scaled to the file's bytes,
// so it is an estimate; "unmapped" is code the bundler generated itself.
const B64 = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]));
function vlq(segment) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const ch of segment) {
    const digit = B64[ch];
    value += (digit & 31) << shift;
    if (digit & 32) { shift += 5; continue; }
    values.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return values;
}
const origin = (source) => {
  const s = source.replace(/\\/g, '/');
  const nm = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(s);
  if (nm) return nm[1];
  const src = /(?:^|\/)(src\/.+)$/.exec(s);
  return src ? src[1] : s;
};
function composition(file) {
  const code = readFileSync(join(out, file), 'utf8');
  const map = JSON.parse(readFileSync(join(out, `${file}.map`), 'utf8'));
  const chars = new Map();
  const add = (key, n) => chars.set(key, (chars.get(key) ?? 0) + n);
  const lines = code.split('\n');
  let sourceIndex = 0;
  map.mappings.split(';').forEach((line, li) => {
    const text = lines[li] ?? '';
    let col = 0;
    const segs = line ? line.split(',').map(vlq) : [];
    let prevCol = 0;
    let prevKey = 'unmapped';
    for (const seg of segs) {
      col += seg[0];
      add(prevKey, col - prevCol);
      if (seg.length >= 4) {
        sourceIndex += seg[1];
        prevKey = origin(map.sources[sourceIndex]);
      } else {
        prevKey = 'unmapped';
      }
      prevCol = col;
    }
    add(prevKey, text.length - prevCol + 1); // + newline
  });
  const totalChars = [...chars.values()].reduce((a, b) => a + b, 0);
  const bytes = size(file).bytes;
  return [...chars.entries()]
    .map(([key, n]) => ({ origin: key, bytesEstimate: Math.round((n / totalChars) * bytes), share: n / totalChars }))
    .sort((a, b) => b.share - a.share);
}
const groupSrc = (rows) => {
  const out2 = [];
  let src = { origin: 'src/* (mã của dự án)', bytesEstimate: 0, share: 0, files: [] };
  for (const r of rows) {
    if (r.origin.startsWith('src/')) {
      src.bytesEstimate += r.bytesEstimate;
      src.share += r.share;
      src.files.push(r);
    } else out2.push(r);
  }
  if (src.files.length) out2.push(src);
  return out2.sort((a, b) => b.share - a.share);
};

const files = Object.values(manifest).flatMap((e) => [e.file, ...(e.css ?? [])]);
const uniqueFiles = [...new Set(files)].sort();
const version = (name) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
const write = (text) => (process.argv[2] ? writeFileSync(process.argv[2], text + '\n', 'utf8') : console.log(text));
write(JSON.stringify({
  generatedUtc: new Date().toISOString(),
  method: 'vite build --manifest into a temp dir; static-import closure per route; gzip level 9, brotli quality 11 (node:zlib); sizes are of the minified output, not of what a server actually sends',
  vite: version('vite'),
  buildMs,
  entry: {
    key: entryKey,
    files: [...initial].map(strip),
    js: total(js(initial)),
    all: total(initial),
    composition: [...js(initial)].map((f) => ({ file: strip(f), byOrigin: groupSrc(composition(f)) })),
  },
  chunks: uniqueFiles.map((f) => ({ file: strip(f), ...size(f) })),
  allJs: total(js(new Set(uniqueFiles))),
  routes,
}, null, 2));
rmSync(out, { recursive: true, force: true });
