/**
 * Ch.75: run src/amounts.ts on the ingredient lines of every recipe (read only).
 *
 *   node scripts/amount-scaling-audit.mjs <servings.csv> <output.json>
 *
 * servings.csv (id,servings; empty when unknown) comes from the catalogue the
 * ML service loads. Counts which lines are recalculated, and independently
 * re-reads each result: amount ÷ factor must give the original number back,
 * and the words after the amount must be unchanged. This checks the
 * arithmetic and the wording, not whether a number means an amount: that is
 * what the printed random sample is for (labels are added by hand).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { formatAmounts, portionLines, scaleLine } from '../src/amounts.ts';

const [servingsFile, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: node scripts/amount-scaling-audit.mjs <servings.csv> <output.json>');
if (existsSync(output)) throw new Error(`${output} already exists; results are never overwritten.`);

const servings = new Map(readFileSync(servingsFile, 'utf8').trim().split(/\r?\n/).slice(1).map((row) => {
  const [id, value] = row.split(',');
  return [Number(id), Number(value) || null];
}));

/** A second reader of amounts, written apart from amounts.ts. */
const read = (text) => text.split(' ').reduce((sum, part) => {
  const [top, bottom] = part.split('/').map(Number);
  return sum + top / (bottom ?? 1);
}, 0);
const START = /^((?:\d+ )?\d+\/\d+|\d+(?:\.\d+)?)(?: ?(?:-|to) ?((?:\d+ )?\d+\/\d+|\d+(?:\.\d+)?))? +(.*)$/;

// Mulberry32, so the sample is the same every time.
let state = 20261201;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
/** Reservoir sampling: every line has the same chance. */
const reservoir = (size) => {
  const items = [];
  let seen = 0;
  return { items, add(make) {
    seen += 1;
    if (items.length < size) items.push(make());
    else { const at = Math.floor(random() * seen); if (at < size) items[at] = make(); }
  } };
};

const FACTOR = 3 / 16; // 1.5 of 8 servings
const lines = { total: 0, recalculated: 0, ranges: 0, wholeRecipe: 0, noAmount: 0 };
const recipes = {
  withLines: 0, notInCatalogue: 0, servingsKnown: 0, servingsUnknown: 0, servingsOne: 0,
  knownAllLinesForPortion: 0, knownNoLineRecalculated: 0,
};
const known = { total: 0, recalculated: 0, wholeRecipe: 0, noAmount: 0 };
const check = { lines: 0, wordsChanged: 0, maxRelativeError: 0, overFivePercent: 0, examples: [] };
const samples = { recalculated: reservoir(200), range: reservoir(40), wholeRecipe: reservoir(60), noAmount: reservoir(40) };

const db = new DatabaseSync('../ML/data/processed/recipe_ingredient_lines.sqlite', { readOnly: true });
for (const row of db.prepare('SELECT id, lines FROM lines ORDER BY id').iterate()) {
  if (!servings.has(row.id)) { recipes.notInCatalogue += 1; continue; }
  // Same as RecipeExtras.lines() in the ML service: the page never sees link tags.
  const list = JSON.parse(row.lines).map((line) => line.replace(/<\/?a\b[^>]*>/gi, ''));
  const of = servings.get(row.id);
  recipes.withLines += 1;
  const split = portionLines(list, 3, 16);
  const noAmount = split.portion.length - split.scaled;
  lines.total += list.length;
  lines.recalculated += split.scaled;
  lines.wholeRecipe += split.wholeRecipe.length;
  lines.noAmount += noAmount;
  if (of === null) recipes.servingsUnknown += 1;
  else {
    recipes.servingsKnown += 1;
    if (of === 1) recipes.servingsOne += 1;
    known.total += list.length;
    known.recalculated += split.scaled;
    known.wholeRecipe += split.wholeRecipe.length;
    known.noAmount += noAmount;
    if (split.wholeRecipe.length === 0) recipes.knownAllLinesForPortion += 1;
    if (split.scaled === 0) recipes.knownNoLineRecalculated += 1;
  }
  const whole = new Set(split.wholeRecipe);
  for (const line of list) {
    const result = scaleLine(line, FACTOR);
    if (result === null) {
      samples[whole.has(line) ? 'wholeRecipe' : 'noAmount'].add(() => ({ id: row.id, line }));
      continue;
    }
    const before = START.exec(line.trim());
    const after = START.exec(result);
    check.lines += 1;
    if (!before || !after || before[3] !== after[3]) {
      check.wordsChanged += 1;
      if (check.examples.length < 10) check.examples.push([line, result]);
      continue;
    }
    if (before[2]) lines.ranges += 1;
    for (const end of [1, 2]) {
      if (!before[end]) continue;
      const exact = read(before[end]) * FACTOR;
      const error = Math.abs(read(after[end] ?? after[1]) - exact) / exact;
      check.maxRelativeError = Math.max(check.maxRelativeError, error);
      if (error > 0.05 + 1e-9) check.overFivePercent += 1;
    }
    samples[before[2] ? 'range' : 'recalculated'].add(() => ({ id: row.id, line, result }));
  }
}

const result = {
  generatedAt: new Date().toISOString(),
  source: 'recipe_ingredient_lines.sqlite + servings of the loaded catalogue',
  factor: FACTOR,
  sampleSeed: 20261201,
  formatExamples: [0.03, 0.75, 1.125, 12.5, 187.5].map((x) => [x, formatAmounts([x]), formatAmounts([x], true)]),
  recipes, lines, linesOfRecipesWithServings: known, check,
  samples: Object.fromEntries(Object.entries(samples).map(([name, sample]) => [name, sample.items])),
};
writeFileSync(output, `${JSON.stringify(result, null, 1)}\n`, 'utf8');
console.log(JSON.stringify({ recipes, lines, linesOfRecipesWithServings: known, check }, null, 1));
