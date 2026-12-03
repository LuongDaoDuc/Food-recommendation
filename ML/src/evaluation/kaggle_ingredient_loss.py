"""Chapter 53: how many ingredients do Kaggle recipes lose, and what does it do
to excludedIngredients (allergy safety)?

Reference: the 231k recipes present in BOTH scrapes (same Food.com id). Their
RAW_recipes ingredient list is taken as complete; the Kaggle copy of the same
recipe is what a Kaggle-only recipe looks like to the engine.

Measured:
  * loss: RAW ingredient keys (dedup.ingredient_set) absent from Kaggle
    RecipeIngredientParts, per recipe;
  * detector: RecipeIngredientQuantities has one entry per ingredient line
    (NA included), so n_quantities > n_parts flags a recipe that lost parts
    without needing RAW. Precision/recall against "lost >= 1 RAW key";
  * exclusion: for each term, reference = excluded_mask(RAW list); the Kaggle
    text is RecipeIngredientParts (+ name + steps, the engine's current text for
    Kaggle rows). leak = reference hit but Kaggle text not -> the recipe would be
    offered to a user who excluded that ingredient. Also split by the detector;
  * the same loss numbers on the 844 ch.51 copy pairs (biased: rule B needs
    containment >= 0.8), and the detector share on the Kaggle-only catalogue.

Usage (repo root):
  venv\\Scripts\\python -I ML/src/evaluation/kaggle_ingredient_loss.py \
      ML/data/datasets/recipes.csv ML/data/processed <out.json> [sample.csv]
"""
from __future__ import annotations

import ast
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from recommendation import dedup  # noqa: E402
from recommendation.ingredient_exclusion import excluded_mask  # noqa: E402
from recommendation.kaggle_catalogue import legacy_name, r_list  # noqa: E402
from recommendation.kaggle_catalogue import r_list_length as count_entries  # noqa: E402

TERMS = ['egg', 'milk', 'butter', 'cheese', 'cream', 'nut', 'peanut', 'almond',
         'walnut', 'pecan', 'wheat', 'flour', 'soy', 'fish', 'shrimp', 'sesame',
         'pork', 'bacon', 'beef', 'chicken']
SAMPLE_PER_GROUP = 15
SEED = 20261127


def parse_list(value):
    try:
        return ast.literal_eval(value) if isinstance(value, str) else []
    except (ValueError, SyntaxError):
        return []


