"""Step 2: hyper-parameter search for SVD (and BaselineOnly, for a fair comparison).

Protocol (no test leakage):
  1. Same outer 80/20 split as evaluate_models.py (random_state=42).
  2. The outer TRAIN part is split again 80/20 (random_state=42) into
     inner-train / validation. Every grid point is fitted on inner-train and
     scored on validation; the configuration with the lowest validation RMSE
     is selected for each model family.
  3. The selected configurations (and the current production configurations)
     are refitted on the full outer train and evaluated ONCE on the outer test.

Writes Report/report_assets/svd_tuning.json. Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\tune_svd.py
"""

import itertools
import json
import sys
import time
from pathlib import Path

import pandas as pd
from surprise import SVD, BaselineOnly, Dataset, Reader, accuracy
from surprise.model_selection import train_test_split

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[2]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src', HERE):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recipe_app.config import INTERACTIONS_FILE  # noqa: E402
from evaluate_models import K_VALUES, SEED, precision_recall_at_k  # noqa: E402

OUTPUT = PROJECT_ROOT / 'Report' / 'report_assets' / 'svd_tuning.json'
READER = Reader(rating_scale=(1, 5))

SVD_GRID = {
    'n_factors': [10, 50, 100],
    'reg_all': [0.02, 0.05, 0.1],
    'lr_all': [0.005, 0.01],
    'n_epochs': [20, 40],
}
BASELINE_GRID = {
    'reg_i': [5, 10, 20],
    'reg_u': [10, 15, 25],
    'n_epochs': [10, 20],
}
SVD_PRODUCTION = {'n_factors': 100, 'reg_all': 0.02, 'lr_all': 0.005, 'n_epochs': 20}
BASELINE_DEFAULT = {'reg_i': 10, 'reg_u': 15, 'n_epochs': 10}  # Surprise ALS defaults


def make_svd(params):
    return SVD(random_state=SEED, **params)


def make_baseline(params):
    return BaselineOnly(bsl_options={'method': 'als', **params}, verbose=False)


def grid(space):
    keys = list(space)
    for values in itertools.product(*(space[k] for k in keys)):
        yield dict(zip(keys, values))


def trainset_to_frame(trainset):
    return pd.DataFrame(
        [(trainset.to_raw_uid(u), trainset.to_raw_iid(i), r)
         for u, i, r in trainset.all_ratings()],
        columns=['user_id', 'recipe_id', 'rating'],
    )


def score(model, trainset, testset, with_ranking=False):
    started = time.time()
    model.fit(trainset)
    fit_seconds = time.time() - started
    predictions = model.test(testset)
    result = {
        'rmse': float(accuracy.rmse(predictions, verbose=False)),
        'mae': float(accuracy.mae(predictions, verbose=False)),
        'fit_seconds': round(fit_seconds, 2),
    }
    if with_ranking:
        for k in K_VALUES:
            precision, recall = precision_recall_at_k(predictions, k)
            result['precision_at_{}'.format(k)] = precision
            result['recall_at_{}'.format(k)] = recall
    return result


def search(name, space, factory, inner_train, validation):
    rows = []
    for index, params in enumerate(grid(space), start=1):
        result = score(factory(params), inner_train, validation)
        rows.append({'params': params, **result})
        print('[{}] {}/{} {} -> val RMSE {:.4f} ({:.1f}s)'.format(
            name, index, len(list(grid(space))), params, result['rmse'],
            result['fit_seconds']), flush=True)
    best = min(rows, key=lambda row: row['rmse'])
    return rows, best


def main():
    started = time.time()
    interactions = pd.read_csv(INTERACTIONS_FILE, usecols=['user_id', 'recipe_id', 'rating'])
    interactions['user_id'] = interactions['user_id'].astype(str)
    data = Dataset.load_from_df(interactions[['user_id', 'recipe_id', 'rating']], READER)
    outer_train, outer_test = train_test_split(data, test_size=0.2, random_state=SEED)

    inner_data = Dataset.load_from_df(trainset_to_frame(outer_train), READER)
    inner_train, validation = train_test_split(inner_data, test_size=0.2, random_state=SEED)
    print('outer train {} / test {}; inner train {} / validation {}'.format(
        outer_train.n_ratings, len(outer_test), inner_train.n_ratings, len(validation)), flush=True)

    svd_rows, svd_best = search('SVD', SVD_GRID, make_svd, inner_train, validation)
    bsl_rows, bsl_best = search('Baseline', BASELINE_GRID, make_baseline, inner_train, validation)

    final = {}
    for key, factory, params in (
        ('svd_production', make_svd, SVD_PRODUCTION),
        ('svd_tuned', make_svd, svd_best['params']),
        ('baseline_default', make_baseline, BASELINE_DEFAULT),
        ('baseline_tuned', make_baseline, bsl_best['params']),
    ):
        final[key] = {'params': params, **score(factory(params), outer_train, outer_test, True)}
        print('[test] {} {} -> RMSE {:.4f}'.format(key, params, final[key]['rmse']), flush=True)

    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'seed': SEED,
        'protocol': {
            'outer_train': outer_train.n_ratings,
            'outer_test': len(outer_test),
            'inner_train': inner_train.n_ratings,
            'validation': len(validation),
            'selection': 'lowest validation RMSE per model family',
        },
        'svd_grid': SVD_GRID,
        'baseline_grid': BASELINE_GRID,
        'svd_search': svd_rows,
        'baseline_search': bsl_rows,
        'svd_best_validation': svd_best,
        'baseline_best_validation': bsl_best,
        'test': final,
        'runtime_seconds': round(time.time() - started, 1),
    }
    OUTPUT.write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('Saved', OUTPUT)


if __name__ == '__main__':
    main()
