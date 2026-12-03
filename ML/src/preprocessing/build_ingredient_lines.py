"""Build recipe_ingredient_lines.sqlite: ingredient lines with amounts and units.

Source: recipes_w_search_terms.csv ("Food.com Recipes with Search Terms and
Tags", Kaggle; "Data files (c) Original Authors", not an open licence: keep the
CSV and this output out of public repositories).

Table ``lines(id, lines, recovered)``. The text of every line is the source's;
only HTML entities are decoded, runs of spaces become one space and blank lines
are dropped. No unit is ever guessed.

A recipe is stored only when (rules measured in search_terms_merge_v3_ch72.json,
whose functions are used here):
  * its id is in the served catalogue and the normalized names are equal;
  * the amount of every line equals RecipeIngredientQuantities of recipes.csv,
    in the same order and with the same number of lines.

``recovered`` = 1 marks a Kaggle recipe that lost ingredient names (ch.53) and
whose lines can replace the incomplete list when ingredients are excluded:
  * every name that Kaggle kept is found in one of the lines;
  * every line has a name, not only an amount and a unit;
  * no line has the word "or". The first build (v1) allowed it, and its check
    found missed ingredients: "margarine or vegetable oil" where RAW also
    lists butter. The source seems to drop a third alternative. Recipes with
    "or" are still checked, as a separate group, to show the difference.

Check before use: for RAW recipes whose Kaggle row also lost names, the RAW
list is complete. The same "recovered" rules are applied to them, and the
excluded-ingredient filter on the new lines is compared with the filter on the
RAW list, term by term ("missedByNewLines" are the dangerous cases).

Usage (repo root; the stats file is never overwritten):
  venv\\Scripts\\python -I ML/src/preprocessing/build_ingredient_lines.py \
      Report/report_assets/ingredient_lines_build_v2_ch72.json
"""
from __future__ import annotations

import html
import json
import os
import re
import sqlite3
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src', ROOT / 'ML' / 'src' / 'evaluation'):
    sys.path.insert(0, str(p))

from catalogue_gap_audit import key_words, load_catalogue, quantities  # noqa: E402
from recommendation.data_loader import _parse_recipe_list  # noqa: E402
from recommendation.dedup import normalized_name  # noqa: E402
from recommendation.ingredient_exclusion import NOT_THE_INGREDIENT, excluded_mask  # noqa: E402
from recommendation.kaggle_catalogue import display_name, missing_ingredient_lines, r_list  # noqa: E402
from search_terms_merge_audit import (  # noqa: E402
    DATASETS, LEADING, PROCESSED, SOURCE, UNIT, amount_text, leading_amount, raw_lines, sha256,
)

OUT = PROCESSED / 'recipe_ingredient_lines.sqlite'
CHUNK = 20_000
# Terms people exclude most: the ones with a reviewed exception list, and the
# common allergens that use a plain substring match.
CHECK_TERMS = sorted({*NOT_THE_INGREDIENT, 'milk', 'peanut', 'almond', 'walnut', 'soy', 'fish', 'shrimp', 'crab',
                      'butter', 'cheese', 'cream', 'flour', 'sesame', 'pork', 'beef', 'chicken'})


ALTERNATIVES = re.compile(r'\bor\b', re.I)


def clean(line: str) -> str:
    return re.sub(r'\s+', ' ', html.unescape(line)).strip()


