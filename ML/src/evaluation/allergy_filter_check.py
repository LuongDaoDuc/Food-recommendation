"""Chapter 76: what the new diet rules (v3) and excluded-ingredient rules change.

Loads the real engine once (read-only) and compares, on the same catalogue:

* diet flags: rules v2 and v3 on the RAW recipes (Kaggle-only recipes have no
  flags), with the ingredient strings behind the newly rejected recipes;
* excluded ingredients: ``excluded_mask`` (chapters 50-75: the typed string
  only) and ``request_mask`` (plus other number, plus the foods of a group
  word), with the time of one uncached call and the food that excluded a recipe.

These counts show how many recipes change, not how many verdicts are right: no
recipe was labelled by hand. "Nothing let through" is checked for every term.

    venv\\Scripts\\python -I ML/src/evaluation/allergy_filter_check.py <out.json>

``--serve-before`` instead starts the ML service with the rules of chapter 75
(diet rules v2, typed string only), for the "before" held-out plans.
"""

import json
import random
import re
import sys
import time
from collections import Counter
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

import numpy as np  # noqa: E402

from recommendation import dietary as d  # noqa: E402
from recommendation import ingredient_exclusion as ie  # noqa: E402
from service.engine import RecommendationEngine  # noqa: E402

PLURALS = ['peanuts', 'eggs', 'almonds', 'shrimps', 'tomatoes', 'strawberries',
           'strawberry', 'mushrooms', 'oats', 'hens']
GROUP_WORDS = ['dairy', 'gluten', 'fish', 'shellfish', 'seafood', 'nut', 'nuts',
               'tree nuts', 'soy', 'meat', 'poultry']
UNCHANGED = ['egg', 'milk', 'peanut', 'wheat', 'shrimp']
SEED = 76


def first_food(value, name):
    """(food word, 'list', 'name_lines' or 'steps') that puts a text in group ``name``."""
    head, _, rest = value.partition(ie.NAME_MARK)
    rest, _, steps = rest.partition(ie.STEPS_MARK)
    for where, part in (('list', head), ('name_lines', rest)):
        for basic in ie.GROUPS[name][1]:
            terms, safe, _words = ie._BASIC[basic]
            skip = '(?:{})\\b|'.format('|'.join(safe)) if safe else ''
            for match in re.finditer(r'\b(?:{}((?:{})(?:e?s)?\b))'.format(skip, terms), part):
                if match.group(1) is not None:
                    return match.group(1), where
    for basic in ie.GROUPS[name][1]:
        for word in ie._BASIC[basic][2]:
            if word in steps and ie.found_in_steps(steps, basic):
                return word, 'steps'
    return 'other number of the word', 'typed word'


