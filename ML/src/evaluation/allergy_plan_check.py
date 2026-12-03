"""Chapter 76: dishes of the held-out plans that the new filters reject.

Reads the before/after held-out runs (holdout_<case>_<tag>_ch76.json) and the
ingredients of the RAW recipes in them. Kaggle-only dishes are counted but not
checked: their search text is only built inside the engine. The check uses the
new rules themselves, so "after" must be 0 (it tests the wiring, not the rules).

    venv\\Scripts\\python -I ML/src/evaluation/allergy_plan_check.py <out.json>
"""

import json
import sys
from collections import Counter
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

import ast  # noqa: E402

import pandas as pd  # noqa: E402

from recommendation import dietary as d  # noqa: E402
from recommendation.ingredient_exclusion import request_mask  # noqa: E402

ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'
CASES = {
    'gluten_free': ('flag', ['gluten_free']), 'dairy_free': ('flag', ['dairy_free']),
    'vegan': ('flag', ['vegan']), 'egg_nut_milk': ('term', ['egg', 'nut', 'milk']),
    'dairy_gluten': ('term', ['dairy', 'gluten']),
}


def flat(value):
    if isinstance(value, list):
        for item in value:
            yield from flat(item)
    else:
        yield int(value)


def main(out_path):
    runs = {}
    for case in CASES:
        for tag in ('before', 'after'):
            data = json.loads((ASSETS / f'holdout_{case}_{tag}_ch76.json').read_text(encoding='utf-8'))
            runs[case, tag] = [list(flat(p['planRecipeIds'])) for p in data['profiles']]
    wanted = {i for plans in runs.values() for plan in plans for i in plan}
    frame = pd.read_csv(PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv',
                        usecols=['id', 'ingredients'])
    frame = frame[frame['id'].isin(wanted)].drop_duplicates('id').set_index('id')
    ingredients = frame['ingredients'].map(ast.literal_eval)
    text = d.search_text_from_ingredients(ingredients)
    flags = d.dietary_flags_from_text(text, d.RULES_V3)

    rows = []
    for (case, tag), plans in runs.items():
        kind, values = CASES[case]
        if kind == 'flag':
            bad = ~flags[values[0]]
        else:
            bad = pd.Series(False, index=text.index)
            for term in values:
                bad = bad | request_mask(text, term)
        bad_ids = set(text.index[bad])
        items = [i for plan in plans for i in plan]
        raw = [i for i in items if i in text.index]
        reasons = Counter()
        if kind == 'flag':
            for i in raw:
                if i in bad_ids:
                    reasons.update(d.violating_ingredients(ingredients[i], values[0]))
        rows.append({
            'case': case, 'tag': tag, 'plans': len(plans), 'dishes': len(items),
            'rawDishesChecked': len(raw), 'kaggleDishesNotChecked': len(items) - len(raw),
            'rejectedDishes': sum(i in bad_ids for i in raw),
            'plansWithRejectedDish': sum(any(i in bad_ids for i in plan) for plan in plans),
            'topIngredients': reasons.most_common(8),
        })
        print(rows[-1])
    Path(out_path).write_text(json.dumps({'rows': rows}, indent=1, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
