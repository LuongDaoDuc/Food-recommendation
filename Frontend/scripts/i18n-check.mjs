// Ch.95: checks the Vietnamese dictionary (src/locales/vi.ts) against the code.
//
// Reads source only (src/**/*.ts(x), not tests) and reports:
//   missingKeys        string literals passed to t(...) with no Vietnamese entry;
//   jsxText            text written straight into JSX (not through t), so it would stay English;
//   untranslatedLiterals  other string literals that look like English UI text and have no entry
//                      (a review list: many are codes, CSS classes or data, see ALLOWED);
//   unusedKeys         entries whose English text no longer appears in the code;
//   placeholderMismatch entries whose {name} placeholders differ between English and Vietnamese;
//   sameAsEnglish      entries whose Vietnamese text equals the English (fine for names such as "Email").
//
//   node scripts/i18n-check.mjs [../Report/report_assets/i18n_check_chNN.json]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SRC = join(ROOT, 'src');

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const ESCAPES = { n: '\n', t: '\t', r: '\r' };

/** String literals ('…', "…", `…` without ${}) with their positions; comments skipped. */
function literals(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2) + 2; if (i < 2) break; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      let value = '';
      let dynamic = false;
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') { value += ESCAPES[text[j + 1]] ?? text[j + 1]; j += 2; continue; }
        if (c === '`' && text[j] === '$' && text[j + 1] === '{') dynamic = true;
        if (c !== '`' && text[j] === '\n') break;
        value += text[j];
        j += 1;
      }
      out.push({ start: i, end: j + 1, value, quote: c, dynamic });
      if (dynamic) {
        // Strings inside ${...} of a template literal, e.g. `${t('Sign in')}`.
        let k = i + 1;
        while ((k = text.indexOf('${', k)) >= 0 && k < j) {
          let depth = 1;
          let e = k + 2;
          while (e < j && depth > 0) {
            if (text[e] === '{') depth += 1;
            if (text[e] === '}') depth -= 1;
            e += 1;
          }
          const inner = text.slice(0, e - 1).replace(/[^]/g, (ch, pos) => (pos < k + 2 ? (ch === '\n' ? '\n' : ' ') : ch));
          out.push(...literals(inner).filter((l) => l.start >= k + 2));
          k = e;
        }
      }
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return out;
}

