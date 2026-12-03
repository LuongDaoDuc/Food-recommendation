"""Chapter 51: list the Kaggle-only recipes that are copies of a RAW recipe.

A Kaggle recipe is a copy when some RAW recipe has the same normalized name
(recommendation/dedup.normalized_name) and the pair passes dedup.copy_rule
(rule A or B, see that module). RAW calories come from the gram table
(recipe_enrichment.csv, same Kaggle scrape) when present, else from the RAW
%DV table. The RAW recipe is always the one kept (it has interactions, dietary
labels and the SVD factors); recipes_extended.csv itself is not changed: the
list is applied by data_loader.merge_extended_catalogue (ML_DEDUP_EXTENDED=0
keeps the copies).

    venv\\Scripts\\python -I ML/src/preprocessing/find_extended_duplicates.py \
        ML/data/processed <stats.json>
Output: ML/data/processed/recipes_extended_duplicates.csv
        (kaggle_id, raw_id, rule, name, jaccard, containment, cal_rel_diff)
"""
import ast
import json
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

from recommendation import dedup  # noqa: E402


def parse_list(value):
    if isinstance(value, str) and value.startswith('['):
        try:
            return ast.literal_eval(value)
        except (ValueError, SyntaxError):
            return []
    return []


def find_duplicates(raw, ext):
    """raw: id, name, ingredients(list), cal; ext: id, name, ingredients(list),
    calories. Returns (DataFrame of copies, Counter of same-name Kaggle rows)."""
    by_key = defaultdict(list)
    for rid, name, ing, cal in zip(raw['id'], raw['name'], raw['ingredients'], raw['cal']):
        by_key[dedup.normalized_name(name)].append((int(rid), dedup.ingredient_set(ing), cal))
    rows, counts = [], Counter()
    for kid, name, ing, cal in zip(ext['id'], ext['name'], ext['ingredients'], ext['calories']):
        key = dedup.normalized_name(name)
        candidates = by_key.get(key) if key else None
        if not candidates:
            continue
        counts['kaggle_with_raw_same_name'] += 1
        kset = dedup.ingredient_set(ing)
        found = None
        for rid, rset, rcal in candidates:
            rule = dedup.copy_rule(cal, rcal, kset, rset)
            if rule and (found is None or rule < found[2]):  # prefer rule A
                found = (rid, rset, rule, rcal)
        if found:
            rid, rset, rule, rcal = found
            counts['rule_' + rule] += 1
            rows.append({
                'kaggle_id': int(kid), 'raw_id': rid, 'rule': rule, 'name': name,
                'jaccard': round(dedup.jaccard(kset, rset), 4),
                'containment': round(dedup.containment(kset, rset), 4),
                'cal_rel_diff': round(dedup.calorie_rel_diff(cal, rcal), 5),
            })
    columns = ['kaggle_id', 'raw_id', 'rule', 'name', 'jaccard', 'containment', 'cal_rel_diff']
    return pd.DataFrame(rows, columns=columns), counts


def main(processed_dir, stats_path):
    sys.stdout.reconfigure(encoding='utf-8')
    t0 = time.time()
    processed = Path(processed_dir)
    raw = pd.read_csv(processed / 'recipes_processed.csv', usecols=['id', 'name', 'ingredients', 'calories'])
    grams = pd.read_csv(processed / 'recipe_enrichment.csv', usecols=['id', 'calories_kcal']).drop_duplicates('id')
    raw = raw.merge(grams, on='id', how='left')
    raw['cal'] = raw['calories_kcal'].fillna(raw['calories'])
    raw['ingredients'] = raw['ingredients'].map(parse_list)
    ext = pd.read_csv(processed / 'recipes_extended.csv', usecols=['id', 'name', 'ingredients', 'calories'])
    ext['ingredients'] = ext['ingredients'].map(parse_list)
    dupes, counts = find_duplicates(raw, ext)
    out_csv = processed / 'recipes_extended_duplicates.csv'
    dupes.to_csv(out_csv, index=False, encoding='utf-8')
    stats = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/preprocessing/find_extended_duplicates.py',
        'rules': {
            'A': {'max_cal_rel_diff': dedup.RULE_A_MAX_CAL, 'min_jaccard': dedup.RULE_A_MIN_JACCARD},
            'B': {'max_cal_rel_diff': dedup.RULE_B_MAX_CAL, 'min_containment': dedup.RULE_B_MIN_CONTAINMENT},
        },
        'raw_recipes': int(len(raw)), 'kaggle_recipes': int(len(ext)),
        **{k: int(v) for k, v in counts.items()},
        'kaggle_copies_removed': int(len(dupes)),
        'kaggle_copies_share_of_kaggle': round(len(dupes) / len(ext), 5),
        'kaggle_after': int(len(ext) - len(dupes)),
        'catalogue_after': int(len(raw) + len(ext) - len(dupes)),
        'raw_ids_with_gt1_kaggle_copy': int((dupes['raw_id'].value_counts() > 1).sum()),
        'cal_rel_diff_median': float(np.median(dupes['cal_rel_diff'])) if len(dupes) else None,
        'output': {'file': out_csv.name, 'rows': int(len(dupes)), 'bytes': out_csv.stat().st_size},
        'seconds': round(time.time() - t0, 1),
    }
    Path(stats_path).write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main(*sys.argv[1:3])
