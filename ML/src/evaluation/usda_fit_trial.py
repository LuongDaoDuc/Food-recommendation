"""Trial (ch101b, ideas 1 + 2): fit ingredient grams to the nutrients Food.com publishes, then flag trusted recipes.

ch101 (usda_estimate_trial.py) turned ingredient lines into grams and FDC nutrients; its calories missed
Food.com's by a median 24.6 % on the held-out sample. Food.com publishes nine values per serving:
energy, fat, saturated fat, cholesterol, sodium, carbohydrate, fiber, sugar, protein.

Idea 1 (fit): the grams of every matched line become unknowns x_i, solved by bounded linear least squares:
  * one row per published nutrient k: (sum_i x_i * a_ik / servings - F_k) / s_k, s_k = max(F_k, FLOOR_k);
    a nutrient is used only when every matched line of the recipe has it in FDC;
  * a line with parsed grams g_i stays in [g_i * LO, g_i * HI] and is pulled to g_i by sqrt(LAM) * (x_i/g_i - 1);
  * a matched line without grams ("salt", "1 bay leaf" with no FDC portion) is in [0, FREE_CAP * servings]
    and pulled to 0 by sqrt(LAM_FREE) * x_i / FREE_REF.
  Lines without an FDC match cannot take part.
Idea 2 (trust): after the fit, a recipe is trusted when every nutrient used is within TOL of Food.com
(relative to s_k), at least MIN_KEYS nutrients were used and (REQUIRE_ALL_MATCHED) no line with an amount
was left without an FDC match.

Check without the answer: each of the nine nutrients in turn is left out of the fit and the trust test, and
its estimate is compared with Food.com: before the fit (ch101 grams), after the fit, and on trusted recipes.
The left-out nutrient stands in for the vitamins and minerals, which have nothing to compare with. Sodium is
the closest stand-in (a mineral that comes mostly from a few ingredients).

Run with the venv of usda_estimate_trial.py plus scipy:
    <venv>\\Scripts\\python -I ML/src/evaluation/usda_fit_trial.py <seed> <n> <out.json> <dev|holdout>
"""
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
from scipy.optimize import lsq_linear

sys.path.insert(0, str(Path(__file__).resolve().parent))
import usda_estimate_trial as base  # noqa: E402
import usda_retention as retention  # noqa: E402

FOODCOM9 = {
    'energy_kcal': 'calories_kcal', 'fat_g': 'fat_g', 'saturated_fat_g': 'saturated_fat_g',
    'cholesterol_mg': 'cholesterol_mg', 'sodium_mg': 'sodium_mg', 'carbohydrate_g': 'carbohydrate_g',
    'fiber_g': 'fiber_g', 'sugar_g': 'sugar_g', 'protein_g': 'protein_g',
}
FIT = list(FOODCOM9)
# Per serving: below these a relative error is measured against the floor (a few grams of sugar is "small").
FLOOR = {'energy_kcal': 50.0, 'fat_g': 3.0, 'saturated_fat_g': 1.0, 'cholesterol_mg': 15.0, 'sodium_mg': 100.0,
         'carbohydrate_g': 5.0, 'fiber_g': 1.0, 'sugar_g': 2.0, 'protein_g': 3.0}
PARAMS = {
    'LO': float(os.environ.get('FIT_LO', 1 / 3)), 'HI': float(os.environ.get('FIT_HI', 3.0)),
    'LAM': float(os.environ.get('FIT_LAM', 0.05)), 'LAM_FREE': float(os.environ.get('FIT_LAM_FREE', 0.05)),
    'FREE_REF': 100.0, 'FREE_CAP': float(os.environ.get('FIT_FREE_CAP', 200.0)),
    'TOL': float(os.environ.get('FIT_TOL', 0.15)), 'MIN_KEYS': int(os.environ.get('FIT_MIN_KEYS', 6)),
    'REQUIRE_ALL_MATCHED': os.environ.get('FIT_REQUIRE_ALL_MATCHED', '1') == '1',
}
ALL_KEYS = FIT + [k for k in base.MICRO if k not in FIT]


