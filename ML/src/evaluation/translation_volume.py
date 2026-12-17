"""How much recipe text would a Vietnamese translation have to cover? (ch.96)

Read-only scan of the whole catalogue the ML service serves: the Food.com RAW
recipes (recipes_processed.csv) and the extended Kaggle recipes
(recipes_extended.csv, Kaggle copies of RAW recipes dropped as the service does),
and of the ingredient lines
(recipe_ingredient_lines.sqlite). For every field shown on the web (name,
description, ingredient names, ingredient lines, steps, tags) it counts the
characters of all texts, and of the distinct texts (exact, and after lower-casing
and squeezing spaces), since a cache translates each distinct text once.

Then it draws the sample of recipes for the translation trial (seed given on the
command line, not used before) and writes it next to the result.

    venv\\Scripts\\python -I ML/src/evaluation/translation_volume.py <out.json> <sample.json> <seed> [n]
"""
import ast
from array import array
import hashlib
import json
import re
import sqlite3
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
SOURCES = [('raw', PROCESSED / 'recipes_processed.csv'), ('kaggle', PROCESSED / 'recipes_extended.csv')]
LINES = PROCESSED / 'recipe_ingredient_lines.sqlite'
FIELDS = ['name', 'description', 'ingredients', 'steps', 'tags', 'ingredient_lines']


def h64(text):
    return int.from_bytes(hashlib.blake2b(text.encode('utf-8'), digest_size=8).digest(), 'little', signed=True)


def norm(text):
    return re.sub(r'\s+', ' ', text.strip().lower())


class Counter:
    """All texts of one field: total characters, and hashes + lengths for the distinct counts."""

    def __init__(self):
        self.items = 0
        self.chars = 0
        self.hashes, self.norm_hashes = array('q'), array('q')
        self.lengths, self.norm_lengths = array('l'), array('l')

    def add(self, texts):
        for t in texts:
            if not isinstance(t, str) or not t.strip():
                continue
            self.items += 1
            self.chars += len(t)
            self.hashes.append(h64(t))
            self.lengths.append(len(t))
            n = norm(t)
            self.norm_hashes.append(h64(n))
            self.norm_lengths.append(len(n))

    def result(self):
        out = {'texts': self.items, 'chars': self.chars}
        for key, hs, ls in (('distinct', self.hashes, self.lengths),
                            ('distinctNormalised', self.norm_hashes, self.norm_lengths)):
            h, idx = np.unique(np.frombuffer(hs, dtype=np.int64), return_index=True)
            out[key] = {'texts': int(len(h)), 'chars': int(np.asarray(ls, dtype=np.int64)[idx].sum())}
        return out


def as_list(value):
    if not isinstance(value, str):
        return []
    try:
        parsed = ast.literal_eval(value)
    except (ValueError, SyntaxError):
        return [value]
    return [str(x) for x in parsed] if isinstance(parsed, (list, tuple)) else [str(parsed)]


def main(out_path, sample_path, seed, n):
    started = time.time()
    dupes = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv', usecols=['kaggle_id'])['kaggle_id'])
    counters = {f: Counter() for f in FIELDS}
    ids, recipes, by_source = [], 0, {}
    for source, path in SOURCES:
      for chunk in pd.read_csv(path, usecols=['id', 'name', 'description', 'ingredients', 'steps', 'tags'],
                               chunksize=20000):
        if source == 'kaggle':
            chunk = chunk[~chunk['id'].isin(dupes)]
        recipes += len(chunk)
        by_source[source] = by_source.get(source, 0) + len(chunk)
        ids.extend(chunk['id'].tolist())
        counters['name'].add(chunk['name'].tolist())
        counters['description'].add(chunk['description'].tolist())
        for col in ('ingredients', 'steps', 'tags'):
            for value in chunk[col].tolist():
                counters[col].add(as_list(value))
    connection = sqlite3.connect(f'file:{LINES.as_posix()}?mode=ro', uri=True)
    wanted = set(ids)
    line_recipes = 0
    for rid, lines in connection.execute('SELECT id, lines FROM lines'):
        if rid in wanted:
            line_recipes += 1
            counters['ingredient_lines'].add(json.loads(lines))
    fields = {f: c.result() for f, c in counters.items()}
    shown = ['name', 'description', 'ingredient_lines', 'steps']
    result = {
        'chapter': 'ch96',
        'method': 'read-only scan of the whole catalogue the ML service serves: recipes_processed.csv (Food.com RAW) and recipes_extended.csv (Kaggle; Kaggle copies of RAW recipes dropped, as the ML service) plus recipe_ingredient_lines.sqlite; characters = Python len() of the text; distinct = exact text, distinctNormalised = lower-cased with spaces squeezed (a cache would translate each once)',
        'recipes': recipes,
        'recipesBySource': by_source,
        'recipesWithIngredientLines': line_recipes,
        'fields': fields,
        'shownOnRecipePage': shown,
        'shownTotal': {
            'chars': sum(fields[f]['chars'] for f in shown),
            'distinctChars': sum(fields[f]['distinct']['chars'] for f in shown),
            'distinctNormalisedChars': sum(fields[f]['distinctNormalised']['chars'] for f in shown),
        },
        'seconds': round(time.time() - started, 1),
    }
    # Sample for the trial: seed not used before, from the same catalogue.
    rng = np.random.default_rng(seed)
    picked = set(int(x) for x in rng.choice(np.asarray(ids), size=n, replace=False))
    rows = []
    for source, path in SOURCES:
      for chunk in pd.read_csv(path, usecols=['id', 'name', 'description', 'ingredients', 'steps'], chunksize=20000):
        chunk = chunk[chunk['id'].isin(picked)]
        for r in chunk.itertuples(index=False):
            got = connection.execute('SELECT lines FROM lines WHERE id = ?', (int(r.id),)).fetchone()
            rows.append({'id': int(r.id), 'source': source, 'name': r.name,
                         'description': r.description if isinstance(r.description, str) else '',
                         'ingredients': as_list(r.ingredients),
                         'ingredientLines': json.loads(got[0]) if got else [],
                         'steps': as_list(r.steps)})
    rows.sort(key=lambda x: x['id'])
    result['sample'] = {'seed': seed, 'n': len(rows), 'file': Path(sample_path).name}
    Path(sample_path).write_text(json.dumps({'seed': seed, 'recipes': rows}, ensure_ascii=False, indent=1),
                                 encoding='utf-8')
    Path(out_path).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: v for k, v in result.items() if k != 'fields'}, ensure_ascii=False))
    for f, v in fields.items():
        print(f, v)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]) if len(sys.argv) > 4 else 200)