/** The text of the first argument of each t( call, with nested parens and strings skipped. */
function tArguments(text, lits) {
  const inString = (pos) => lits.some((l) => pos > l.start && pos < l.end);
  const args = [];
  const re = /(?<![\w.$])t\(/g;
  let m;
  while ((m = re.exec(text))) {
    if (inString(m.index)) continue;
    let depth = 1;
    let j = m.index + 2;
    let end = -1;
    while (j < text.length && depth > 0) {
      const lit = lits.find((l) => l.start === j);
      if (lit) { j = lit.end; continue; }
      if (text[j] === '(' || text[j] === '{' || text[j] === '[') depth += 1;
      if (text[j] === ')' || text[j] === '}' || text[j] === ']') depth -= 1;
      if (depth === 1 && text[j] === ',' && end < 0) end = j;
      j += 1;
    }
    args.push({ start: m.index + 2, end: end < 0 ? j - 1 : end });
  }
  return args;
}

const viText = readFileSync(join(SRC, 'locales', 'vi.ts'), 'utf8');
const VI = new Map();
for (const line of viText.split(/\r?\n/)) {
  const m = line.match(/^ {2}("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*"),$/);
  if (m) VI.set(JSON.parse(m[1]), JSON.parse(m[2]));
}

// Literals that are not UI text: codes, URLs, CSS, MIME types, data shown as it is.
const ALLOWED = [
  /^[a-z0-9_.:/\-+*#?=&%@[\]() ]*$/, // codes, classes, paths, routes (no capital letter)
  /^[A-Z0-9_]+$/, // constants
  /^(GET|POST|PUT|PATCH|DELETE|Bearer|BMI|BMR|TDEE|EN|VI|English|Tiếng Việt|Wikimedia Commons|Flickr|Calibri)$/,
  /^application\/|^text\/|^http|^<|^\[|^xl\/|^_rels|^#/,
  /^Food\.com Recipes with Search Terms and Tags$/,
  /^Content-Type$|^Authorization$|^X-[A-Za-z-]+$|^Idempotency-Key$/,
  /^[A-Z][a-zA-Z]+(Error|Exception)$/, // error class names
  /^(TypeError|AbortError|NotAllowedError)$/,
];
const looksLikeText = (s) => /[A-Za-z]{2}/.test(s) && /[A-Z]|\s/.test(s) && !ALLOWED.some((re) => re.test(s));

const used = new Set();
const missingKeys = [];
const jsxText = [];
const untranslated = [];
for (const path of files(SRC)) {
  const rel = relative(ROOT, path).replace(/\\/g, '/');
  if (rel === 'src/locales/vi.ts') continue;
  const text = readFileSync(path, 'utf8');
  const lits = literals(text);
  for (const l of lits) used.add(l.value);
  const inT = new Set();
  for (const arg of tArguments(text, lits)) {
    for (const l of lits.filter((x) => x.start >= arg.start && x.end <= arg.end + 1)) {
      inT.add(l.start);
      if (l.dynamic) continue;
      if (/^(?:just )?\$\{/.test(l.value)) continue;
      if (!VI.has(l.value)) missingKeys.push({ file: rel, key: l.value });
    }
  }
  for (const l of lits) {
    if (inT.has(l.start) || l.dynamic || VI.has(l.value) || !looksLikeText(l.value)) continue;
    // import paths, JSX attribute names and similar
    const before = text.slice(Math.max(0, l.start - 30), l.start);
    if (/(from|import|require)\s*\(?\s*$/.test(before)) continue;
    if (/(className|type|autoComplete|data-[\w-]+|rel|role|key|lang|scope|name=|aria-hidden|referrerPolicy|loading|decoding|viewBox|fill|stroke|points|d|id|htmlFor|inputMode|kind|state|clipPath)=\{?\s*$/.test(before)) continue;
    untranslated.push({ file: rel, line: text.slice(0, l.start).split('\n').length, text: l.value });
  }
  if (rel.endsWith('.tsx')) {
    // Text between a tag's ">" and the next "<" or "{" that has letters in it.
    const re = />([^<>{}]*[A-Za-z][^<>{}]*)(?=[<{])/g;
    let m;
    while ((m = re.exec(text))) {
      // The ">" must close a JSX tag: "<Name ...>" or "</Name>", not "=>" or a type such as Promise<void>.
      if (text[m.index - 1] === '=') continue;
      const open = text.lastIndexOf('<', m.index);
      if (open < 0 || !/[A-Za-z/]/.test(text[open + 1]) || /[\w$]/.test(text[open - 1] ?? '')) continue;
      const value = m[1].trim();
      if (!value || /=>|&&|\|\||[;=]/.test(value)) continue; // code (arrow functions, conditions), not text
      if (/^[),]|\($|\n\s*\*/.test(value)) continue; // ternaries in JSX, comments
      if (lits.some((l) => m.index > l.start && m.index < l.end)) continue;
      if (/^(BMI|BMR|TDEE|Food\.com Recipes with Search Terms and Tags|g|mg|kcal|%|★|‹|›|—)$/.test(value)) continue;
      jsxText.push({ file: rel, line: text.slice(0, m.index).split('\n').length, text: value });
    }
  }
}

// Keys looked up with text the API sends (HealthMetrics.bmiCategory, weightProjection.warning).
const API_TEXT = new Set([
  'Underweight', 'Normal', 'Overweight', 'Obese',
  'Keeping this deficit long term is projected to bring BMI below 18.5; review the goal once the target weight is reached.',
  'Keeping this surplus long term is projected to bring BMI to 25 or above; review the goal once the target weight is reached.',
]);
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const unusedKeys = [...VI.keys()].filter((k) => !used.has(k) && !API_TEXT.has(k));
const placeholderMismatch = [...VI].filter(([k, v]) => placeholders(k) !== placeholders(v)).map(([k, v]) => ({ en: k, vi: v }));
const sameAsEnglish = [...VI].filter(([k, v]) => k === v).map(([k]) => k);

const result = {
  dictionaryEntries: VI.size,
  missingKeys,
  jsxText,
  untranslatedLiterals: untranslated,
  unusedKeys,
  placeholderMismatch,
  sameAsEnglish,
};
const out = process.argv[2];
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({
  dictionaryEntries: VI.size,
  missingKeys: missingKeys.length,
  jsxText: jsxText.length,
  untranslatedLiterals: untranslated.length,
  unusedKeys: unusedKeys.length,
  placeholderMismatch: placeholderMismatch.length,
  sameAsEnglish: sameAsEnglish.length,
}));
for (const [name, list] of [['missingKeys', missingKeys], ['jsxText', jsxText], ['placeholderMismatch', placeholderMismatch], ['unusedKeys', unusedKeys]]) {
  for (const item of list.slice(0, Number(process.env.I18N_LIST ?? 40))) console.log(name, JSON.stringify(item));
}
if (process.env.SHOW_LITERALS) for (const item of untranslated) console.log('literal', JSON.stringify(item));
