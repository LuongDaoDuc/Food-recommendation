"""Data-quality statistics used in the technical report.

Compares, over the full recipes_processed.csv:
  * meal categories from the original preprocessing map (stored column)
    versus the corrected plural-aware map (recommendation.categories);
  * dietary flags from fuzzy tag matching (stored columns) versus the
    ingredient screening used by the ML service.

Writes Report/report_assets/data_quality_stats.json. Usage (repo root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\data_quality_stats.py
"""

import ast
import json
import sys
import time
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation.categories import derive_category  # noqa: E402
from service.engine import DIETARY_FLAGS, dietary_flags_from_ingredients  # noqa: E402

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
OUTPUT = PROJECT_ROOT / 'Report' / 'report_assets' / 'data_quality_stats.json'


def parse_list(value):
    try:
        parsed = ast.literal_eval(value) if isinstance(value, str) else value
    except (ValueError, SyntaxError):
        return []
    return parsed if isinstance(parsed, list) else []


def main():
    started = time.time()
    columns = ['id', 'tags', 'ingredients', 'category', 'calories', *DIETARY_FLAGS]
    frame = pd.read_csv(RECIPES, usecols=columns)
    tags = frame['tags'].apply(parse_list)
    ingredients = frame['ingredients'].apply(parse_list)
    corrected = tags.apply(derive_category)
    search_text = ingredients.apply(lambda items: ' | '.join(str(i).lower() for i in items))
    screened = dietary_flags_from_ingredients(search_text)

    def as_bool(series):
        return series.astype(str).str.lower().isin(['true', '1', '1.0'])

    dietary = {}
    for flag in DIETARY_FLAGS:
        tag_flag = as_bool(frame[flag])
        dietary[flag] = {
            'tag_based_true': int(tag_flag.sum()),
            'ingredient_based_true': int(screened[flag].sum()),
            'tag_true_but_ingredient_violation': int((tag_flag & ~screened[flag]).sum()),
        }

    calories = pd.to_numeric(frame['calories'], errors='coerce')
    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'recipes': int(len(frame)),
        'category_original': {str(k): int(v) for k, v in frame['category'].value_counts().items()},
        'category_corrected': {str(k): int(v) for k, v in corrected.value_counts().items()},
        'dietary': dietary,
        'calories': {
            'missing': int(calories.isna().sum()),
            'zero_or_negative': int((calories <= 0).sum()),
            'median': float(calories.median()),
            'p95': float(calories.quantile(0.95)),
            'over_2000': int((calories > 2000).sum()),
        },
        'runtime_seconds': round(time.time() - started, 1),
    }
    OUTPUT.write_text(json.dumps(output, indent=2), encoding='utf-8')
    print(json.dumps(output, indent=2))


if __name__ == '__main__':
    main()
