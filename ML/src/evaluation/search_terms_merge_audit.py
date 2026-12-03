"""Can recipes_w_search_terms.csv give the catalogue ingredient amounts (ch.72)?

Read-only. Reads every column of recipes_w_search_terms.csv (Food.com Recipes
with Search Terms and Tags) and joins it by recipe id onto the catalogue that
the ML service serves. An equal id is not taken as proof, so it checks:

  name         equal normalized names (HTML entities such as &amp; decoded first)
  ingredients  RAW: equal ingredient lists after normalizing (the same names,
               any order). Kaggle: every name in RecipeIngredientParts shares
               its words with some raw line
  amounts      the numbers at the start of the raw lines against
               RecipeIngredientQuantities of recipes.csv, line by line. That
               column comes from another export, so it is a cross-check.
               Blank lines (breaks between parts of a recipe) are left out:
               that export has no entry for them. v1 and v2 kept them, and v2
               also tried the numbers after "or", which matched no extra recipe
  serving      grams per serving against protein + fat + carbohydrate per
               serving (they cannot weigh more), and the number of servings

It also measures the lines (amount, unit), the serving weight, and how many of
the ingredient lines that Kaggle lost (ch.53) have a line here. Only totals and
a few example lines are written.

Usage (repo root; refuses to overwrite the output):
  venv\\Scripts\\python -I ML/src/evaluation/search_terms_merge_audit.py \
      Report/report_assets/search_terms_merge_v3_ch72.json
"""
from __future__ import annotations

import ast
import hashlib
import json
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src', HERE):
    sys.path.insert(0, str(p))

from catalogue_gap_audit import key_words, load_catalogue, quantities, share  # noqa: E402
from recommendation.data_loader import _parse_recipe_list  # noqa: E402
from recommendation.dedup import ingredient_set, normalized_name  # noqa: E402
from recommendation.kaggle_catalogue import display_name, r_list  # noqa: E402

DATASETS = ROOT / 'ML' / 'data' / 'datasets'
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
SOURCE = DATASETS / 'recipes_w_search_terms.csv'
CHUNK = 20_000

FRACTION = r'\d+\s*[/⁄]\s*\d+'
ONE = r'(?:\d+\s+' + FRACTION + r'|' + FRACTION + r'|\d+(?:\.\d+)?)'
# "4   cups", "1 -2   clove", "1 1/2  cups", "1/8  teaspoon"
LEADING = re.compile(r'^\s*(' + ONE + r'(?:\s*(?:-|to)\s*' + ONE + r')?)(?=\s|\(|$)')
UNITS = {
    'volume': r'cups?|tablespoons?|teaspoons?|pints?|quarts?|gallons?|liters?|litres?|ml|milliliters?|deciliters?|fluid ounces?',
    'weight': r'ounces?|oz|lbs?|pounds?|grams?|g|kg|kilograms?|mg',
    'piece': (r'small|medium|large|cloves?|cans?|packages?|packets?|envelopes?|jars?|bottles?|boxes?|bags?|bunch(?:es)?|'
              r'slices?|stalks?|sprigs?|heads?|sticks?|pieces?|dash(?:es)?|pinch(?:es)?|drops?|leaves|leaf|inch(?:es)?|'
              r'containers?|cartons?|loaf|loaves|fillets?|ears?|sheets?|cubes?'),
}
# A size such as "(14 ounce)" may stand between the amount and the unit.
UNIT = {kind: re.compile(r'^\s*(?:\([^)]*\)\s*)?(?:' + words + r')\b', re.I) for kind, words in UNITS.items()}
SERVING = re.compile(r'^\s*1\s*\(\s*(\d+(?:\.\d+)?)\s*g\s*\)\s*$')


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def raw_lines(value) -> list[str] | None:
    """ingredients_raw_str as a list (JSON text, sometimes a Python list); None when unreadable."""
    if not isinstance(value, str):
        return None
    for parse in (json.loads, ast.literal_eval):
        try:
            found = parse(value)
        except (ValueError, SyntaxError):
            continue
        if isinstance(found, list) and all(isinstance(item, str) for item in found):
            return found
    return None


