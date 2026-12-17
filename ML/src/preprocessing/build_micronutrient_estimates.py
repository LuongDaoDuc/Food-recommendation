"""ch101f: estimated vitamins and minerals per serving for every eligible recipe -> recipe_micronutrients.sqlite.

Method = the best of the ch101 trials (ML/src/evaluation/usda_*.py, docs/lich_su_chuong.md ch101-ch101e):
  ingredient-parser-nlp + FDC SR Legacy/FNDDS match, hand table usda_name_table.py (FDC_TABLE=1),
  grams fitted to the nine nutrients Food.com publishes, trusted flag (all used nutrients within 15 %),
  a nutrient is known when lines without it weigh <= 5 % (FDC_MISSING_MAX=0.05), cooking losses
  (USDA Retention Factors Release 6, RETENTION=1).
Eligible: catalogue recipes (RAW + Kaggle without ch51 duplicates) with ingredient lines, servings > 0 and
all nine Food.com nutrients. Every eligible recipe gets a row; only trusted rows are meant to be shown.
ch109 (MICRO_YIELD=1, default; 0 = the ch101f population): a recipe without servings whose yield text starts with
a number ("3 dozen", "24 cookies") uses that number as servings, because Food.com's nutrients for such recipes
are per unit of it (servings_basis_check.py; held-out check usda_fit_trial_yield_ch109.json). Those ids are listed
in table yield_servings(id, units). MICRO_OUT = another output file (default recipe_micronutrients.sqlite).

Output (read-only at run time, ML/src/recommendation reads it with sqlite3 only; no parser needed there):
  micros(id INTEGER PRIMARY KEY, trusted INTEGER, used_keys INTEGER, unmatched_lines INTEGER,
         method TEXT, <13 nutrient columns REAL, NULL = unknown>)
  meta(key TEXT PRIMARY KEY, value TEXT)

Run with the trial venv (ingredient-parser-nlp, pandas, scipy); resumable (ids already written are skipped):
    <venv>\\Scripts\\python -I ML/src/preprocessing/build_micronutrient_estimates.py [workers] [limit]
"""
import json
import multiprocessing as mp
import os
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
EVAL = ROOT / 'ML' / 'src' / 'evaluation'
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
OUT = Path(os.environ.get('MICRO_OUT') or PROCESSED / 'recipe_micronutrients.sqlite')
YIELD = os.environ.get('MICRO_YIELD', '1') == '1'
# MICRO_TABLE=N (ch109c): hand table with the ch109c batches up to N (usda_name_table.table_for); 7 = all.
SETTINGS = {'FDC_MATCH': 'sr_fndds', 'FDC_TABLE': os.environ.get('MICRO_TABLE', '1'), 'FDC_MISSING_MAX': '0.05', 'RETENTION': '1'}
MICRO = ['sodium_mg', 'vitamin_a_ug_rae', 'vitamin_c_mg', 'vitamin_d_ug', 'vitamin_e_mg', 'vitamin_b6_mg',
         'folate_ug_dfe', 'vitamin_b12_ug', 'calcium_mg', 'iron_mg', 'magnesium_mg', 'zinc_mg', 'potassium_mg']
COLS = ['calories_kcal', 'fat_g', 'saturated_fat_g', 'cholesterol_mg', 'sodium_mg', 'carbohydrate_g', 'fiber_g',
        'sugar_g', 'protein_g', 'servings']


def eligible():
    """(id, servings, foodcom dict, steps) of every eligible recipe, streamed."""
    import pandas as pd
    lines_db = sqlite3.connect(PROCESSED.joinpath('recipe_ingredient_lines.sqlite').resolve().as_uri() + '?mode=ro',
                               uri=True)
    have_lines = {row[0] for row in lines_db.execute("SELECT id FROM lines WHERE lines != '[]'")}
    sys.path.insert(0, str(EVAL))
    from usda_estimate_trial import yield_units
    raw_nut = pd.read_csv(PROCESSED / 'recipe_enrichment.csv', usecols=['id', 'yield_text'] + COLS).set_index('id')
    dupes = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv', usecols=['kaggle_id'])['kaggle_id'])
    for source, path in (('raw', PROCESSED / 'recipes_processed.csv'), ('kaggle', PROCESSED / 'recipes_extended.csv')):
        cols = ['id', 'steps'] + ([] if source == 'raw' else COLS + ['yield_text'])
        for chunk in pd.read_csv(path, usecols=cols, chunksize=20000):
            if source == 'raw':
                chunk = chunk.join(raw_nut, on='id', how='inner')
            else:
                chunk = chunk[~chunk['id'].isin(dupes)]
            units = chunk['yield_text'].map(yield_units)
            by_yield = chunk['servings'].isna() & units.notna() & YIELD
            chunk = chunk.assign(servings=chunk['servings'].where(~by_yield, units), by_yield=by_yield)
            chunk = chunk.dropna(subset=COLS)
            chunk = chunk[(chunk['servings'] > 0) & chunk['id'].isin(have_lines)]
            for r in chunk.itertuples(index=False):
                yield (int(r.id), source, float(r.servings), {c: float(getattr(r, c)) for c in COLS[:-1]}, r.steps,
                       bool(r.by_yield))