def has_name(line: str) -> bool:
    """True when words are left after the amount, a "(14 ounce)" size and the unit."""
    match = LEADING.match(line)
    rest = line[match.end():] if match else line
    for pattern in UNIT.values():
        found = pattern.match(rest)
        if found:
            rest = rest[found.end():]
            break
    rest = re.sub(r'\([^)]*\)', ' ', rest)
    rest = re.sub(r'\bto taste\b', ' ', rest, flags=re.I)
    return bool(re.search(r'[A-Za-z]{2,}', rest)) and not re.search(r'\bor\s*$', line, re.I)


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    stats_path = Path(sys.argv[1])
    if stats_path.exists():
        raise SystemExit(f'{stats_path} exists; choose another name')
    start = time.time()

    catalogue, _copies = load_catalogue()
    kaggle = dict(zip(catalogue['id'].astype(int), catalogue['kaggle'].astype(bool)))
    names = {int(i): normalized_name(display_name(n)) for i, n in zip(catalogue['id'], catalogue['name'])}
    del catalogue

    lines_of: dict[int, str] = {}
    for chunk in pd.read_csv(SOURCE, usecols=['id', 'name', 'ingredients_raw_str'], chunksize=CHUNK):
        for recipe_id, name, text in zip(chunk['id'].astype(int), chunk['name'], chunk['ingredients_raw_str']):
            key = names.get(recipe_id)
            if not key or recipe_id in lines_of or normalized_name(display_name(name)) != key:
                continue
            lines = [clean(line) for line in raw_lines(text) or []]
            lines = [line for line in lines if line]
            if lines:
                lines_of[recipe_id] = json.dumps(lines, ensure_ascii=False)
    print('lines read', len(lines_of), round(time.time() - start), 's', flush=True)

    temp = OUT.with_suffix('.tmp')
    temp.unlink(missing_ok=True)
    database = sqlite3.connect(temp)
    database.execute('CREATE TABLE lines (id INTEGER PRIMARY KEY, lines TEXT NOT NULL, recovered INTEGER NOT NULL)')
    count: Counter = Counter()
    checked: dict[int, str] = {}
    with_or: set[int] = set()
    unnamed: list[str] = []
    seen: set[int] = set()
    columns = ['RecipeId', 'RecipeIngredientQuantities', 'RecipeIngredientParts']
    for chunk in pd.read_csv(DATASETS / 'recipes.csv', usecols=columns, chunksize=CHUNK, low_memory=False):
        chunk = chunk[pd.to_numeric(chunk['RecipeId'], errors='coerce').notna()]
        rows = []
        for recipe_id, amounts, parts in zip(chunk['RecipeId'].astype(int), chunk['RecipeIngredientQuantities'],
                                             chunk['RecipeIngredientParts']):
            text = lines_of.get(recipe_id)
            if text is None or recipe_id in seen:
                continue
            seen.add(recipe_id)
            lines = json.loads(text)
            expected = [amount_text(entry) for entry in quantities(amounts)]
            if expected != [amount_text(leading_amount(line)) for line in lines]:
                count['amountsDiffer'] += 1
                continue
            source = 'kaggle' if kaggle[recipe_id] else 'raw'
            count[source + 'Stored'] += 1
            recovered = False
            if missing_ingredient_lines(amounts, parts) > 0:
                count[source + 'LostNames'] += 1
                words = [key_words(line) for line in lines]
                kept = [w for w in (key_words(part) for part in r_list(parts)) if w]
                covered = all(any(name <= line for line in words) for name in kept)
                nameless = [line for line in lines if not has_name(line)]
                if not covered:
                    count[source + 'KeptNameNotFound'] += 1
                elif nameless:
                    count[source + 'LineWithoutName'] += 1
                    if len(unnamed) < 20:
                        unnamed.append(nameless[0][:80])
                elif source == 'kaggle':
                    recovered = not ALTERNATIVES.search(text)
                    count['kaggleRecovered' if recovered else 'kaggleLineWithOr'] += 1
                else:
                    if ALTERNATIVES.search(text):
                        with_or.add(recipe_id)
                    # Same rules, but the complete RAW list is known: used for the check below.
                    checked[recipe_id] = text
            rows.append((recipe_id, text, int(recovered)))
        database.executemany('INSERT INTO lines VALUES (?, ?, ?)', rows)
    del lines_of
    database.commit()
    database.execute('CREATE INDEX recovered_lines ON lines (id) WHERE recovered = 1')
    database.commit()
    database.execute('VACUUM')
    database.close()
    os.replace(temp, OUT)
    print('database written', dict(count), round(time.time() - start), 's', flush=True)

    # --- check on RAW recipes whose Kaggle row lost names ----------------------
    truth = {}
    for chunk in pd.read_csv(DATASETS / 'RAW_recipes.csv', usecols=['id', 'ingredients'], chunksize=CHUNK):
        for recipe_id, text in zip(chunk['id'].astype(int), chunk['ingredients']):
            if recipe_id in checked:
                truth[recipe_id] = ' | '.join(str(i).lower() for i in _parse_recipe_list(text)[0])
    ids = sorted(truth)
    raw_text = pd.Series([truth[i] for i in ids], index=ids)
    new_text = pd.Series([' | '.join(json.loads(checked[i])).lower() for i in ids], index=ids)
    in_or_group = pd.Series([i in with_or for i in ids], index=ids)

    def compare(group) -> dict:
        """Filter on the new lines against the filter on the RAW list, for one group."""
        raw_part, new_part = raw_text[group], new_text[group]
        terms, examples = {}, []
        for term in CHECK_TERMS:
            expected_mask = excluded_mask(raw_part, term)
            new_mask = excluded_mask(new_part, term)
            missed = expected_mask & ~new_mask
            terms[term] = {
                'excludedByRawList': int(expected_mask.sum()),
                'missedByNewLines': int(missed.sum()),
                'excludedOnlyByNewLines': int((~expected_mask & new_mask).sum()),
            }
            for recipe_id in list(missed.index[missed])[:3]:
                found = [part for part in raw_part[recipe_id].split(' | ') if term in part]
                examples.append({'term': term, 'id': int(recipe_id), 'rawNames': found[:3],
                                 'newLines': json.loads(checked[recipe_id])})
        total = sum(t['excludedByRawList'] for t in terms.values())
        missed_total = sum(t['missedByNewLines'] for t in terms.values())
        return {
            'recipes': int(group.sum()),
            'recipeTermPairsExcludedByRawList': total,
            'missedByNewLines': missed_total,
            'foundShare': round(1 - missed_total / total, 6) if total else None,
            'terms': terms,
            'missedExamples': examples,
        }

    groups = {'withoutOr': compare(~in_or_group), 'withOr': compare(in_or_group)}

    stats = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/preprocessing/build_ingredient_lines.py',
        'source': {'file': SOURCE.relative_to(ROOT).as_posix(), 'sha256': sha256(SOURCE)},
        'output': {'file': OUT.relative_to(ROOT).as_posix(), 'bytes': OUT.stat().st_size, 'sha256': sha256(OUT)},
        'catalogueRecipes': len(kaggle),
        'stored': count['rawStored'] + count['kaggleStored'],
        'counts': {key: int(value) for key, value in sorted(count.items())},
        'linesWithoutNameExamples': unnamed,
        'filterCheck': {
            'note': 'RAW recipes whose Kaggle row lost names and that pass the same rules as the recovered Kaggle '
                    'recipes (withoutOr), or all of them but the "or" rule (withOr); the filter on the RAW list is the reference. These recipes are not the ones the '
                    'filter change applies to; they only show how complete lines chosen by these rules are.',
            'groups': groups,
        },
        'seconds': round(time.time() - start, 1),
    }
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: v for k, v in stats.items() if k != 'filterCheck'}, ensure_ascii=False, indent=1))
    for name, group in groups.items():
        print('==', name, {k: v for k, v in group.items() if k not in ('terms', 'missedExamples')})
        print({term: v['missedByNewLines'] for term, v in group['terms'].items() if v['missedByNewLines']})
    for example in groups['withoutOr']['missedExamples']:
        print(json.dumps(example, ensure_ascii=False)[:900])


if __name__ == '__main__':
    main()