def main(out_path):
    from recommendation.data_loader import load_and_prepare_data
    started = time.perf_counter()
    engine = RecommendationEngine(load_and_prepare_data())
    load_s = round(time.perf_counter() - started, 1)
    frame = engine.ranking_df
    text = frame['_search_text']
    kaggle = (engine.recipes_df['source'] == 'kaggle').to_numpy()
    print('loaded', len(frame), load_s, 's', flush=True)

    raw_text = text[~kaggle]
    t0 = time.perf_counter()
    v2 = d.dietary_flags_from_text(raw_text, d.RULES_V2)
    t1 = time.perf_counter()
    v3 = d.dietary_flags_from_text(raw_text, d.RULES_V3)
    t2 = time.perf_counter()
    rng = random.Random(SEED)
    diets = []
    for flag in d.DIETARY_FLAGS:
        changed = (v2[flag] & ~v3[flag]).to_numpy()
        reasons = Counter()
        rows = np.flatnonzero(changed)
        ingredients = frame.loc[~kaggle, 'ingredients']
        for position in rows:
            reasons.update({i.lower() for i in d.violating_ingredients(
                ingredients.iloc[position], flag, d.RULES_V3)})
        diets.append({
            'flag': flag, 'passV2': int(v2[flag].sum()), 'passV3': int(v3[flag].sum()),
            'newlyRejected': int(changed.sum()),
            'newlyAccepted': int((~v2[flag] & v3[flag]).sum()),
            'topIngredients': reasons.most_common(15),
            'distinctIngredients': len(reasons),
        })
        print({k: v for k, v in diets[-1].items() if k != 'topIngredients'}, flush=True)

    basics = []
    for basic in ie._BASIC:
        t = time.perf_counter()
        mask = engine._basic_mask(text, basic)
        basics.append({'group': basic, 'excluded': int(mask.sum()),
                       'ms': round((time.perf_counter() - t) * 1000)})
        print(basics[-1], flush=True)
    terms = []
    for kind, words in (('number', PLURALS), ('group', GROUP_WORDS), ('unchanged', UNCHANGED)):
        for term in words:
            before = ie.excluded_mask(text, term).to_numpy()
            t = time.perf_counter()
            after = ie.request_mask(text, term, engine._basic_mask).to_numpy()
            ms = round((time.perf_counter() - t) * 1000)
            new = after & ~before
            row = {
                'term': term, 'kind': kind, 'excludedBefore': int(before.sum()),
                'excludedAfter': int(after.sum()), 'newlyExcluded': int(new.sum()),
                'newlyExcludedRaw': int((new & ~kaggle).sum()),
                'newlyExcludedKaggle': int((new & kaggle).sum()),
                'letThrough': int((before & ~after).sum()), 'uncachedMs': ms,
            }
            name = ie.group_of(term)
            if name:
                where, foods, step_foods = Counter(), Counter(), Counter()
                positions = np.flatnonzero(new)
                for position in positions:
                    food, place = first_food(text.iloc[position], name)
                    where[place] += 1
                    foods[food] += 1
                    if place == 'steps':
                        step_foods[food] += 1
                row['foundIn'] = dict(where)
                row['topFoods'] = foods.most_common(15)
                row['stepOnlyFoods'] = step_foods.most_common(12)
                row['sample'] = [
                    {'id': int(frame['id'].iloc[p]), 'name': str(frame['name'].iloc[p]),
                     'food': first_food(text.iloc[p], name)}
                    for p in rng.sample(list(positions), min(5, len(positions)))]
            terms.append(row)
            print({k: v for k, v in row.items() if k not in ('sample', 'topFoods')}, flush=True)

    output = {
        'generatedUtc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'recipes': int(len(frame)), 'rawRecipes': int((~kaggle).sum()),
        'kaggleRecipes': int(kaggle.sum()), 'engineLoadSeconds': load_s,
        'flagSeconds': {'v2': round(t1 - t0, 1), 'v3': round(t2 - t1, 1)},
        'dietFlags': diets, 'basicGroups': basics, 'exclusion': terms, 'sampleSeed': SEED,
        'notes': [
            'Counts are of changed recipes; no recipe verdict was labelled by hand.',
            'The word lists were written by Claude, not by a dietitian.',
            'before = excluded_mask (ch.50-75), after = request_mask (ch.76).',
            'A request with excluded ingredients also leaves out incomplete Kaggle recipes (ch.53); not counted here.',
            'Times on the development machine: basicGroups = first use of a group; uncachedMs = one term, groups already cached.',
        ],
    }
    Path(out_path).write_text(json.dumps(output, indent=1, ensure_ascii=False), encoding='utf-8')
    print('Saved', out_path)


def serve_before():
    from service import engine as engine_module
    from service import server

    d.RULES = d.RULES_V2
    engine_module.request_mask = lambda text, term, basic=None: ie.excluded_mask(text, term)
    server.logger.warning('Chapter 75 filters patched in (chapter 76 "before").')
    server.main()


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if sys.argv[1:] == ['--serve-before']:
        serve_before()
        sys.exit()
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
