"""Chapter 51: how alike are Kaggle-only recipes and RAW recipes of the same name?

For every recipe of recipes_extended.csv whose normalized name
(recommendation/dedup.normalized_name) is also a RAW recipe name, takes the
closest RAW recipe of that name (highest ingredient Jaccard, then smallest
calorie difference) and records:
  * calorie relative difference |a-b|/max(a,b), with RAW calories from the
    gram table (recipe_enrichment.csv, the same Kaggle scrape as the new
    recipes) when present, else the RAW %DV-table calories;
  * Jaccard of the ingredient sets (light plural folding, dedup._ingredient_key).
Writes histograms, a threshold grid and a stratified sample of pairs (CSV) for
a manual check. Also counts same-name groups inside each catalogue (not removed).

    venv\\Scripts\\python -I ML/src/evaluation/dedup_distribution.py \
        ML/data/processed <out.json> <sample.csv> [all_pairs.csv]
"""
import ast
import json
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

from recommendation.dedup import (  # noqa: E402
    calorie_rel_diff, containment, ingredient_set, jaccard, normalized_name,
)

CAL_GRID = [0.0, 0.01, 0.02, 0.05, 0.10, 0.20]
JAC_GRID = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0]
SAMPLE_PER_BAND = 15
SEED = 20261127


def parse_list(value):
    if isinstance(value, str) and value.startswith('['):
        try:
            return ast.literal_eval(value)
        except (ValueError, SyntaxError):
            return []
    return []


def hist(values, edges):
    counts, _ = np.histogram(values, bins=edges)
    return [{'from': float(edges[i]), 'to': float(edges[i + 1]), 'count': int(c)}
            for i, c in enumerate(counts)]


def band(cal, jac):
    if cal is not None and cal <= 0.05 and jac >= 0.8:
        return 'near_identical'
    if (cal is not None and cal <= 0.10) and jac >= 0.6:
        return 'borderline'
    return 'different'


