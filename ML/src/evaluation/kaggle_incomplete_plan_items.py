"""Chapter 53: how many Kaggle-only recipes in held-out plans have lost
ingredient lines (RecipeIngredientQuantities entries > RecipeIngredientParts)?

Usage: venv\\Scripts\\python -I ML/src/evaluation/kaggle_incomplete_plan_items.py \
    ML/data/datasets/recipes.csv ML/data/processed <out.json> <holdout.json>...
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'ML' / 'src'))

from recommendation.kaggle_catalogue import missing_ingredient_lines  # noqa: E402


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    src, processed, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    holdouts = [Path(p) for p in sys.argv[4:]]
    ext_ids = set(pd.read_csv(processed / 'recipes_extended.csv', usecols=['id'])['id'].astype(int))
    missing = {}
    for chunk in pd.read_csv(src, usecols=['RecipeId', 'RecipeIngredientParts', 'RecipeIngredientQuantities'],
                             chunksize=100_000, low_memory=False):
        ids = pd.to_numeric(chunk['RecipeId'], errors='coerce')
        chunk = chunk[ids.isin(ext_ids)]
        for rid, parts, qty in zip(chunk['RecipeId'].astype(int), chunk['RecipeIngredientParts'],
                                   chunk['RecipeIngredientQuantities']):
            missing[rid] = missing_ingredient_lines(qty, parts)
    result = {'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
              'script': 'ML/src/evaluation/kaggle_incomplete_plan_items.py', 'plans': {}}
    for path in holdouts:
        data = json.loads(path.read_text(encoding='utf-8'))
        items = [rid for p in data['profiles'] for rid in p.get('planRecipeIds', [])]
        distinct = set(items)
        kaggle = [rid for rid in items if rid in missing]
        flagged = [rid for rid in kaggle if missing[rid] > 0]
        result['plans'][path.name] = {
            'excludedIngredients': data.get('excludedIngredients'),
            'plan_items': len(items),
            'kaggle_items': len(kaggle),
            'kaggle_items_flagged_incomplete': len(flagged),
            'flagged_share_of_items': round(len(flagged) / max(len(items), 1), 4),
            'distinct_recipes': len(distinct),
            'distinct_kaggle': len(distinct & set(missing)),
            'distinct_kaggle_flagged': len({r for r in distinct if missing.get(r, 0) > 0}),
            'plans_with_flagged_item': sum(
                1 for p in data['profiles'] if any(missing.get(r, 0) > 0 for r in p.get('planRecipeIds', []))),
            'plans': len(data['profiles']),
        }
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result['plans'], ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
