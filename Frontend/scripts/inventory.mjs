// Measures the web client for the report: routes per role, files, bundle size,
// installed versions. Run after `npm run build`:
//   node scripts/inventory.mjs ../Report/report_assets/frontend_inventory_ch36.json
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const app = readFileSync(join(root, 'src', 'App.tsx'), 'utf8');

const routes = [];
for (const line of app.split('\n')) {
  const m = /<Route (index|path="([^"]+)")/.exec(line);
  if (!m) continue;
  const path = m[1] === 'index' ? '/' : `/${m[2]}`;
  const allow = /allow=\{\[([^\]]+)\]\}/.exec(line)?.[1]?.split(',').map((s) => s.trim().replace(/'/g, ''))
    ?? (/allow=\{ANY_SESSION\}/.test(line) ? ['guest', 'user'] : ['public']);
  routes.push({ path, allow });
}

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const full = join(dir, name);
  return statSync(full).isDirectory() ? walk(full) : [full];
});
const src = walk(join(root, 'src'));
const lines = (f) => readFileSync(f, 'utf8').split('\n').length;
const assets = walk(join(root, 'dist', 'assets')).map((f) => ({
  file: f.split(/[\\/]/).pop().replace(/-[A-Za-z0-9_-]{8}\./, '.'),
  bytes: statSync(f).size,
  gzipBytes: gzipSync(readFileSync(f)).length,
}));
const version = (name) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
const endpoints = readFileSync(join(root, 'src', 'api', 'endpoints.ts'), 'utf8');

const write = (text) => (process.argv[2] ? writeFileSync(process.argv[2], text + '\n', 'utf8') : console.log(text));
write(JSON.stringify({
  generatedUtc: new Date().toISOString(),
  routes,
  sourceFiles: src.length,
  sourceLines: src.reduce((n, f) => n + lines(f), 0),
  testFiles: src.filter((f) => /\.test\.tsx?$/.test(f)).length,
  apiCallsWrapped: (endpoints.match(/api<[^>]*>\(/g) ?? []).length,
  bundle: assets,
  versions: Object.fromEntries(
    ['react', 'react-dom', 'react-router', '@tanstack/react-query', 'vite', 'typescript', 'vitest']
      .map((n) => [n, version(n)]),
  ),
}, null, 2));
