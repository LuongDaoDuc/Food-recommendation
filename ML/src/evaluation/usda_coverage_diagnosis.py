"""ch102a (dev only): why most eligible recipes are not trusted by the ch101f build.

Same settings as ML/src/preprocessing/build_micronutrient_estimates.py (sr_fndds + hand table + 5 % + retention).
For a random sample of the eligible population it records:
  * unmatched lines (line with an amount and no FDC match): the parser's first name, counted per recipe;
  * recipes whose fit misses Food.com by more than TOL: which of the nine nutrients miss, in which direction,
    and whether the recipe has matched lines without grams (free lines);
  * for the misses, the FDC food behind the line that carries most of the missed nutrient (suspect matches).
Dev sample only: nothing here is a result to report as accuracy.

Run with the trial venv (ingredient-parser-nlp, pandas, scipy):
    <venv>\\Scripts\\python -I ML/src/evaluation/usda_coverage_diagnosis.py <seed> <n> <out.json>
"""
import collections
import json
import os
import sys
import time
from pathlib import Path

os.environ.setdefault('FDC_TABLE', '1')  # ch109c: FDC_TABLE=7 = all hand-table batches
os.environ.update({'FDC_MATCH': 'sr_fndds', 'FDC_MISSING_MAX': '0.05', 'RETENTION': '1'})
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import usda_estimate_trial as base  # noqa: E402
import usda_fit_trial as fit  # noqa: E402


def unmatched_names(recipe, fdc, parse_ingredient):
    names = []
    for line in recipe['lines']:
        try:
            parsed = parse_ingredient(line, foundation_foods=True)
        except Exception:
            names.append('<parse error>')
            continue
        if base.first_food(parsed, fdc) is None and parsed.amount:
            names.append(parsed.name[0].text.lower().strip() if parsed.name else '<no name>')
    return names


def main(seed, n, out_path):
    from ingredient_parser import parse_ingredient
    started = time.time()
    base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    pop_n, _, recipes = base.population(seed, n, fit.FOODCOM9)
    fdc = base.Fdc()
    groups = collections.Counter()
    names_by_recipe = collections.Counter()      # recipes in which the name is unmatched
    names_only_miss = collections.Counter()      # ... and it is the recipe's only unmatched line
    miss_key = collections.Counter()
    miss_dir = collections.Counter()
    miss_count = collections.Counter()
    suspect = collections.Counter()              # (nutrient, FDC food) carrying most of a missed nutrient
    free_lines_in_miss = 0
    free_why = collections.Counter()             # reason a matched line has no grams, in off-TOL recipes
    free_food = collections.Counter()            # (reason, FDC food) of those lines
    free_all = collections.Counter()             # reason, over every matched line of the sample
    examples = []
    for recipe in recipes:
        rows, unmatched = fit.parse_lines(recipe, fdc, parse_ingredient)
        fc, servings = recipe['foodcom'], recipe['servings']
        for r in rows:
            free_all[r['how'] if r['grams'] is None else 'has_grams'] += 1
        x, used = fit.fit(rows, fc, servings, fit.FIT)
        est = fit.totals(rows, x, servings) if x is not None else None
        if unmatched:
            names = unmatched_names(recipe, fdc, parse_ingredient)
            for name in set(names):
                names_by_recipe[name] += 1
            if len(names) == 1:
                names_only_miss[names[0]] += 1
        if x is None or len(used) < fit.PARAMS['MIN_KEYS']:
            groups['few_keys' + ('+unmatched' if unmatched else '')] += 1
            continue
        missed = [k for k in used if abs(est[k] - fc[k]) / max(fc[k], fit.FLOOR[k]) > fit.PARAMS['TOL']]
        if not missed and not unmatched:
            groups['trusted'] += 1
            continue
        if unmatched:
            groups['unmatched' + ('+off_tol' if missed else '_only')] += 1
            if missed:
                continue
            continue
        groups['off_tol'] += 1
        miss_count[min(len(missed), 4)] += 1
        if any(r['grams'] is None for r in rows):
            free_lines_in_miss += 1
        for r in rows:
            if r['grams'] is None:
                free_why[r['how']] += 1
                free_food[(r['how'], r['fdc'])] += 1
        for k in missed:
            miss_key[k] += 1
            miss_dir[(k, 'high' if est[k] > fc[k] else 'low')] += 1
            carried = [(xi * (r['perG'][k] or 0.0), r['fdc']) for xi, r in zip(x, rows)]
            top = max(carried, default=(0, None))
            if est[k] > fc[k] and top[1]:
                suspect[(k, top[1])] += 1
        if len(examples) < 40:
            examples.append({'id': recipe['id'], 'name': recipe['name'], 'missed': {
                k: {'est': round(est[k], 1), 'foodcom': fc[k]} for k in missed},
                'lines': recipe['lines'][:12], 'matched': [r['fdc'] for r in rows]})
    out = {
        'chapter': 'ch102a', 'role': 'dev', 'seed': seed, 'n': n, 'population': pop_n,
        'settings': {k: os.environ[k] for k in ('FDC_MATCH', 'FDC_TABLE', 'FDC_MISSING_MAX', 'RETENTION', 'FDC_PORTIONS') if k in os.environ},
        'params': fit.PARAMS, 'groups': dict(groups),
        'offTol': {'byMissedCount': dict(sorted(miss_count.items())), 'byNutrient': dict(miss_key.most_common()),
                   'byDirection': {f'{k}:{d}': v for (k, d), v in miss_dir.most_common()},
                   'withFreeLines': free_lines_in_miss,
                   'freeLineReasons': dict(free_why.most_common()),
                   'freeLineFoods': [{'why': w, 'fdc': f, 'lines': v} for (w, f), v in free_food.most_common(80)],
                   'allMatchedLines': dict(free_all.most_common()),
                   'suspectHigh': [{'nutrient': k, 'fdc': f, 'recipes': v} for (k, f), v in suspect.most_common(60)]},
        'unmatched': {'namesByRecipe': names_by_recipe.most_common(150),
                      'namesOnlyMiss': names_only_miss.most_common(150)},
        'examples': examples, 'seconds': round(time.time() - started),
    }
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({'groups': out['groups'], 'byNutrient': out['offTol']['byNutrient'],
                      'byMissedCount': out['offTol']['byMissedCount'],
                      'freeLineReasons': out['offTol']['freeLineReasons'],
                      'allMatchedLines': out['offTol']['allMatchedLines'], 'seconds': out['seconds']}))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3])
