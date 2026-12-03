"""Meal-role audit: tag-only categories (v1) vs tag + name rules (v2).

v2 (recommendation/categories.py) moves
  * component recipes (sauces, dressings, crusts, ...) to "condiment",
  * breakfast/brunch recipes that are also tagged as desserts to "dessert".

Measures over the whole recipes_processed.csv: category counts, v1 -> v2
transitions, and the candidate pool of each meal slot. Draws random samples
(seed 2026, drawn after the rules were frozen; seed-5/3 samples were used
while writing the rules) for a manual review:
  * condiment     - recipes moved to "condiment" (is it really not a dish?),
  * left_breakfast - recipes no longer offered for breakfast (is it really not
                    a breakfast dish?),
  * residual      - recipes still offered for breakfast/lunch/dinner under v2
                    (is it a dish suitable for that meal?).
If Report/report_assets/meal_role_audit_labels.csv exists (columns id, group,
label in {ok, wrong}, note) the review results are added to the JSON.

Outputs (Report/report_assets/): meal_role_audit.json, meal_role_audit_sample.csv.
Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\meal_role_audit.py
"""

import ast
import json
import sys
from collections import Counter
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

# This audit (seed 2027) was done on rules v2; v3 only adds the beverage rule
# (meal_role_beverage_audit.py), so v2 is used here to keep it reproducible.
from recommendation.categories import (  # noqa: E402
    derive_category_v1, derive_category_v2 as derive_category, is_component_name,
)

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'
OUTPUT = ASSETS / 'meal_role_audit.json'
SAMPLE = ASSETS / 'meal_role_audit_sample.csv'
LABELS = ASSETS / 'meal_role_audit_labels.csv'
DEV_LABELS = ASSETS / 'meal_role_audit_labels_dev2026.csv'
# Seed 2026 became the second development sample (its review changed the
# rules); the final audit uses seed 2027, drawn after the rules were frozen.
AUDIT_SEED = 2027
SLOT_CATEGORIES = {
    'breakfast': ['breakfast'],
    'lunch_dinner': ['main_dish', 'soup', 'salad'],
    'snack': ['appetizer', 'side_dish', 'salad', 'dessert'],
}
SAMPLE_SIZES = {'condiment': 40, 'left_breakfast': 40, 'residual_breakfast': 30, 'residual_lunch_dinner': 40}


def parse_list(value):
    try:
        parsed = ast.literal_eval(value) if isinstance(value, str) else value
    except (ValueError, SyntaxError):
        return []
    return parsed if isinstance(parsed, list) else []


def main():
    df = pd.read_csv(RECIPES, usecols=['id', 'name', 'tags', 'calories'])
    df['tags'] = df['tags'].apply(parse_list)
    df['v1'] = df['tags'].apply(derive_category_v1)
    df['v2'] = [derive_category(t, n) for t, n in zip(df['tags'], df['name'])]
    df['component_name'] = df['name'].apply(is_component_name)

    transitions = Counter(
        f'{a} -> {b}' for a, b in zip(df['v1'], df['v2']) if a != b
    )
    pools = {
        slot: {
            'v1': int(df['v1'].isin(cats).sum()),
            'v2': int(df['v2'].isin(cats).sum()),
        }
        for slot, cats in SLOT_CATEGORIES.items()
    }
    head_nouns = Counter(
        str(n).strip().lower().split('  ')[0].split()[-1]
        for n in df.loc[df['v2'] == 'condiment', 'name']
    )

    groups = {
        'condiment': df[(df['v2'] == 'condiment') & (df['v1'] != 'condiment')],
        'left_breakfast': df[(df['v1'] == 'breakfast') & ~df['v2'].isin(['breakfast', 'condiment'])],
        'residual_breakfast': df[df['v2'] == 'breakfast'],
        'residual_lunch_dinner': df[df['v2'].isin(SLOT_CATEGORIES['lunch_dinner'])],
    }
    samples = []
    for group, frame in groups.items():
        part = frame.sample(min(SAMPLE_SIZES[group], len(frame)), random_state=AUDIT_SEED)
        for _, row in part.iterrows():
            samples.append({
                'id': int(row['id']), 'group': group, 'v1': row['v1'], 'v2': row['v2'],
                'name': row['name'], 'calories': row['calories'],
                'tags': '|'.join(t for t in row['tags'] if t in {
                    'breakfast', 'brunch', 'desserts', 'main-dish', 'lunch', 'dinner', 'salads',
                    'soups-stews', 'sauces', 'condiments-etc', 'salad-dressings', 'breads',
                    'pancakes-and-waffles', 'cakes', 'cookies-and-brownies', 'pies-and-tarts',
                    'cobblers-and-crisps', 'side-dishes', 'appetizers', 'dips', 'spreads',
                }),
            })
    pd.DataFrame(samples).to_csv(SAMPLE, index=False, encoding='utf-8')

    def summarize_labels(path):
        if not path.exists():
            return None
        labels = pd.read_csv(path).fillna('')
        summary = {}
        for group, frame in labels.groupby('group'):
            ok = int((frame['label'] == 'ok').sum())
            summary[group] = {
                'n': int(len(frame)), 'ok': ok, 'wrong': int(len(frame) - ok),
                'ok_share': round(ok / len(frame), 3),
                'wrong_examples': frame.loc[frame['label'] != 'ok', ['name', 'note']].to_dict('records'),
            }
        return summary

    review = summarize_labels(LABELS)
    dev_review = summarize_labels(DEV_LABELS)

    result = {
        'recipes': int(len(df)),
        'category_counts': {
            'v1': df['v1'].value_counts().to_dict(),
            'v2': df['v2'].value_counts().to_dict(),
        },
        'transitions': dict(transitions.most_common()),
        'changed_recipes': int((df['v1'] != df['v2']).sum()),
        'slot_pools': pools,
        'condiment_head_nouns': dict(head_nouns.most_common()),
        'sample_seed': AUDIT_SEED,
        'sample_sizes': {g: int(min(SAMPLE_SIZES[g], len(f))) for g, f in groups.items()},
        'review': review,
        'dev_review_seed2026_previous_rules': dev_review,
    }
    OUTPUT.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('changed_recipes', 'transitions', 'slot_pools')}, indent=1))
    print('condiment head nouns', result['condiment_head_nouns'])


if __name__ == '__main__':
    main()