_STATE = {}


def _init():
    os.environ.update(SETTINGS)
    os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
    sys.path.insert(0, str(EVAL))
    import usda_estimate_trial as base
    import usda_fit_trial as fit
    from ingredient_parser import parse_ingredient
    base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    _STATE.update(base=base, fit=fit, parse=parse_ingredient, fdc=base.Fdc(),
                  lines=sqlite3.connect(PROCESSED.joinpath('recipe_ingredient_lines.sqlite').resolve().as_uri()
                                        + '?mode=ro', uri=True))


def _work(item):
    rid, source, servings, foodcom_raw, steps, _ = item
    fit, fdc = _STATE['fit'], _STATE['fdc']
    lines = json.loads(_STATE['lines'].execute('SELECT lines FROM lines WHERE id = ?', (rid,)).fetchone()[0])
    foodcom = {key: foodcom_raw[col] for key, col in fit.FOODCOM9.items()}
    recipe = {'lines': lines, 'steps': steps}
    try:
        rows, unmatched = fit.parse_lines(recipe, fdc, _STATE['parse'])
        x, used = fit.fit(rows, foodcom, servings, fit.FIT)
    except Exception as exc:  # one odd recipe must not stop the build
        return rid, 0, 0, -1, 'error:' + type(exc).__name__, [None] * len(MICRO)
    if x is None:
        return rid, 0, len(used), unmatched, None, [None] * len(MICRO)
    est = fit.totals(rows, x, servings)
    ok = fit.trusted(est, foodcom, used, unmatched)
    from usda_retention import recipe_method
    return rid, int(ok), len(used), unmatched, recipe_method(steps), [
        None if est[k] is None else round(est[k], 4) for k in MICRO]


def main(workers, limit):
    db = sqlite3.connect(OUT)
    db.execute('CREATE TABLE IF NOT EXISTS micros (id INTEGER PRIMARY KEY, trusted INTEGER, used_keys INTEGER, '
               'unmatched_lines INTEGER, method TEXT, ' + ', '.join(f'{k} REAL' for k in MICRO) + ')')
    db.execute('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)')
    db.execute('CREATE TABLE IF NOT EXISTS yield_servings (id INTEGER PRIMARY KEY, units REAL)')
    done = {row[0] for row in db.execute('SELECT id FROM micros')}

    yield_rows = []  # imap_unordered reads the generator in another thread: no sqlite there

    def pending():
        for item in eligible():
            if item[5]:
                yield_rows.append((item[0], item[2]))
            if item[0] not in done:
                yield item
    todo = pending()
    if limit:
        import itertools
        todo = itertools.islice(todo, limit)
    started, count = time.time(), 0
    insert = ('INSERT OR REPLACE INTO micros VALUES (' + ', '.join('?' * (5 + len(MICRO))) + ')')
    with mp.Pool(workers, initializer=_init) as pool:
        batch = []
        for rid, trusted, used, unmatched, method, values in pool.imap_unordered(_work, todo, chunksize=20):
            batch.append((rid, trusted, used, unmatched, method, *values))
            count += 1
            if len(batch) >= 500:
                db.executemany(insert, batch)
                db.commit()
                batch = []
                print(f'{count} recipes, {time.time() - started:.0f} s', flush=True)
        db.executemany(insert, batch)
    db.executemany('INSERT OR REPLACE INTO yield_servings VALUES (?, ?)', yield_rows)
    from importlib.metadata import version
    meta = {'chapter': ('ch109c' if SETTINGS['FDC_TABLE'] != '1' else 'ch109') if YIELD else 'ch101f', 'settings': json.dumps({**SETTINGS, 'MICRO_YIELD': int(YIELD)}), 'micronutrients': json.dumps(MICRO),
            'ingredient_parser_nlp': version('ingredient-parser-nlp'), 'built': time.strftime('%Y-%m-%d %H:%M'),
            'basis': 'per serving (Food.com servings; table yield_servings: per unit of the yield text); '
                     'trusted = 9 Food.com nutrients within 15 %'}
    db.executemany('INSERT OR REPLACE INTO meta VALUES (?, ?)', meta.items())
    db.commit()
    total, trusted = db.execute('SELECT COUNT(*), SUM(trusted) FROM micros').fetchone()
    print(json.dumps({'written': count, 'rows': total, 'trusted': trusted, 'seconds': round(time.time() - started)}))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 3, int(sys.argv[2]) if len(sys.argv) > 2 else 0)