def parse_lines(recipe, fdc, parse_ingredient):
    """Matched lines as dicts: grams (None when not converted) and nutrients per gram (None when missing)."""
    rows, unmatched_with_amount = [], 0
    for line in recipe['lines']:
        try:
            parsed = parse_ingredient(line, foundation_foods=True)
        except Exception:  # counted as unmatched
            unmatched_with_amount += 1
            continue
        if base.ignored(parsed):  # ch109c, FDC_TABLE=2 only
            continue
        ff = base.first_food(parsed, fdc)
        if ff is None:
            unmatched_with_amount += 1 if parsed.amount else 0
            continue
        grams, how = base.to_grams(fdc, ff.fdc_id, parsed)
        per_g = {}
        for key in ALL_KEYS:
            value = fdc.nutrient(ff.fdc_id, key)
            per_g[key] = None if value is None else value / 100.0
        if os.environ.get('RETENTION', '0') == '1':
            method = retention.recipe_method(recipe.get('steps'))
            if retention.applies(ff.data_type, ff.text):
                group = getattr(fdc, 'groups', {}).get(ff.fdc_id)
                for key in [k for k in base.MICRO if k not in FOODCOM9]:  # sodium stays as Food.com sees it
                    if per_g.get(key) is not None:
                        per_g[key] *= retention.factor(group, method, key)
        rows.append({'grams': grams, 'how': how, 'perG': per_g, 'fdc': ff.text})
    return rows, unmatched_with_amount


def totals(rows, x, servings):
    out = {}
    total = sum(x)
    for key in ALL_KEYS:
        missing = sum(xi for xi, r in zip(x, rows) if r['perG'][key] is None)
        if not base.known_enough(missing, total):
            out[key] = None
        else:
            out[key] = sum(xi * r['perG'][key] for xi, r in zip(x, rows) if r['perG'][key] is not None) / servings
    return out


def baseline_x(rows):
    return [r['grams'] if r['grams'] is not None else 0.0 for r in rows]


def fit(rows, foodcom, servings, keys):
    """Grams per line after the fit, and the nutrients used."""
    used = [k for k in keys if all(r['perG'][k] is not None for r in rows)]
    if not rows or not used:
        return None, used
    p = PARAMS
    a, b, lower, upper = [], [], [], []
    for k in used:
        scale = max(foodcom[k], FLOOR[k])
        a.append([r['perG'][k] / servings / scale for r in rows])
        b.append(foodcom[k] / scale)
    for i, r in enumerate(rows):
        row = [0.0] * len(rows)
        if r['grams'] is not None and r['grams'] > 0:
            row[i] = np.sqrt(p['LAM']) / r['grams']
            b.append(np.sqrt(p['LAM']))
            lower.append(r['grams'] * p['LO'])
            upper.append(r['grams'] * p['HI'])
        else:
            row[i] = np.sqrt(p['LAM_FREE']) / p['FREE_REF']
            b.append(0.0)
            lower.append(0.0)
            upper.append(p['FREE_CAP'] * servings)
        a.append(row)
    result = lsq_linear(np.array(a), np.array(b), bounds=(np.array(lower), np.array(upper) + 1e-9))
    return list(result.x), used


def trusted(est, foodcom, used, unmatched):
    if len(used) < PARAMS['MIN_KEYS']:
        return False
    if PARAMS['REQUIRE_ALL_MATCHED'] and unmatched:
        return False
    return all(abs(est[k] - foodcom[k]) / max(foodcom[k], FLOOR[k]) <= PARAMS['TOL'] for k in used)


def summary(pairs):
    """pairs of (estimate, Food.com): error relative to max(Food.com, floor) is not used here, plain relative."""
    rel = [abs(e - f) / f for e, f in pairs if e is not None and f > 0]
    if not rel:
        return {'n': 0}
    arr = np.array(rel)
    return {'n': len(rel), 'medianAbsRelError': round(float(np.median(arr)), 4),
            'within20pct': round(float(np.mean(arr <= 0.2)), 4), 'within30pct': round(float(np.mean(arr <= 0.3)), 4)}