def main(processed_dir, out_path, sample_path, all_pairs_path=None):
    sys.stdout.reconfigure(encoding='utf-8')
    t0 = time.time()
    processed = Path(processed_dir)
    raw = pd.read_csv(processed / 'recipes_processed.csv', usecols=['id', 'name', 'ingredients', 'calories'])
    grams = pd.read_csv(processed / 'recipe_enrichment.csv', usecols=['id', 'calories_kcal']).drop_duplicates('id')
    raw = raw.merge(grams, on='id', how='left')
    raw['cal_source'] = np.where(raw['calories_kcal'].notna(), 'grams', 'pdv_table')
    raw['cal'] = raw['calories_kcal'].fillna(raw['calories'])
    raw['key'] = raw['name'].map(normalized_name)
    raw['ing'] = raw['ingredients'].map(lambda v: ingredient_set(parse_list(v)))
    ext = pd.read_csv(processed / 'recipes_extended.csv', usecols=['id', 'name', 'ingredients', 'calories'])
    ext['key'] = ext['name'].map(normalized_name)
    ext['ing'] = ext['ingredients'].map(lambda v: ingredient_set(parse_list(v)))

    by_key = defaultdict(list)
    for row in raw[['id', 'name', 'key', 'ing', 'cal', 'cal_source']].itertuples(index=False):
        by_key[row.key].append(row)

    pairs = []
    for row in ext[['id', 'name', 'key', 'ing', 'calories']].itertuples(index=False):
        candidates = by_key.get(row.key)
        if not row.key or not candidates:
            continue
        best = None
        for cand in candidates:
            jac = jaccard(row.ing, cand.ing)
            cal = calorie_rel_diff(row.calories, cand.cal)
            score = (jac, -(cal if cal is not None else 9))
            if best is None or score > best[0]:
                best = (score, cand, jac, cal)
        _, cand, jac, cal = best
        pairs.append({
            'kaggle_id': int(row.id), 'raw_id': int(cand.id), 'key': row.key,
            'kaggle_name': row.name, 'raw_name': cand.name,
            'raw_candidates': len(candidates), 'jaccard': jac, 'cal_rel_diff': cal,
            'containment': containment(row.ing, cand.ing),
            'kaggle_cal': float(row.calories), 'raw_cal': float(cand.cal), 'raw_cal_source': cand.cal_source,
            'kaggle_ingredients': '; '.join(sorted(row.ing)), 'raw_ingredients': '; '.join(sorted(cand.ing)),
        })
    df = pd.DataFrame(pairs)
    df['band'] = [band(c if c == c else None, j) for c, j in zip(df['cal_rel_diff'], df['jaccard'])]
    cal = df['cal_rel_diff'].dropna().to_numpy()
    jac = df['jaccard'].to_numpy()

    grid = []
    for c in CAL_GRID:
        for j in JAC_GRID:
            n = int(((df['cal_rel_diff'] <= c) & (df['jaccard'] >= j)).sum())
            grid.append({'max_cal_rel_diff': c, 'min_jaccard': j, 'pairs': n})

    cont_grid = []
    for c in (0.001, 0.005, 0.01, 0.02):
        for t in (0.6, 0.7, 0.8, 0.9, 1.0):
            cont_grid.append({'max_cal_rel_diff': c, 'min_containment': t,
                              'pairs': int(((df['cal_rel_diff'] <= c) & (df['containment'] >= t)).sum())})
    rule_a = (df['cal_rel_diff'] <= 0.05) & (df['jaccard'] >= 0.8)
    rule_b = (df['cal_rel_diff'] <= 0.01) & (df['containment'] >= 0.8)
    best_pair_rules = {
        'note': 'on the best pair per Kaggle recipe (highest Jaccard); find_extended_duplicates.py checks every same-name RAW recipe',
        'rule_a': int(rule_a.sum()), 'rule_b': int(rule_b.sum()),
        'a_or_b': int((rule_a | rule_b).sum()), 'b_only': int((rule_b & ~rule_a).sum()),
        'control_cal_le_1pct_containment_lt_0_5': int(((df['cal_rel_diff'] <= 0.01) & (df['containment'] < 0.5)).sum()),
    }

    rng = np.random.default_rng(SEED)
    samples = []
    for name, group in df.groupby('band'):
        take = min(SAMPLE_PER_BAND, len(group))
        samples.append(group.iloc[rng.choice(len(group), size=take, replace=False)])
    sample = pd.concat(samples).sort_values(['band', 'kaggle_id'])
    sample.to_csv(sample_path, index=False, encoding='utf-8')

    raw_groups = raw.groupby('key').size()
    ext_groups = ext.groupby('key').size()
    out = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/dedup_distribution.py',
        'name_key': 'recommendation.dedup.normalized_name (lower, ASCII, non-alnum runs -> space)',
        'raw_recipes': int(len(raw)), 'kaggle_recipes': int(len(ext)),
        'raw_calories_source': raw['cal_source'].value_counts().to_dict(),
        'kaggle_with_raw_same_name': int(len(df)),
        'kaggle_with_raw_same_name_lower_exact_ch49': 80833,
        'pairs_raw_candidates_gt1': int((df['raw_candidates'] > 1).sum()),
        'cal_rel_diff_missing': int(df['cal_rel_diff'].isna().sum()),
        'cal_rel_diff_hist': hist(cal, [0, 0.001, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0001]),
        'jaccard_hist': hist(jac, [0, 0.2, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.9999, 1.0001]),
        'cal_rel_diff_quantiles': {q: round(float(np.quantile(cal, q)), 4) for q in (0.1, 0.25, 0.5, 0.75, 0.9)},
        'jaccard_quantiles': {q: round(float(np.quantile(jac, q)), 4) for q in (0.1, 0.25, 0.5, 0.75, 0.9)},
        'joint_cal_le_0_001_and_jaccard_1': int(((df['cal_rel_diff'] <= 0.001) & (df['jaccard'] >= 1)).sum()),
        'threshold_grid': grid,
        'containment_grid': cont_grid,
        'best_pair_rules': best_pair_rules,
        'bands': df['band'].value_counts().to_dict(),
        'band_rule': 'near_identical: cal<=0.05 & jac>=0.8; borderline: cal<=0.10 & jac>=0.6 (not near); else different',
        'sample': {'file': Path(sample_path).name, 'per_band': SAMPLE_PER_BAND, 'seed': SEED,
                   'rows': int(len(sample))},
        'same_name_inside_catalogue': {
            'raw_keys_with_gt1_recipes': int((raw_groups > 1).sum()),
            'raw_recipes_in_such_keys': int(raw_groups[raw_groups > 1].sum()),
            'kaggle_keys_with_gt1_recipes': int((ext_groups > 1).sum()),
            'kaggle_recipes_in_such_keys': int(ext_groups[ext_groups > 1].sum()),
        },
        'seconds': round(time.time() - t0, 1),
    }
    if all_pairs_path:
        df.to_csv(all_pairs_path, index=False, encoding='utf-8')
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in out.items() if k != 'threshold_grid'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main(*sys.argv[1:5])
