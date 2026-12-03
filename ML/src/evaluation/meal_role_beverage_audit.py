"""Rules v3 audit: breakfast-tagged drinks become "beverage".

Counts the recipes moved from breakfast (v2) to beverage (v3) and draws, with
seed 2028 (after the rule was frozen), two samples for a manual review:
  * moved    - recipes moved to "beverage" (is it a drink?),
  * residual - recipes still offered for breakfast under v3 (suitable?).
Labels: Report/report_assets/meal_role_beverage_labels.csv (id, group, label, note).

Output: Report/report_assets/meal_role_beverage_audit.json and
meal_role_beverage_sample.csv. Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\meal_role_beverage_audit.py
"""

import ast
import json
import sys
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

from recommendation.categories import derive_category, derive_category_v2  # noqa: E402

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'
SEED = 2028
SIZES = {'moved': 30, 'residual': 30}


def main():
    df = pd.read_csv(RECIPES, usecols=['id', 'name', 'tags', 'calories'])
    df['tags'] = df['tags'].apply(lambda s: ast.literal_eval(s) if isinstance(s, str) else [])
    df['v2'] = [derive_category_v2(t, n) for t, n in zip(df['tags'], df['name'])]
    df['v3'] = [derive_category(t, n) for t, n in zip(df['tags'], df['name'])]
    groups = {
        'moved': df[(df['v2'] == 'breakfast') & (df['v3'] == 'beverage')],
        'residual': df[df['v3'] == 'breakfast'],
    }
    rows = []
    for group, frame in groups.items():
        for _, r in frame.sample(min(SIZES[group], len(frame)), random_state=SEED).iterrows():
            rows.append({'id': int(r['id']), 'group': group, 'name': r['name'], 'calories': r['calories']})
    pd.DataFrame(rows).to_csv(ASSETS / 'meal_role_beverage_sample.csv', index=False, encoding='utf-8')

    review = None
    labels_path = ASSETS / 'meal_role_beverage_labels.csv'
    if labels_path.exists():
        labels = pd.read_csv(labels_path).fillna('')
        review = {}
        for group, frame in labels.groupby('group'):
            ok = int((frame['label'] == 'ok').sum())
            review[group] = {'n': int(len(frame)), 'ok': ok, 'ok_share': round(ok / len(frame), 3),
                             'wrong_examples': frame.loc[frame['label'] != 'ok', ['name', 'note']].to_dict('records')}
    result = {
        'moved_to_beverage': int(len(groups['moved'])),
        'breakfast_pool': {'v2': int((df['v2'] == 'breakfast').sum()), 'v3': int((df['v3'] == 'breakfast').sum())},
        'seed': SEED, 'review': review,
    }
    (ASSETS / 'meal_role_beverage_audit.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