def main(seed, n, out_path, role):
    from importlib.metadata import version
    from ingredient_parser import parse_ingredient

    started = time.time()
    restricted = base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    pop_n, pop_by_source, recipes = base.population(seed, n, FOODCOM9)
    fdc = base.Fdc()
    leave_out = {k: {'baseline': [], 'fit': [], 'trusted': [], 'trustedBaseline': []} for k in FIT}
    full = {'trusted': 0, 'microAllKnownTrusted': 0, 'unmatchedFree': 0, 'usedKeys': []}
    per_recipe = []
    for recipe in recipes:
        rows, unmatched = parse_lines(recipe, fdc, parse_ingredient)
        fc, servings = recipe['foodcom'], recipe['servings']
        before = totals(rows, baseline_x(rows), servings) if rows else {k: None for k in ALL_KEYS}
        for k in FIT:
            x, used = fit(rows, fc, servings, [j for j in FIT if j != k])
            est = totals(rows, x, servings) if x is not None else {j: None for j in ALL_KEYS}
            leave_out[k]['baseline'].append((before[k], fc[k]))
            leave_out[k]['fit'].append((est[k], fc[k]))
            if x is not None and trusted(est, fc, used, unmatched):
                leave_out[k]['trusted'].append((est[k], fc[k]))
                leave_out[k]['trustedBaseline'].append((before[k], fc[k]))
        x, used = fit(rows, fc, servings, FIT)
        est = totals(rows, x, servings) if x is not None else {j: None for j in ALL_KEYS}
        ok = x is not None and trusted(est, fc, used, unmatched)
        full['trusted'] += ok
        full['microAllKnownTrusted'] += ok and all(est[k] is not None for k in base.MICRO)
        full['usedKeys'].append(len(used))
        per_recipe.append({'id': recipe['id'], 'source': recipe['source'], 'lines': len(recipe['lines']),
                           'matched': len(rows), 'unmatchedWithAmount': unmatched, 'usedKeys': len(used),
                           'trusted': bool(ok), 'method': retention.recipe_method(recipe.get('steps')),
                           'micro': {k: (None if est[k] is None else round(est[k], 3)) for k in base.MICRO}})
    k_used = np.array(full['usedKeys'])
    result = {
        'chapter': 'ch101b',
        'what': 'ideas 1 + 2: ingredient grams fitted to the nine nutrients Food.com publishes; trusted flag; '
                'each nutrient left out in turn and compared with Food.com',
        'seed': seed, 'sampleRole': role, 'n': len(recipes),
        'population': {'recipes': pop_n, 'bySource': pop_by_source,
                       'definition': 'as ch101, with all nine Food.com nutrients known'},
        'params': PARAMS, 'handTable': os.environ.get('FDC_TABLE', '0') != '0', 'handTableVersion': os.environ.get('FDC_TABLE', '0'), 'fillFromFndds': os.environ.get('FDC_FILL', '0') == '1', 'missingMassMax': float(os.environ.get('FDC_MISSING_MAX', '0')), 'retention': os.environ.get('RETENTION', '0') == '1', 'floors': FLOOR, 'fdcMatch': restricted,
        'tools': {'ingredient_parser_nlp': version('ingredient-parser-nlp'), 'scipy': version('scipy'),
                  'python': sys.version.split()[0]},
        'fullFit': {
            'trustedShare': round(full['trusted'] / len(recipes), 4),
            'trustedWithAll13Micro': round(full['microAllKnownTrusted'] / len(recipes), 4),
            'usedKeysMedian': float(np.median(k_used)), 'usedKeysAtLeastMin': round(float(np.mean(k_used >= PARAMS['MIN_KEYS'])), 4),
            'recipesWithUnmatchedLine': round(float(np.mean([r['unmatchedWithAmount'] > 0 for r in per_recipe])), 4),
        },
        'leaveOneOut': {k: {name: summary(v) for name, v in parts.items()} for k, parts in leave_out.items()},
        'seconds': round(time.time() - started, 1),
        'recipes': per_recipe,
    }
    Path(out_path).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps(result['fullFit']))
    for k, parts in result['leaveOneOut'].items():
        print(f'{k:16s}', ' | '.join(f"{name} n={s.get('n')} med={s.get('medianAbsRelError')} w20={s.get('within20pct')}"
                                     for name, s in parts.items()))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4])
