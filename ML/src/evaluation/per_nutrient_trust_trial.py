"""ch109c (measure only): idea A, trust a recipe that misses at most ONE of the nine Food.com nutrients.

Today (ch101b-ch109) a recipe is trusted when every nutrient used in the fit is within TOL (15 %) of
Food.com. Idea A adds the recipes that miss exactly one. Nothing checks vitamins and minerals directly, so
the check is the one of ch101b: each nutrient in turn is hidden from the fit and from the trust test, and its
estimate is compared with Food.com, separately for
  * strict: the other used nutrients all within TOL (today's rule),
  * oneOff: exactly one of the other used nutrients misses (the recipes idea A would add).
Sodium is the main stand-in (a mineral that comes mostly from a few ingredients).

Decision rule, fixed BEFORE the held-out run (PREREGISTERED below): idea A passes only when, for hidden
sodium, oneOff's median error is at most strict's + 3 points AND its share within 20 % is at most 5 points
below strict's. The other eight hidden nutrients are reported, not used for the decision.

Run with the trial venv, settings as the ch109c build (FDC_TABLE=7):
    <venv>\\Scripts\\python -I ML/src/evaluation/per_nutrient_trust_trial.py <seed> <n> <out.json> [yield]
"""
import json
import os
import sys
import time
from pathlib import Path

os.environ.setdefault('FDC_TABLE', '7')
os.environ.update({'FDC_MATCH': 'sr_fndds', 'FDC_MISSING_MAX': '0.05', 'RETENTION': '1'})
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np  # noqa: E402
import usda_estimate_trial as base  # noqa: E402
import usda_fit_trial as fit  # noqa: E402

PREREGISTERED = {'nutrient': 'sodium_mg', 'maxMedianExtra': 0.03, 'maxWithin20Drop': 0.05}


def misses(est, fc, used):
    return [k for k in used if abs(est[k] - fc[k]) / max(fc[k], fit.FLOOR[k]) > fit.PARAMS['TOL']]


def eligible(used, unmatched):
    return len(used) >= fit.PARAMS['MIN_KEYS'] and not (fit.PARAMS['REQUIRE_ALL_MATCHED'] and unmatched)


def main(seed, n, out_path, by_yield):
    from importlib.metadata import version
    from ingredient_parser import parse_ingredient
    if by_yield:
        os.environ['FDC_SERVINGS'] = 'yield'
    started = time.time()
    base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    pop_n, pop_by_source, recipes = base.population(seed, n, fit.FOODCOM9)
    fdc = base.Fdc()
    hidden = {k: {'strict': [], 'oneOff': []} for k in fit.FIT}
    groups = {'strict': 0, 'oneOff': 0, 'twoOrMore': 0, 'notEligible': 0, 'noFit': 0}
    one_off_which, one_off_all13 = {}, 0
    for recipe in recipes:
        rows, unmatched = fit.parse_lines(recipe, fdc, parse_ingredient)
        fc, servings = recipe['foodcom'], recipe['servings']
        for k in fit.FIT:
            x, used = fit.fit(rows, fc, servings, [j for j in fit.FIT if j != k])
            if x is None or not eligible(used, unmatched):
                continue
            est = fit.totals(rows, x, servings)
            off = misses(est, fc, used)
            if len(off) <= 1:
                hidden[k]['strict' if not off else 'oneOff'].append((est[k], fc[k]))
        x, used = fit.fit(rows, fc, servings, fit.FIT)
        if x is None:
            groups['noFit'] += 1
            continue
        if not eligible(used, unmatched):
            groups['notEligible'] += 1
            continue
        est = fit.totals(rows, x, servings)
        off = misses(est, fc, used)
        group = 'strict' if not off else 'oneOff' if len(off) == 1 else 'twoOrMore'
        groups[group] += 1
        if group == 'oneOff':
            one_off_which[off[0]] = one_off_which.get(off[0], 0) + 1
            one_off_all13 += all(est[k] is not None for k in base.MICRO)
    report = {k: {g: fit.summary(v) for g, v in parts.items()} for k, parts in hidden.items()}
    s = report[PREREGISTERED['nutrient']]
    passed = (s['strict'].get('n') and s['oneOff'].get('n')
              and s['oneOff']['medianAbsRelError'] <= s['strict']['medianAbsRelError'] + PREREGISTERED['maxMedianExtra']
              and s['oneOff']['within20pct'] >= s['strict']['within20pct'] - PREREGISTERED['maxWithin20Drop'])
    result = {
        'chapter': 'ch109c', 'what': 'idea A: trust recipes that miss exactly one of the nine Food.com nutrients',
        'seed': seed, 'n': len(recipes), 'sampleRole': 'holdout', 'servingsBasis': 'yield' if by_yield else 'servings',
        'population': {'recipes': pop_n, 'bySource': pop_by_source},
        'settings': {k: os.environ.get(k) for k in ('FDC_MATCH', 'FDC_TABLE', 'FDC_MISSING_MAX', 'RETENTION', 'FDC_SERVINGS')},
        'params': fit.PARAMS, 'preregistered': PREREGISTERED,
        'groups': groups, 'shares': {g: round(c / len(recipes), 4) for g, c in groups.items()},
        'oneOffMissedNutrient': dict(sorted(one_off_which.items(), key=lambda kv: -kv[1])),
        'oneOffWithAll13Micro': round(one_off_all13 / len(recipes), 4),
        'hidden': report, 'passed': bool(passed),
        'tools': {'ingredient_parser_nlp': version('ingredient-parser-nlp'), 'python': sys.version.split()[0]},
        'seconds': round(time.time() - started, 1),
    }
    Path(out_path).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('servingsBasis', 'groups', 'shares', 'oneOffMissedNutrient', 'passed')}))
    for k, parts in report.items():
        print(f'{k:16s}', ' | '.join(f"{g} n={v.get('n')} med={v.get('medianAbsRelError')} w20={v.get('within20pct')}"
                                     for g, v in parts.items()))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], len(sys.argv) > 4 and sys.argv[4] == 'yield')
