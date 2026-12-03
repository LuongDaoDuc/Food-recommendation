"""Write the current meal categories (categories.py, rules v3) into
recipes_processed.csv so the file matches what the ML service serves.

The service re-derives categories on load, so serving does not depend on this
file; this keeps offline analyses consistent. The file is backed up first and
every other column is checked to be unchanged as text.

Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\preprocessing\\apply_meal_categories.py
"""

import ast
import json
import shutil
import sys
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

from recommendation.categories import derive_category  # noqa: E402

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
BACKUP = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'backup_before_meal_categories' / 'recipes_processed.csv'
REPORT = PROJECT_ROOT / 'Report' / 'report_assets' / 'apply_meal_categories.json'


def main():
    if not BACKUP.exists():
        BACKUP.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(RECIPES, BACKUP)
    original = pd.read_csv(BACKUP, dtype=str, keep_default_na=False)
    updated = original.copy()
    tags = original['tags'].apply(lambda s: ast.literal_eval(s) if s else [])
    updated['category'] = [derive_category(t, n) for t, n in zip(tags, original['name'])]
    updated.to_csv(RECIPES, index=False)

    reread = pd.read_csv(RECIPES, dtype=str, keep_default_na=False)
    other = [c for c in original.columns if c != 'category']
    unchanged = bool(reread[other].equals(original[other]))
    result = {
        'rows': int(len(reread)),
        'other_columns_unchanged': unchanged,
        'category_before': original['category'].value_counts().to_dict(),
        'category_after': reread['category'].value_counts().to_dict(),
        'backup': str(BACKUP.relative_to(PROJECT_ROOT)),
    }
    REPORT.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, indent=1))
    if not unchanged:
        raise SystemExit('Other columns changed - restore from the backup.')


if __name__ == '__main__':
    main()
