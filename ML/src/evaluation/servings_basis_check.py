"""ch109b (measure only): what do Food.com's nutrient values mean for recipes WITHOUT a servings count?

181,792 catalogue recipes (ch109a funnel) have the nine Food.com nutrients but no servings, so the ch101f build
skips them. Their numbers could be for the whole recipe, for one piece of the yield ("3 dozen"), or something else.
Check without guessing: estimate the whole-recipe calories from the ingredient lines (ch101 grams, no fit,
usda_estimate_trial settings sr_fndds + hand table) and divide by Food.com's calories.
  * control: recipes WITH servings; the ratio should sit near their servings count, else the check is useless;
  * test: recipes without servings; ratio near 1 -> whole recipe, near the yield count -> one piece.
Only recipes whose every line has grams are compared (no partial sums). yield_count = leading number of
yield_text ("dozen" x 12; a range "6-8" -> mean); None when there is no number.

    <venv_usda>\\Scripts\\python -I ML/src/evaluation/servings_basis_check.py <seed> <n_per_group> <out.json>
"""
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

os.environ.update({'FDC_MATCH': 'sr_fndds', 'FDC_TABLE': '1'})
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import usda_estimate_trial as base  # noqa: E402

PROCESSED = base.PROCESSED
COLS = ['id', 'servings', 'yield_text', 'calories_kcal']


def yield_count(text):
    if not isinstance(text, str):
        return None
    m = re.match(r'\s*(\d+(?:\.\d+)?)(?:\s+(\d+)/(\d+)|/(\d+))?(?:\s*(?:-|to)\s*(\d+(?:\.\d+)?))?\s*(\w*)', text)
    if not m:
        return None
    value = float(m.group(1))
    if m.group(2):
        value += float(m.group(2)) / float(m.group(3))
    elif m.group(4):
        value /= float(m.group(4))
    if m.group(5):
        value = (value + float(m.group(5))) / 2
    if m.group(6).lower() == 'dozen':
        value *= 12
    return value or None


def unit_word(text):
    if not isinstance(text, str):
        return '<none>'
    words = re.sub(r'^[\s\d./-]+', '', text).lower().split()
    return words[0] if words else '<number only>'


def pick(seed, n):
    lines_db = sqlite3.connect(PROCESSED.joinpath('recipe_ingredient_lines.sqlite').resolve().as_uri() + '?mode=ro',
                               uri=True)
    have = {r[0] for r in lines_db.execute("SELECT id FROM lines WHERE lines != '[]'")}
    raw_ids = set(pd.read_csv(PROCESSED / 'recipes_processed.csv', usecols=['id'])['id'])
    raw = pd.read_csv(PROCESSED / 'recipe_enrichment.csv', usecols=COLS)
    raw = raw[raw['id'].isin(raw_ids)]
    dupes = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv', usecols=['kaggle_id'])['kaggle_id'])
    kag = pd.read_csv(PROCESSED / 'recipes_extended.csv', usecols=COLS)
    kag = kag[~kag['id'].isin(dupes)]
    pop = pd.concat([raw, kag]).dropna(subset=['calories_kcal'])
    pop = pop[pop['id'].isin(have) & (pop['calories_kcal'] > 0)].sort_values('id').reset_index(drop=True)
    rng = np.random.default_rng(seed)
    groups = {}
    for name, sub in (('with_servings', pop[pop['servings'] > 0]), ('no_servings', pop[pop['servings'].isna()])):
        sub = sub.reset_index(drop=True)
        idx = np.sort(rng.choice(len(sub), size=n, replace=False))
        groups[name] = (len(sub), sub.iloc[idx])
    return groups, lines_db


def whole_calories(lines, fdc, parse_ingredient):
    total = 0.0
    for line in lines:
        try:
            parsed = parse_ingredient(line, foundation_foods=True)
        except Exception:
            return None
        ff = base.first_food(parsed, fdc)
        if ff is None:
            if parsed.amount:
                return None
            continue  # "salt to taste" style line without amount: ignored, as in ch101
        grams, _ = base.to_grams(fdc, ff.fdc_id, parsed)
        kcal = fdc.nutrient(ff.fdc_id, 'energy_kcal')
        if grams is None or kcal is None:
            return None
        total += grams * kcal / 100.0
    return total


def summary(ratios, refs):
    r = np.array(ratios)
    out = {'n': len(r), 'ratioMedian': round(float(np.median(r)), 2) if len(r) else None,
           'ratioQuartiles': [round(float(q), 2) for q in np.percentile(r, [25, 75])] if len(r) else None,
           'nearOne': round(float(np.mean((r >= 2 / 3) & (r <= 1.5))), 3) if len(r) else None}
    if refs is not None and len(r):
        ref = np.array(refs, dtype=float)
        ok = ~np.isnan(ref)
        q = r[ok] / ref[ok]
        out.update({'withReference': int(ok.sum()),
                    'nearReference': round(float(np.mean((q >= 2 / 3) & (q <= 1.5))), 3) if ok.any() else None,
                    'nearOneAmongWithReference': round(float(np.mean((r[ok] >= 2 / 3) & (r[ok] <= 1.5))), 3)
                    if ok.any() else None})
    return out


def main(seed, n, out_path):
    from ingredient_parser import parse_ingredient
    started = time.time()
    base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    fdc = base.Fdc()
    groups, lines_db = pick(seed, n)
    out = {'chapter': 'ch109b', 'role': 'measurement of the data (dev seed)', 'seed': seed, 'nPerGroup': n,
           'groups': {}}
    for name, (pop_n, sample) in groups.items():
        rows = []
        for r in sample.itertuples(index=False):
            lines = json.loads(lines_db.execute('SELECT lines FROM lines WHERE id = ?', (int(r.id),)).fetchone()[0])
            est = whole_calories(lines, fdc, parse_ingredient)
            rows.append({'id': int(r.id), 'servings': None if r.servings != r.servings else float(r.servings),
                         'yield': r.yield_text if isinstance(r.yield_text, str) else None,
                         'yieldCount': yield_count(r.yield_text), 'unit': unit_word(r.yield_text),
                         'foodcomKcal': float(r.calories_kcal),
                         'estWholeKcal': None if est is None else round(est, 1)})
        done = [x for x in rows if x['estWholeKcal']]
        ratio = [x['estWholeKcal'] / x['foodcomKcal'] for x in done]
        block = {'population': pop_n, 'sampled': len(rows), 'allLinesInGrams': len(done)}
        if name == 'with_servings':
            block['all'] = summary(ratio, [x['servings'] for x in done])
        else:
            block['all'] = summary(ratio, [x['yieldCount'] if x['yieldCount'] else np.nan for x in done])
            no_yield = [q for q, x in zip(ratio, done) if not x['yield']]
            block['noYieldText'] = summary(no_yield, None)
            by_unit = {}
            for unit in sorted({x['unit'] for x in done}, key=lambda u: -sum(x['unit'] == u for x in done))[:12]:
                sel = [(q, x) for q, x in zip(ratio, done) if x['unit'] == unit]
                by_unit[unit] = summary([q for q, _ in sel],
                                        [x['yieldCount'] if x['yieldCount'] else np.nan for _, x in sel])
            block['byYieldWord'] = by_unit
        block['rows'] = rows
        out['groups'][name] = block
    out['seconds'] = round(time.time() - started)
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({g: {k: v for k, v in b.items() if k != 'rows'} for g, b in out['groups'].items()}, indent=1))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3])
