"""Can the ingredient-screened dietary flags be trusted for Kaggle-only recipes?

Kaggle RecipeIngredientParts often misses ingredients (its length equals the
RAW ingredient count in only ~23 % of recipes), so a flag computed from it can
be True while the full RAW list breaks it. On the 231k overlap recipes, the
RAW-list flag is taken as reference and the screening text for Kaggle rows is
varied:
  parts           - RecipeIngredientParts only
  parts_name      - + name
  parts_name_steps - + name + every RecipeInstructions sentence
Reported per flag: false-positive share = P(RAW false | Kaggle true), i.e. how
often a recipe offered to a user with that restriction breaks it according to
the RAW list, and recall = P(Kaggle true | RAW true).

Usage: python -I ML/src/evaluation/kaggle_dietary_check.py \
  ML/data/datasets/recipes.csv ML/data/processed/recipes_processed.csv <out.json>
"""
from __future__ import annotations

import ast
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from recommendation.dietary import DIETARY_FLAGS, dietary_flags_from_text  # noqa: E402
from recommendation.kaggle_catalogue import legacy_name, r_list  # noqa: E402


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    src, catalogue, out = map(Path, sys.argv[1:4])
    old = pd.read_csv(catalogue, usecols=['id', 'ingredients'])
    old['id'] = old['id'].astype(int)
    raw_text = old.set_index('id')['ingredients'].map(
        lambda v: ' | '.join(str(i).lower() for i in (ast.literal_eval(v) if isinstance(v, str) else []))
    )
    rows = []
    for chunk in pd.read_csv(src, usecols=['RecipeId', 'Name', 'RecipeIngredientParts', 'RecipeInstructions'],
                             chunksize=50_000, low_memory=False):
        chunk = chunk[pd.to_numeric(chunk['RecipeId'], errors='coerce').isin(raw_text.index)]
        for rid, name, parts, steps in zip(chunk['RecipeId'].astype(int), chunk['Name'],
                                           chunk['RecipeIngredientParts'], chunk['RecipeInstructions']):
            p = ' | '.join(x.lower() for x in r_list(parts))
            s = ' | '.join(x.lower() for x in r_list(steps))
            rows.append((rid, p, legacy_name(name), s))
    df = pd.DataFrame(rows, columns=['id', 'parts', 'name', 'steps']).drop_duplicates('id')
    ref = dietary_flags_from_text(df['id'].map(raw_text).reset_index(drop=True))
    variants = {
        'parts': df['parts'],
        'parts_name': df['parts'] + ' | ' + df['name'],
        'parts_name_steps': df['parts'] + ' | ' + df['name'] + ' | ' + df['steps'],
    }
    result = {'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
              'script': 'ML/src/evaluation/kaggle_dietary_check.py',
              'reference': 'flags from RAW_recipes ingredient lists (same rules, recommendation/dietary.py)',
              'n': int(len(df)), 'variants': {}}
    for key, text in variants.items():
        flags = dietary_flags_from_text(text.reset_index(drop=True))
        per = {}
        for flag in DIETARY_FLAGS:
            a = ref[flag].to_numpy(bool)
            b = flags[flag].to_numpy(bool)
            per[flag] = {
                'kaggle_true': int(b.sum()),
                'false_positive': int((b & ~a).sum()),
                'false_positive_share': round(float((b & ~a).sum() / max(b.sum(), 1)), 4),
                'recall': round(float((a & b).sum() / max(a.sum(), 1)), 4),
            }
        result['variants'][key] = per
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result['variants'], ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
