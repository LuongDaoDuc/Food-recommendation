"""Chapter 53: list the Kaggle-only recipes whose ingredient list lost lines.

Kaggle RecipeIngredientParts drops some ingredient names (e.g. every
"vegetable oil", "egg white", "sesame oil", "almond extract"), while
RecipeIngredientQuantities keeps one entry per line. A recipe whose
quantities outnumber its parts has lost that many names; on the 231k recipes
present in both scrapes this sign has precision 99.99 % for "lost >= 1 RAW
ingredient" (kaggle_ingredient_loss_ch53.json). The names themselves cannot be
recovered: the export has no other ingredient column.

The list is read by data_loader (missing_ingredient_lines column); the engine
leaves these recipes out when a request has excludedIngredients
(ML_EXCLUDE_INCOMPLETE=0 keeps them) and the API reports
missingIngredientLines. recipes_extended.csv is not changed.

    venv\\Scripts\\python -I ML/src/preprocessing/find_incomplete_ingredients.py \
        ML/data/datasets/recipes.csv ML/data/processed <stats.json>
Output: ML/data/processed/recipes_extended_missing_lines.csv (id, missing_lines),
        only recipes with missing_lines >= 1.
"""
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

from recommendation.kaggle_catalogue import missing_ingredient_lines  # noqa: E402

OUTPUT_NAME = 'recipes_extended_missing_lines.csv'


def main(src, processed_dir, stats_path):
    sys.stdout.reconfigure(encoding='utf-8')
    t0 = time.time()
    processed = Path(processed_dir)
    ext_ids = set(pd.read_csv(processed / 'recipes_extended.csv', usecols=['id'])['id'].astype(int))
    missing = {}
    for chunk in pd.read_csv(src, usecols=['RecipeId', 'RecipeIngredientParts', 'RecipeIngredientQuantities'],
                             chunksize=100_000, low_memory=False):
        ids = pd.to_numeric(chunk['RecipeId'], errors='coerce')
        chunk = chunk[ids.isin(ext_ids)]
        for rid, parts, qty in zip(chunk['RecipeId'].astype(int), chunk['RecipeIngredientParts'],
                                   chunk['RecipeIngredientQuantities']):
            missing[rid] = missing_ingredient_lines(qty, parts)
    frame = pd.DataFrame(sorted(missing.items()), columns=['id', 'missing_lines'])
    flagged = frame[frame['missing_lines'] > 0]
    out_csv = processed / OUTPUT_NAME
    flagged.to_csv(out_csv, index=False, encoding='utf-8')
    values = flagged['missing_lines'].to_numpy()
    stats = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/preprocessing/find_incomplete_ingredients.py',
        'rule': 'missing_lines = len(RecipeIngredientQuantities, NA included) - len(RecipeIngredientParts)',
        'kaggle_recipes_in_extended_csv': int(len(ext_ids)),
        'found_in_source': int(len(frame)),
        'flagged': int(len(flagged)),
        'flagged_share': round(len(flagged) / max(len(frame), 1), 4),
        'missing_lines_median': float(np.median(values)) if len(values) else None,
        'missing_lines_p90': float(np.percentile(values, 90)) if len(values) else None,
        'histogram': {str(k): int(v) for k, v in sorted(Counter(np.minimum(values, 6)).items())},
        'note': 'counts include the ch.51 Kaggle copies; the loader drops those separately',
        'output': {'file': OUTPUT_NAME, 'rows': int(len(flagged)), 'bytes': out_csv.stat().st_size},
        'seconds': round(time.time() - t0, 1),
    }
    Path(stats_path).write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main(*sys.argv[1:4])