def loss_stats(lost, n_raw):
    lost = np.asarray(lost)
    n_raw = np.asarray(n_raw)
    return {
        'n': int(len(lost)),
        'share_recipes_lost_ge1': round(float((lost >= 1).mean()), 4),
        'share_recipes_lost_ge3': round(float((lost >= 3).mean()), 4),
        'lost_per_recipe_mean': round(float(lost.mean()), 3),
        'lost_per_recipe_median': float(np.median(lost)),
        'lost_when_ge1_median': float(np.median(lost[lost >= 1])) if (lost >= 1).any() else None,
        'lost_when_ge1_p90': float(np.percentile(lost[lost >= 1], 90)) if (lost >= 1).any() else None,
        'share_of_raw_ingredient_keys_lost': round(float(lost.sum() / max(n_raw.sum(), 1)), 4),
        'histogram_lost': {str(k): int(v) for k, v in sorted(Counter(np.minimum(lost, 6)).items())},
    }


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    src, processed, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    sample_path = Path(sys.argv[4]) if len(sys.argv) > 4 else None
    t0 = time.time()
    raw = pd.read_csv(processed / 'recipes_processed.csv', usecols=['id', 'ingredients'])
    raw['id'] = raw['id'].astype(int)
    raw_lists = dict(zip(raw['id'], raw['ingredients'].map(parse_list)))
    ext_ids = set(pd.read_csv(processed / 'recipes_extended.csv', usecols=['id'])['id'].astype(int))
    dupes = pd.read_csv(processed / 'recipes_extended_duplicates.csv')
    dup_ids = set(dupes['kaggle_id'].astype(int))
    kept_ext = ext_ids - dup_ids

    rows, ext_rows, dup_parts = [], [], {}
    cols = ['RecipeId', 'Name', 'RecipeIngredientParts', 'RecipeIngredientQuantities', 'RecipeInstructions']
    for chunk in pd.read_csv(src, usecols=cols, chunksize=50_000, low_memory=False):
        ids = pd.to_numeric(chunk['RecipeId'], errors='coerce')
        chunk = chunk[ids.notna()].copy()
        chunk['RecipeId'] = chunk['RecipeId'].astype(int)
        for rid, name, parts, qty, steps in zip(chunk['RecipeId'], chunk['Name'],
                                                chunk['RecipeIngredientParts'],
                                                chunk['RecipeIngredientQuantities'],
                                                chunk['RecipeInstructions']):
            plist = r_list(parts)
            if rid in raw_lists:
                rows.append((rid, plist, count_entries(qty), legacy_name(name),
                             ' | '.join(x.lower() for x in r_list(steps))))
            elif rid in ext_ids:
                if rid in dup_ids:
                    dup_parts[rid] = plist
                if rid in kept_ext:
                    ext_rows.append((len(plist), count_entries(qty)))
    df = pd.DataFrame(rows, columns=['id', 'parts', 'n_qty', 'name', 'steps']).drop_duplicates('id')
    df = df.reset_index(drop=True)

    raw_sets = df['id'].map(lambda i: dedup.ingredient_set(raw_lists[i]))
    kag_sets = df['parts'].map(dedup.ingredient_set)
    df['n_raw'] = raw_sets.map(len)
    df['n_parts'] = df['parts'].map(len)
    df['lost'] = [len(r - k) for r, k in zip(raw_sets, kag_sets)]
    df['extra'] = [len(k - r) for r, k in zip(raw_sets, kag_sets)]
    lost_counter = Counter(x for r, k in zip(raw_sets, kag_sets) for x in (r - k))
    raw_counter = Counter(x for r in raw_sets for x in r)

    raw_line_count = df['id'].map(lambda i: len(raw_lists[i]))
    detector = (df['n_qty'] > df['n_parts']).to_numpy()
    truth = (df['lost'] >= 1).to_numpy()
    overlap = {
        'n': int(len(df)),
        'loss': loss_stats(df['lost'], df['n_raw']),
        'kaggle_extra_keys_per_recipe_mean': round(float(df['extra'].mean()), 3),
        'n_parts_equals_n_raw_lines_share': round(float((df['n_parts'] == raw_line_count).mean()), 4),
        'n_quantities_equals_n_raw_lines_share': round(float((df['n_qty'] == raw_line_count).mean()), 4),
        'detector_n_quantities_gt_n_parts': {
            'flagged_share': round(float(detector.mean()), 4),
            'precision_lost_ge1': round(float((detector & truth).sum() / max(detector.sum(), 1)), 4),
            'recall_lost_ge1': round(float((detector & truth).sum() / max(truth.sum(), 1)), 4),
            'lost_ge1_share_when_not_flagged': round(float(truth[~detector].mean()), 4),
            'lost_mean_when_not_flagged': round(float(df.loc[~detector, 'lost'].mean()), 3),
        },
        'most_lost_keys': [
            {'key': k, 'lost': v, 'in_raw': raw_counter[k], 'lost_rate': round(v / raw_counter[k], 3)}
            for k, v in lost_counter.most_common(30)
        ],
    }
    print('overlap', json.dumps(overlap['loss']), flush=True)

    raw_text = df['id'].map(lambda i: ' | '.join(str(x).lower() for x in raw_lists[i]))
    parts_text = df['parts'].map(lambda p: ' | '.join(x.lower() for x in p))
    full_text = parts_text + ' | ' + df['name'] + ' | ' + df['steps']
    exclusion, leak_rows = {}, []
    n = len(df)
    for term in TERMS:
        ref = excluded_mask(raw_text, term).to_numpy()
        res = {'raw_hit': int(ref.sum())}
        for key, text in (('parts', parts_text), ('parts_name_steps', full_text)):
            hit = excluded_mask(text, term).to_numpy()
            leak = ref & ~hit
            passed = ~hit
            res[key] = {
                'kaggle_hit': int(hit.sum()),
                'leak': int(leak.sum()),
                'miss_rate': round(float(leak.sum() / max(ref.sum(), 1)), 4),
                'leak_share_of_passed': round(float(leak.sum() / max(passed.sum(), 1)), 5),
                'over_exclusion': int((hit & ~ref).sum()),
            }
            if key == 'parts_name_steps':
                res[key]['leak_flagged'] = int((leak & detector).sum())
                res[key]['leak_not_flagged'] = int((leak & ~detector).sum())
                res[key]['leak_share_of_passed_not_flagged'] = round(
                    float((leak & ~detector).sum() / max((passed & ~detector).sum(), 1)), 5)
                for i in np.flatnonzero(leak):
                    leak_rows.append((term, int(df.at[i, 'id']), bool(detector[i])))
        exclusion[term] = res
        print(term, res['raw_hit'], res['parts']['leak'], res['parts_name_steps']['leak'], flush=True)
    current = [exclusion[t]['parts_name_steps'] for t in TERMS]
    overlap_excl = {
        'terms': TERMS,
        'per_term': exclusion,
        'totals_parts_name_steps': {
            'raw_hit': sum(exclusion[t]['raw_hit'] for t in TERMS),
            'leak': sum(c['leak'] for c in current),
            'leak_flagged': sum(c['leak_flagged'] for c in current),
            'leak_not_flagged': sum(c['leak_not_flagged'] for c in current),
        },
        'n': n,
    }

    pair_lost, pair_raw = [], []
    for kid, rid in zip(dupes['kaggle_id'].astype(int), dupes['raw_id'].astype(int)):
        r = dedup.ingredient_set(raw_lists.get(rid, []))
        k = dedup.ingredient_set(dup_parts.get(kid, []))
        pair_lost.append(len(r - k))
        pair_raw.append(len(r))
    ext_arr = np.array(ext_rows) if ext_rows else np.zeros((0, 2))
    kaggle_only = {
        'n': int(len(ext_arr)),
        'flagged_n_quantities_gt_n_parts': int((ext_arr[:, 1] > ext_arr[:, 0]).sum()),
        'flagged_share': round(float((ext_arr[:, 1] > ext_arr[:, 0]).mean()), 4),
        'missing_lines_when_flagged_median': float(np.median(
            (ext_arr[:, 1] - ext_arr[:, 0])[ext_arr[:, 1] > ext_arr[:, 0]])),
    }

    result = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/kaggle_ingredient_loss.py',
        'reference': 'RAW_recipes ingredient list of the same Food.com id (taken as complete)',
        'ingredient_key': 'recommendation/dedup.ingredient_set',
        'overlap_same_id': overlap,
        'exclusion_overlap_same_id': overlap_excl,
        'copy_pairs_ch51': {'note': 'biased: rule B requires containment >= 0.8',
                            'by_rule': {rule: loss_stats(np.array(pair_lost)[(dupes['rule'] == rule).to_numpy()],
                                                         np.array(pair_raw)[(dupes['rule'] == rule).to_numpy()])
                                        for rule in ('A', 'B')},
                            'all': loss_stats(pair_lost, pair_raw)},
        'kaggle_only_catalogue_after_dedup': kaggle_only,
        'seconds': round(time.time() - t0, 1),
    }
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('copy_pairs_ch51', 'kaggle_only_catalogue_after_dedup')},
                     ensure_ascii=False)[:1500])
    print('detector', json.dumps(overlap['detector_n_quantities_gt_n_parts']))
    print('totals', json.dumps(overlap_excl['totals_parts_name_steps']), 'seconds', result['seconds'])

    if sample_path is not None:
        rng = np.random.default_rng(SEED)
        leaks = pd.DataFrame(leak_rows, columns=['term', 'id', 'flagged'])
        picks = []
        for flagged, group in leaks.groupby('flagged'):
            take = group.iloc[rng.choice(len(group), size=min(SAMPLE_PER_GROUP, len(group)), replace=False)]
            picks.append(take)
        sample = pd.concat(picks) if picks else leaks
        by_id = df.set_index('id')
        sample = sample.assign(
            raw_ingredients=sample['id'].map(lambda i: ' | '.join(raw_lists[i])),
            kaggle_parts=sample['id'].map(lambda i: ' | '.join(by_id.at[i, 'parts'])),
            n_quantities=sample['id'].map(lambda i: int(by_id.at[i, 'n_qty'])),
            steps=sample['id'].map(lambda i: by_id.at[i, 'steps'][:600]),
        )
        sample.to_csv(sample_path, index=False, encoding='utf-8')


if __name__ == '__main__':
    main()
