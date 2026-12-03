"""Ch.59 (audit bug #2): weight of the calorie term when re-ranking hybrid candidates.

Runs: dev 2000 users -> hybrid_calorie_dev_ch59.json; the user chose w = 0.7
from that table; test 4000 users, once -> hybrid_calorie_test_ch59.json.

The web option "Prefer recipes close to the per-meal calorie target" had no
effect for users with liked recipes (the hybrid branch ignored the target).
recommendation/calorie_rerank.py re-orders the fused blend_rrf candidates by

    (1 - w) * fusion_score / max + w * 1 / (1 + |calories - T| / T).

This script measures, for a grid of w, what the users lose in accuracy
(HitRate@10, NDCG@10 on held-out likes) and gain in calorie fit (relative
calorie deviation of the top-10 from T) - with the production ch57 blend
(20 seeds, a=0.25, u=0.5, b=0.25, weights 1/0.5/0, RRF k=10).

Protocol: the splits, users, seeds and candidate sources of
retrieval_tuning.py (ch.57). Food.com users have no health profile, so each
user gets a per-meal target T drawn from TARGETS (seed 42): 400/600/800 kcal
= one third of 1,200/1,800/2,400 kcal a day (the Backend uses daily target / 3).
These targets are synthetic; held-out likes were not chosen for their calories,
so the accuracy loss is an upper-bound style estimate of the trade-off.

Usage (repository root, ML service stopped):
    venv\\Scripts\\python -I ML\\src\\evaluation\\hybrid_calorie_tuning.py dev  <out.json> [users]
    venv\\Scripts\\python -I ML\\src\\evaluation\\hybrid_calorie_tuning.py test <out.json> <weight> [users]
"""

import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[2]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src', HERE):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

import retrieval_tuning as rt  # noqa: E402
from recommendation.calorie_rerank import rerank_by_calories  # noqa: E402
from recommendation.item_cf import reciprocal_rank_fusion  # noqa: E402

PRODUCTION_CH57 = {'seeds': 20, 'a': 0.25, 'u': 0.5, 'b': 0.25,
                   'w_cf': 1.0, 'w_content': 0.5, 'w_pop': 0.0, 'rrf_k': 10}
TARGETS = (400, 600, 800)
WEIGHTS = (0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0)
WITHIN = 0.2   # reporting threshold only: share of top-10 within +-20 % of T
CALORIES = {}


def _load_tfidf_with_calories():
    """retrieval_tuning.load_tfidf, also keeping calories per recipe id."""
    from recommendation.data_loader import load_and_prepare_data
    import os
    cache = load_and_prepare_data()
    recipes = cache['recipes_df']
    calories = recipes[['id', 'calories']].dropna()
    CALORIES.update(zip(calories['id'].astype(int), calories['calories'].astype(float)))
    matrix = cache['tfidf_matrix'].tocsr().astype(np.float32)
    ids = recipes['id'].to_numpy(dtype=np.int64)
    kaggle_ids = set()
    if 'source' in recipes.columns:
        kaggle_ids = set(recipes.loc[recipes['source'] == 'kaggle', 'id'].astype(int))
    del cache, recipes, calories
    return matrix, ids, kaggle_ids, {
        'rows': int(matrix.shape[0]), 'kaggle_rows': len(kaggle_ids),
        'recipes_with_calories': len(CALORIES),
        'ML_EXTENDED_CATALOGUE': os.environ.get('ML_EXTENDED_CATALOGUE', '1 (default)'),
    }


rt.load_tfidf = _load_tfidf_with_calories


def fused_candidates(sources, uid, cfg):
    """The production blend: fused (id, score) list, best first."""
    cf = sources.cf_list(uid, cfg['seeds'], cfg['a'], cfg['u'], cfg['b'], cache=True)
    content = sources.content(uid, cfg['seeds']) if cfg['w_content'] else []
    popular = sources.popular(uid) if cfg['w_pop'] else []
    fused = reciprocal_rank_fusion([cf, content, popular], k=cfg['rrf_k'],
                                   weights=[cfg['w_cf'], cfg['w_content'], cfg['w_pop']])
    return [{'id': int(rid), 'score': float(score)} for rid, score in fused.items()]


def calorie_fit(ranked, target):
    values = [CALORIES[r] for r in ranked[:rt.K] if r in CALORIES]
    if not values:
        return None
    dev = [abs(v - target) / target for v in values]
    return {'mean_rel_dev': float(np.mean(dev)),
            'within': float(np.mean([d <= WITHIN for d in dev]))}