def amount_text(value: str | None) -> str | None:
    """"1 -2" and "1-2" are the same amount."""
    if value is None:
        return None
    text = value.replace('⁄', '/').replace(' to ', '-')
    return re.sub(r'\s+', ' ', re.sub(r'\s*([-/])\s*', r'\1', text)).strip()


def leading_amount(line: str) -> str | None:
    match = LEADING.match(line)
    return match.group(1) if match else None


def unit_kind(line: str) -> str:
    """volume/weight/piece unit, 'count' for an amount without one ("4 bay leaves"), or 'noAmount'."""
    match = LEADING.match(line)
    if not match:
        return 'noAmount'
    rest = line[match.end():]
    for kind, pattern in UNIT.items():
        if pattern.match(rest):
            return kind
    return 'count'


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    out = Path(sys.argv[1])
    if out.exists():
        raise SystemExit(f'{out} exists; choose another name')
    start = time.time()

    catalogue, _copies = load_catalogue()
    source_of = {int(i): 'kaggle' if k else 'raw' for i, k in zip(catalogue['id'], catalogue['kaggle'])}
    name_of = {int(i): normalized_name(display_name(n)) for i, n in zip(catalogue['id'], catalogue['name'])}
    totals = Counter(source_of.values())
    lost = pd.read_csv(PROCESSED / 'recipes_extended_missing_lines.csv')
    lost_of = {int(i): int(n) for i, n in zip(lost['id'], lost['missing_lines']) if source_of.get(int(i)) == 'kaggle'}
    del catalogue, lost

    raw_sets: dict[int, int] = {}
    for chunk in pd.read_csv(DATASETS / 'RAW_recipes.csv', usecols=['id', 'ingredients'], chunksize=CHUNK):
        for recipe_id, text in zip(chunk['id'], chunk['ingredients']):
            # Only the hash of each set is kept, to save memory.
            raw_sets[int(recipe_id)] = hash(ingredient_set(_parse_recipe_list(text)[0]))

    # --- pass 1: the new file -------------------------------------------------
    rows = 0
    missing: Counter = Counter()
    ids_seen: set[int] = set()
    repeated = 0
    stats = {'raw': Counter(), 'kaggle': Counter()}
    units: Counter = Counter()
    units_by_source = {'raw': Counter(), 'kaggle': Counter()}
    grams: list[float] = []
    lines_of: dict[int, tuple[str, ...]] = {}
    flags: dict[int, tuple[bool, bool]] = {}
    serving_of: dict[int, tuple[float, int]] = {}
    serving = Counter()
    examples: dict[str, list[str]] = {kind: [] for kind in (*UNITS, 'count', 'noAmount')}
    name_examples: list[dict] = []
    for chunk in pd.read_csv(SOURCE, chunksize=CHUNK):
        rows += len(chunk)
        for column in chunk.columns:
            missing[column] += int(chunk[column].isna().sum())
        for row in chunk.itertuples(index=False):
            recipe_id = int(row.id)
            if recipe_id in ids_seen:
                repeated += 1
                continue
            ids_seen.add(recipe_id)
            source = source_of.get(recipe_id)
            if source is None:
                continue
            count = stats[source]
            count['idFound'] += 1
            same_name = bool(name_of[recipe_id]) and normalized_name(display_name(row.name)) == name_of[recipe_id]
            count['sameName'] += same_name
            if not same_name and len(name_examples) < 15:
                name_examples.append({'id': recipe_id, 'catalogue': name_of[recipe_id], 'newFile': str(row.name)})
            lines = raw_lines(row.ingredients_raw_str)
            if lines is None:
                count['unreadableLines'] += 1
                continue
            blank = sum(not line.strip() for line in lines)
            count['blankLines'] += blank
            count['recipesWithBlankLines'] += blank > 0
            lines = [line for line in lines if line.strip()]
            if not lines:
                count['noLines'] += 1
                continue
            count['withLines'] += 1
            kinds = [unit_kind(line) for line in lines]
            units.update(kinds)
            units_by_source[source].update(kinds)
            count['everyLineHasAmount'] += 'noAmount' not in kinds
            for kind, line in zip(kinds, lines):
                if len(examples[kind]) < 8 and rows % 3 == 0 or len(examples[kind]) < 3:
                    examples[kind].append(re.sub(r'\s+', ' ', line).strip()[:100])
            match = SERVING.match(str(row.serving_size))
            if match and float(match.group(1)) > 0:
                serving_of[recipe_id] = (float(match.group(1)), int(row.servings))
                count['withServingGrams'] += 1
                grams.append(float(match.group(1)))
            same_ingredients = False
            if source == 'raw':
                same_ingredients = hash(ingredient_set(_parse_recipe_list(row.ingredients)[0])) == raw_sets[recipe_id]
                count['sameIngredientNames'] += same_ingredients
                count['sameNameAndIngredients'] += same_name and same_ingredients
            lines_of[recipe_id] = tuple(lines)
            flags[recipe_id] = (same_name, same_ingredients)
    print('new file read', rows, 'rows', round(time.time() - start), 's', flush=True)

    # --- pass 2: the amounts of the Kaggle export ------------------------------
    cross = {'raw': Counter(), 'kaggle': Counter()}
    mismatch_examples: list[dict] = []
    count_examples: list[dict] = []
    done: set[int] = set()
    columns = ['RecipeId', 'RecipeIngredientQuantities', 'RecipeIngredientParts',
               'ProteinContent', 'FatContent', 'CarbohydrateContent', 'RecipeServings']
    for chunk in pd.read_csv(DATASETS / 'recipes.csv', usecols=columns, chunksize=CHUNK, low_memory=False):
        chunk = chunk[pd.to_numeric(chunk['RecipeId'], errors='coerce').notna()]
        macro_grams = chunk[['ProteinContent', 'FatContent', 'CarbohydrateContent']].sum(axis=1, min_count=3)
        for recipe_id, amounts, parts, macros, servings in zip(
                chunk['RecipeId'].astype(int), chunk['RecipeIngredientQuantities'],
                chunk['RecipeIngredientParts'], macro_grams, chunk['RecipeServings']):
            lines = lines_of.get(recipe_id)
            if lines is None or recipe_id in done:
                continue
            done.add(recipe_id)
            if recipe_id in serving_of:
                weight, new_servings = serving_of[recipe_id]
                if macros == macros:
                    serving['macrosCompared'] += 1
                    # 1 g of slack: both numbers are rounded.
                    serving['macrosHeavierThanServing'] += macros > weight + 1
                if servings == servings:
                    serving['servingsCompared'] += 1
                    serving['servingsEqual'] += int(servings) == new_servings
            source = source_of[recipe_id]
            count = cross[source]
            same_name, same_ingredients = flags[recipe_id]
            expected = [amount_text(entry) for entry in quantities(amounts)]
            found = [amount_text(leading_amount(line)) for line in lines]
            count['compared'] += 1
            exact = False
            if len(expected) == len(found):
                count['sameLineCount'] += 1
                equal = sum(a == b for a, b in zip(expected, found))
                count['lines'] += len(found)
                count['linesEqual'] += equal
                exact = equal == len(found)
                if not exact and len(mismatch_examples) < 15:
                    at = next(i for i, (a, b) in enumerate(zip(expected, found)) if a != b)
                    mismatch_examples.append({'id': recipe_id, 'export': expected[at], 'newFile': found[at],
                                              'line': re.sub(r'\s+', ' ', lines[at]).strip()[:100]})
            count['everyAmountEqual'] += exact
            count['sameNameAndAmountsAgree'] += same_name and exact
            if not exact and len(expected) != len(found):
                count['stillDifferentLineCount'] += 1
                if len(count_examples) < 10:
                    count_examples.append({'id': recipe_id, 'export': expected, 'newFile':
                                           [re.sub(r'\s+', ' ', line).strip()[:80] for line in lines]})
            if source == 'raw':
                count['nameIngredientsAndAmountsEqual'] += same_name and same_ingredients and exact
            else:
                words = [key_words(line) for line in lines]
                names = [w for w in (key_words(part) for part in r_list(parts)) if w]
                covered = bool(names) and all(any(name <= line for line in words) for name in names)
                count['everyPartFoundInLines'] += covered
                count['nameIngredientsAndAmountsEqual'] += same_name and covered and exact
                if lost_of.get(recipe_id, 0) > 0:
                    count['recipesThatLostLines'] += 1
                    recovered = len(lines) >= len(r_list(parts)) + lost_of[recipe_id]
                    count['lostLinesPresentHere'] += recovered
                    count['lostLinesPresentAndChecksPass'] += recovered and same_name and covered and exact
    print('amounts compared', round(time.time() - start), 's', flush=True)

    def describe(source: str) -> dict:
        total, count, check = totals[source], stats[source], cross[source]
        return {
            'catalogueRecipes': total,
            **{key: int(value) for key, value in sorted(count.items())},
            'idFoundShare': share(count['idFound'], total),
            'sameNameShareOfFound': share(count['sameName'], count['idFound']),
            'withLinesShare': share(count['withLines'], total),
            'withServingGramsShare': share(count['withServingGrams'], total),
            'lineUnits': dict(units_by_source[source]),
            'crossCheck': {
                **{key: int(value) for key, value in sorted(check.items())},
                'linesEqualShare': share(check['linesEqual'], check['lines']),
                'everyAmountEqualShareOfCompared': share(check['everyAmountEqual'], check['compared']),
                'allChecksPassShareOfCatalogue': share(check['nameIngredientsAndAmountsEqual'], total),
            },
        }

    line_total = sum(units.values())
    weights = np.array(grams)
    result = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/search_terms_merge_audit.py',
        'source': {'file': SOURCE.relative_to(ROOT).as_posix(), 'bytes': SOURCE.stat().st_size,
                   'sha256': sha256(SOURCE)},
        'rows': rows,
        'distinctIds': len(ids_seen),
        'repeatedIdRows': repeated,
        'idsNotInCatalogue': len(ids_seen) - stats['raw']['idFound'] - stats['kaggle']['idFound'],
        'missingCells': dict(missing),
        'raw': describe('raw'),
        'kaggle': describe('kaggle'),
        'lines': {'total': line_total, **{kind: {'lines': n, 'share': share(n, line_total)}
                                          for kind, n in units.most_common()}},
        'servingGrams': {'n': len(grams), **{f'p{q}': float(np.percentile(weights, q))
                                             for q in (1, 5, 25, 50, 75, 95, 99)},
                         'over2000g': int((weights > 2000).sum()), 'under5g': int((weights < 5).sum())},
        'servingChecks': {**{key: int(value) for key, value in serving.items()},
                          'macrosHeavierShare': share(serving['macrosHeavierThanServing'], serving['macrosCompared']),
                          'servingsEqualShare': share(serving['servingsEqual'], serving['servingsCompared'])},
        'lineCountExamples': count_examples,
        'lineExamples': examples,
        'differentNameExamples': name_examples,
        'amountMismatchExamples': mismatch_examples,
        'notes': [
            'units are found with a word list right after the leading amount; "count" means an amount without a '
            'listed unit (often whole items such as "4 bay leaves", sometimes a unit missing from the list)',
            'the amount cross-check compares the numbers only: recipes.csv has no units to compare with',
            'linesEqualShare covers only recipes with the same number of entries in both files',
            'lostLinesPresentHere compares the number of lines, it does not identify the lost names',
        ],
        'seconds': round(time.time() - start, 1),
    }
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print('saved', out, result['seconds'], 's')


if __name__ == '__main__':
    main()
