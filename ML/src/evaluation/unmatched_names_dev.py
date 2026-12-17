"""ch109c (dev only): the ingredient names that keep untrusted recipes from the USDA estimate, with FDC candidates.

Sample (seed) of the recipes of recipe_micronutrients.sqlite with trusted = 0 and unmatched_lines >= 1. Every line
is parsed (ch101f/ch109 settings, FDC_TABLE as set, default 1); a line with an amount and no FDC food is
"unmatched" and its parser name is counted (recipes per name). For the most frequent names the output lists up
to three example lines and FDC candidates (SR Legacy / FNDDS descriptions sharing the most words with the name,
with how many portions each has), for a person (here: Claude) to choose from. Also counted: how often each name
is MATCHED automatically elsewhere in the sample (a table entry would override those matches).

    <venv_usda>\\Scripts\\python -I ML/src/evaluation/unmatched_names_dev.py <seed> <n> <top> <out.json>
"""
import collections
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

os.environ.setdefault('FDC_TABLE', '1')
os.environ.update({'FDC_MATCH': 'sr_fndds', 'FDC_MISSING_MAX': '0.05'})
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np  # noqa: E402
import usda_estimate_trial as base  # noqa: E402

PROCESSED = base.PROCESSED
WORD = re.compile(r'[a-z]+')
STOP = {'and', 'or', 'with', 'of', 'the', 'a', 'in', 'to', 'for', 'nfs', 'raw', 'fresh'}


def words(text):
    return {base.singular(w) for w in WORD.findall(str(text).lower()) if w not in STOP}


def main(seed, n, top, out_path):
    from ingredient_parser import parse_ingredient
    started = time.time()
    base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    fdc = base.Fdc()
    ro = lambda name: sqlite3.connect(PROCESSED.joinpath(name).resolve().as_uri() + '?mode=ro', uri=True)
    ids = sorted(r[0] for r in ro('recipe_micronutrients.sqlite').execute(
        'SELECT id FROM micros WHERE trusted = 0 AND unmatched_lines >= 1'))
    rng = np.random.default_rng(seed)
    picked = [ids[i] for i in np.sort(rng.choice(len(ids), size=n, replace=False))]
    lines_db = ro('recipe_ingredient_lines.sqlite')
    recipes_by_name, matched_by_name = collections.Counter(), collections.Counter()
    examples = collections.defaultdict(list)
    per_recipe = []
    for rid in picked:
        lines = json.loads(lines_db.execute('SELECT lines FROM lines WHERE id = ?', (rid,)).fetchone()[0])
        names = set()
        for line in lines:
            try:
                parsed = parse_ingredient(line, foundation_foods=True)
            except Exception:
                names.add('<parse error>')
                continue
            name = parsed.name[0].text.lower().strip() if parsed.name else '<no name>'
            if base.ignored(parsed):  # FDC_TABLE=2 (ch109c): not counted as unmatched
                continue
            if base.first_food(parsed, fdc) is None:
                if parsed.amount:
                    names.add(name)
                    if len(examples[name]) < 3:
                        examples[name].append(line)
            else:
                matched_by_name[name] += 1
        for name in names:
            recipes_by_name[name] += 1
        per_recipe.append({'id': rid, 'unmatched': sorted(names)})
    candidates_pool = [(i, d, words(d)) for i, d in fdc.descriptions.items()
                       if fdc.types[i] in ('sr_legacy_food', 'survey_fndds_food')]
    top_names = []
    for name, count in recipes_by_name.most_common(top):
        w = words(name)
        scored = sorted(((len(w & dw) / len(w | dw) if w else 0, -len(d), i, d) for i, d, dw in candidates_pool),
                        reverse=True)[:6]
        top_names.append({'name': name, 'recipes': count, 'matchedElsewhere': matched_by_name.get(name, 0),
                          'lines': examples[name],
                          'candidates': [{'desc': d, 'type': fdc.types[i][:3], 'portions': len(fdc.portions.get(i, []))}
                                         for s, _, i, d in scored if s > 0]})
    out = {'chapter': 'ch109c', 'role': 'dev sample, names to map by hand', 'seed': seed, 'n': n,
           'population': len(ids), 'table': os.environ['FDC_TABLE'], 'distinctNames': len(recipes_by_name),
           'topNames': top_names, 'recipes': per_recipe, 'seconds': round(time.time() - started)}
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: out[k] for k in ('population', 'distinctNames', 'seconds')}))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4])