def evaluate_weight(users, pools, targets, weight):
    per_user, recommended, fits = {}, set(), {}
    for uid in users.ids:
        pool = pools[uid]
        ranked = [item['id'] for item in rerank_by_calories(
            pool, CALORIES.get, targets[uid], weight)] if pool else []
        per_user[uid] = rt.metrics(ranked, users.liked[uid])
        recommended.update(ranked[:rt.K])
        fit = calorie_fit(ranked, targets[uid])
        if fit:
            fits[uid] = fit
    n = len(users.ids)
    summary = {name: float(sum(m[name] for m in per_user.values()) / n)
               for name in ('hit', 'precision', 'recall', 'ndcg')}
    summary['distinct_recommended'] = len(recommended)
    summary['users_with_calorie_fit'] = len(fits)
    summary['mean_rel_calorie_dev_top10'] = float(np.mean([f['mean_rel_dev'] for f in fits.values()]))
    summary['median_rel_calorie_dev_top10'] = float(np.median([f['mean_rel_dev'] for f in fits.values()]))
    summary['share_within_20pct_top10'] = float(np.mean([f['within'] for f in fits.values()]))
    by_target = {}
    for t in TARGETS:
        keys = [u for u in fits if targets[u] == t]
        by_target[str(t)] = {
            'users': len(keys),
            'hit': float(np.mean([per_user[u]['hit'] for u in keys])) if keys else None,
            'mean_rel_calorie_dev_top10': float(np.mean([fits[u]['mean_rel_dev'] for u in keys])) if keys else None,
        }
    summary['by_target'] = by_target
    return summary, per_user, fits


def prepare(stage, n_users):
    train, held_out, split_info = rt.splits(stage)
    users = rt.Users(train, held_out, n_users)
    print(stage, 'users', len(users.ids), 'of', users.n_eligible, flush=True)
    sources = rt.Sources(train, users)
    rng = np.random.default_rng(rt.SEED)
    targets = {uid: int(t) for uid, t in zip(users.ids, rng.choice(TARGETS, size=len(users.ids)))}
    started = time.time()
    pools = {uid: fused_candidates(sources, uid, PRODUCTION_CH57) for uid in users.ids}
    sizes = [len(p) for p in pools.values()]
    pool_info = {'median': float(np.median(sizes)), 'min': int(min(sizes)), 'max': int(max(sizes)),
                 'seconds': round(time.time() - started, 1)}
    return split_info, users, sources, targets, pools, pool_info


def header(stage, split_info, users, sources, pool_info):
    return {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'script': 'ML/src/evaluation/hybrid_calorie_tuning.py', 'stage': stage,
        'seed': rt.SEED, 'k': rt.K, 'relevant_rating': rt.RELEVANT,
        'blend': PRODUCTION_CH57, 'targets_kcal_per_meal': TARGETS,
        'targets_note': 'synthetic: one third of 1200/1800/2400 kcal a day, one per user (seed 42)',
        'within_threshold': WITHIN, 'split': split_info,
        'eligible_users': users.n_eligible, 'evaluated_users': len(users.ids),
        'tfidf': sources.tfidf_info, 'candidate_pool': pool_info,
    }


def run_dev(out_path, n_users):
    started = time.time()
    split_info, users, sources, targets, pools, pool_info = prepare('dev', n_users)
    rows = []
    for w in WEIGHTS:
        summary, _, _ = evaluate_weight(users, pools, targets, w)
        rows.append({'weight': w, **summary})
        print(rows[-1], flush=True)
    output = header('dev', split_info, users, sources, pool_info)
    output.update(grid=rows, selection='left to the user (trade-off table), as in ch.57',
                  runtime_seconds=round(time.time() - started, 1))
    Path(out_path).write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('saved', out_path)


def run_test(out_path, weight, n_users):
    started = time.time()
    split_info, users, sources, targets, pools, pool_info = prepare('test', n_users)
    base, base_users, base_fits = evaluate_weight(users, pools, targets, 0.0)
    chosen, chosen_users, chosen_fits = evaluate_weight(users, pools, targets, weight)
    keys = users.ids
    fit_keys = [u for u in keys if u in base_fits and u in chosen_fits]
    rng = np.random.default_rng(rt.SEED)

    def boot(diff):
        diff = np.asarray(diff)
        means = np.array([diff[rng.integers(0, len(diff), len(diff))].mean() for _ in range(rt.BOOTSTRAP)])
        return {'mean_diff': float(diff.mean()),
                'ci95': [float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))]}

    output = header('test', split_info, users, sources, pool_info)
    output.update(
        weight=weight, baseline_weight_0=base, chosen=chosen,
        bootstrap={'resamples': rt.BOOTSTRAP,
                   'hit': boot([chosen_users[u]['hit'] - base_users[u]['hit'] for u in keys]),
                   'ndcg': boot([chosen_users[u]['ndcg'] - base_users[u]['ndcg'] for u in keys]),
                   'mean_rel_calorie_dev_top10': boot(
                       [chosen_fits[u]['mean_rel_dev'] - base_fits[u]['mean_rel_dev'] for u in fit_keys])},
        runtime_seconds=round(time.time() - started, 1))
    Path(out_path).write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('baseline', base, '\nchosen', chosen, '\nsaved', out_path)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    stage = sys.argv[1]
    if stage == 'dev':
        run_dev(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 2000)
    elif stage == 'test':
        run_test(sys.argv[2], float(sys.argv[3]), int(sys.argv[4]) if len(sys.argv) > 4 else 4000)
    else:
        raise SystemExit('stage must be dev or test')


if __name__ == '__main__':
    main()
