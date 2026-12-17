"""ch109 live check: the running ML service serves the ch109 micronutrient file as intended.

Random ids (seed) from recipe_micronutrients.sqlite (= ch109 build):
  * yield_trusted: new in ch109 (table yield_servings, trusted = 1) -> estimate present, equal to the file;
  * old_trusted: trusted in ch101f -> estimate present and equal to the ch101f backup (unchanged);
  * untrusted: trusted = 0 -> no estimate.
GET /recipes/<id> for each, plus POST /recipes/batch with includeMicronutrients for the yield ids.

    venv\\Scripts\\python -I ML/src/evaluation/micronutrient_live_check.py <seed> <n> <out.json> [base_url]

ch109c (LIVE_CHECK=ch109c): recipe_micronutrients.sqlite = ch109c build (hand table v7), old = the ch109 copy:
  * gained: trusted now, not in ch109 -> estimate present, equal to the file;
  * kept: trusted in both -> estimate present, equal to the NEW file (values may change with the table);
  * lost: trusted in ch109, not now -> no estimate;
  * untrusted: trusted = 0 -> no estimate.
"""
import os
import json
import random
import sqlite3
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
sys.path.insert(0, str(ROOT / 'ML' / 'src'))
from recommendation.recipe_extras import MICRONUTRIENT_COLUMNS, _round_amount  # noqa: E402

COLS = ', '.join(c for c, _ in MICRONUTRIENT_COLUMNS)


def ro(name):
    return sqlite3.connect((PROCESSED / name).resolve().as_uri() + '?mode=ro', uri=True)


def expected(db, rid):
    row = db.execute(f'SELECT {COLS} FROM micros WHERE id = ? AND trusted = 1', (rid,)).fetchone()
    return None if row is None else {k: _round_amount(v) for (_, k), v in zip(MICRONUTRIENT_COLUMNS, row)}


def call(base, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read())


def main_ch109c(seed, n, out_path, base):
    new, old = ro('recipe_micronutrients.sqlite'), ro('recipe_micronutrients_ch109.sqlite')
    rng = random.Random(seed)
    trusted = lambda db: {r[0] for r in db.execute('SELECT id FROM micros WHERE trusted = 1')}
    tn, to = trusted(new), trusted(old)
    groups = {'gained': sorted(tn - to), 'kept': sorted(tn & to), 'lost': sorted(to - tn),
              'untrusted': sorted(r[0] for r in new.execute('SELECT id FROM micros WHERE trusted = 0'))}
    out = {'chapter': 'ch109c', 'seed': seed, 'n': n, 'groupSizes': {k: len(v) for k, v in groups.items()}, 'groups': {}}
    for name, ids in groups.items():
        picked = rng.sample(ids, min(n, len(ids)))
        result = {'checked': 0, 'ok': 0, 'notFound': 0, 'keptValuesChanged': 0, 'problems': []}
        for rid in picked:
            try:
                recipe = call(base, f'/recipes/{rid}')
            except urllib.error.HTTPError as exc:
                if exc.code == 404:
                    result['notFound'] += 1
                    continue
                raise
            got = recipe.get('estimatedMicronutrients')
            got = None if got is None else got['perServing']
            want = expected(new, rid)
            if name == 'kept' and want != expected(old, rid):
                result['keptValuesChanged'] += 1
            result['checked'] += 1
            if got == want:
                result['ok'] += 1
            elif len(result['problems']) < 10:
                result['problems'].append({'id': rid, 'got': got, 'want': want})
        if name == 'gained':
            batch = call(base, '/recipes/batch', {'recipeIds': picked, 'includeMicronutrients': True})
            items = batch if isinstance(batch, list) else batch.get('recipes', batch.get('items', []))
            result['batchWithEstimate'] = sum(1 for i in items if i.get('estimatedMicronutrients'))
            result['batchReturned'] = len(items)
        out['groups'][name] = result
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({'groupSizes': out['groupSizes']} | {g: {k: v for k, v in r.items() if k != 'problems'}
                      | {'problems': len(r['problems'])} for g, r in out['groups'].items()}, ensure_ascii=False))


def main(seed, n, out_path, base):
    new, old = ro('recipe_micronutrients.sqlite'), ro('recipe_micronutrients_ch101f.sqlite')
    rng = random.Random(seed)
    groups = {
        'yield_trusted': [r[0] for r in new.execute(
            'SELECT id FROM micros JOIN yield_servings USING (id) WHERE trusted = 1 ORDER BY id')],
        'old_trusted': [r[0] for r in old.execute('SELECT id FROM micros WHERE trusted = 1 ORDER BY id')],
        'untrusted': [r[0] for r in new.execute('SELECT id FROM micros WHERE trusted = 0 ORDER BY id')],
    }
    out = {'chapter': 'ch109', 'seed': seed, 'n': n, 'groups': {}}
    for name, ids in groups.items():
        picked = rng.sample(ids, n)
        result = {'checked': 0, 'ok': 0, 'notFound': 0, 'problems': []}
        for rid in picked:
            try:
                recipe = call(base, f'/recipes/{rid}')
            except urllib.error.HTTPError as exc:
                if exc.code == 404:  # a recipe of the file that the running catalogue does not serve
                    result['notFound'] += 1
                    continue
                raise
            got = recipe.get('estimatedMicronutrients')
            got = None if got is None else got['perServing']
            want = expected(old if name == 'old_trusted' else new, rid)
            if name == 'old_trusted' and want != expected(new, rid):
                result['problems'].append({'id': rid, 'why': 'ch109 file differs from ch101f'})
            result['checked'] += 1
            if got == want:
                result['ok'] += 1
            elif len(result['problems']) < 10:
                result['problems'].append({'id': rid, 'got': got, 'want': want})
            if name == 'yield_trusted' and 'example' not in result:
                result['example'] = {'id': rid, 'servings': recipe.get('servings'),
                                     'yieldText': recipe.get('yieldText')}
        if name == 'yield_trusted':
            batch = call(base, '/recipes/batch', {'recipeIds': picked, 'includeMicronutrients': True})
            items = batch if isinstance(batch, list) else batch.get('recipes', batch.get('items', []))
            result['batchWithEstimate'] = sum(1 for i in items if i.get('estimatedMicronutrients'))
            result['batchReturned'] = len(items)
        out['groups'][name] = result
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({g: {k: v for k, v in r.items() if k != 'problems'} | {'problems': len(r['problems'])}
                      for g, r in out['groups'].items()}, ensure_ascii=False))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    (main_ch109c if os.environ.get('LIVE_CHECK') == 'ch109c' else main)(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else 'http://127.0.0.1:8001')
