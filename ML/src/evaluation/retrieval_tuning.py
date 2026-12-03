"""Ch.57: tune candidate retrieval for users with rating history.

The production ranking for users with liked recipes (CONFIG['hybrid_strategy']
= 'blend_rrf') fuses Item-CF, TF-IDF and popularity lists with equal-weight
reciprocal rank fusion, seeded by the user's 3 best-rated recipes. In
model_metrics.json (ch.19) it reaches HitRate@10 0.045, below plain
popularity (0.085). This script searches, without test leakage:

  * seeds: number of liked recipes passed as seeds (3 / 10 / 20; the ML API
    accepts at most 20);
  * a generalised item-item score over the binary positive matrix X
    (users x items, rating >= 4):

        s_j = deg_j^-b * sum_u X_uj * deg_u^-u * sum_{i in seeds} X_ui * deg_i^-a

    a = b = 0.5, u = 0 is exactly the cosine Item-CF used in production
    (recommendation/item_cf.py); a = 1, u = 1 is the RP3beta random-walk
    form (b = its popularity penalty beta);
  * weighted RRF of [CF, TF-IDF, popularity] with weights and RRF k.

Protocol (same splits as evaluate_models.py / tune_svd.py):
  outer 80/20 split of cf_interactions.csv (surprise, random_state=42);
  the outer train is split again 80/20 (random_state=42) into inner-train /
  validation. Stage ``dev`` fits on inner-train, scores on validation and
  selects the configuration with the highest NDCG@10 (fixed before running).
  Stage ``test`` refits on the full outer train and scores the selected
  configuration, the production configuration and popularity ONCE on the
  outer test, with a paired bootstrap of the NDCG@10 / HitRate@10 difference.

A test recipe counts as relevant when its test rating is >= 4. Users are
eligible when they have >= 1 relevant held-out recipe and >= 1 liked train
recipe. Only recipes of the original Food.com catalogue can be hits
(the Kaggle recipes added in ch.49 have no interactions).

Usage (repository root, ML service stopped: data_cache.pkl needs ~2 GB):

    venv\\Scripts\\python -I ML\\src\\evaluation\\retrieval_tuning.py dev  <out.json> [users]
    venv\\Scripts\\python -I ML\\src\\evaluation\\retrieval_tuning.py test <out.json> <dev.json> [users|all] [config-json]

ch.57 runs: dev 2000 users; test 4000 users with the dev-rule config
(retrieval_tuning_test_ch57.json); then the user chose coverage over accuracy
and a second test look with a=0.25, u=0.5, b=0.25 (same fusion weights) ->
retrieval_tuning_test_diverse_ch57.json.
"""

import itertools
import json
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import sparse
from surprise import Dataset, Reader
from surprise.model_selection import train_test_split

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[2]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src', HERE):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recipe_app.config import INTERACTIONS_FILE  # noqa: E402
from recommendation.item_cf import ItemCF, reciprocal_rank_fusion  # noqa: E402

SEED = 42
K = 10
RELEVANT = 4
N_PER_SOURCE = 100          # CONFIG['blend_candidates_per_source']
SEED_COUNTS = (3, 10, 20)
EXPONENTS_A = (0.0, 0.25, 0.5, 0.75, 1.0)
EXPONENTS_U = (0.0, 0.5, 1.0)
EXPONENTS_B = (0.0, 0.25, 0.5, 0.75, 1.0)
FUSION_W_CONTENT = (0.0, 0.25, 0.5, 1.0)
FUSION_W_POP = (0.0, 0.25, 0.5, 1.0)
FUSION_RRF_K = (10, 60)
PRODUCTION = {'seeds': 3, 'a': 0.5, 'u': 0.0, 'b': 0.5,
              'w_cf': 1.0, 'w_content': 1.0, 'w_pop': 1.0, 'rrf_k': 60}
BOOTSTRAP = 2000
READER = Reader(rating_scale=(1, 5))
KAGGLE_IDS = set()


def frame_of(trainset):
    return pd.DataFrame(
        [(trainset.to_raw_uid(u), trainset.to_raw_iid(i), r)
         for u, i, r in trainset.all_ratings()],
        columns=['user_id', 'recipe_id', 'rating'],
    )


def splits(stage):
    interactions = pd.read_csv(INTERACTIONS_FILE, usecols=['user_id', 'recipe_id', 'rating'])
    interactions['user_id'] = interactions['user_id'].astype(str)
    data = Dataset.load_from_df(interactions[['user_id', 'recipe_id', 'rating']], READER)
    outer_train, outer_test = train_test_split(data, test_size=0.2, random_state=SEED)
    train = frame_of(outer_train)
    info = {'ratings': int(len(interactions)), 'outer_train': len(train),
            'outer_test': len(outer_test)}
    if stage == 'test':
        test = pd.DataFrame(outer_test, columns=['user_id', 'recipe_id', 'rating'])
        return train, test, info
    inner = Dataset.load_from_df(train, READER)
    inner_train, validation = train_test_split(inner, test_size=0.2, random_state=SEED)
    inner_frame = frame_of(inner_train)
    info.update(inner_train=len(inner_frame), validation=len(validation))
    return inner_frame, pd.DataFrame(validation, columns=['user_id', 'recipe_id', 'rating']), info


class GeneralisedItemCF:
    """Score family described in the module docstring (positives only)."""

    def __init__(self, train):
        positives = train.loc[train['rating'] >= RELEVANT, ['user_id', 'recipe_id']]
        positives = positives.drop_duplicates()
        users, _ = pd.factorize(positives['user_id'])
        items, item_ids = pd.factorize(positives['recipe_id'])
        self.item_ids = np.asarray(item_ids, dtype=np.int64)
        self.index = {int(i): n for n, i in enumerate(self.item_ids)}
        self.x = sparse.csr_matrix(
            (np.ones(len(positives), dtype=np.float32), (users, items)),
            shape=(int(users.max()) + 1, len(item_ids)),
        )
        self.xt = self.x.T.tocsr()
        self.deg_i = np.asarray(self.x.sum(axis=0)).ravel().astype(np.float32)
        self.deg_u = np.asarray(self.x.sum(axis=1)).ravel().astype(np.float32)

    def scores(self, seeds, a, u, b):
        cols = [self.index[s] for s in seeds if s in self.index]
        if not cols:
            return None
        query = np.zeros(len(self.item_ids), dtype=np.float32)
        query[cols] = self.deg_i[cols] ** -a
        user_w = (self.x @ query) * (self.deg_u ** -u)
        scores = (self.xt @ user_w) * (self.deg_i ** -b)
        scores[cols] = 0.0
        return scores

    def top(self, scores, n, exclude):
        if scores is None:
            return []
        take = min(len(scores), n + len(exclude))
        cols = np.argpartition(-scores, take - 1)[:take]
        cols = cols[np.argsort(-scores[cols], kind='stable')]
        ranked = []
        for col in cols:
            if scores[col] <= 0:
                break
            item = int(self.item_ids[col])
            if item not in exclude:
                ranked.append(item)
                if len(ranked) >= n:
                    break
        return ranked


def load_tfidf():
    from recommendation.data_loader import load_and_prepare_data
    cache = load_and_prepare_data()
    import os
    matrix = cache['tfidf_matrix'].tocsr().astype(np.float32)
    recipes = cache['recipes_df']
    ids = recipes['id'].to_numpy(dtype=np.int64)
    kaggle_ids = set()
    if 'source' in recipes.columns:
        kaggle_ids = set(recipes.loc[recipes['source'] == 'kaggle', 'id'].astype(int))
    # Production popularity list (engine.popular_ids) uses n_ratings_map, which
    # for Kaggle recipes is the Kaggle ReviewCount (ch.49).
    top_popular = [int(r) for r in
                   cache['n_ratings_map'].sort_values(ascending=False).index[:N_PER_SOURCE]]
    del cache, recipes
    norms = np.sqrt(np.asarray(matrix.multiply(matrix).sum(axis=1)).ravel())
    nonzero = norms[norms > 0]
    return matrix, ids, kaggle_ids, {
        'rows': int(matrix.shape[0]), 'features': int(matrix.shape[1]),
        'kaggle_rows': len(kaggle_ids),
        'ML_EXTENDED_CATALOGUE': os.environ.get('ML_EXTENDED_CATALOGUE', '1 (default)'),
        'row_norm_min': float(nonzero.min()), 'row_norm_max': float(nonzero.max()),
        'production_popular_top100_kaggle': sum(r in kaggle_ids for r in top_popular),
    }


def content_top(matrix, row_of, ids, seeds, n, exclude):
    """Production TF-IDF list: max cosine to any seed (rows are L2-normalised)."""
    rows = [row_of[s] for s in seeds if s in row_of]
    if not rows:
        return []
    sims = (matrix[rows] @ matrix.T).toarray().max(axis=0)
    take = n + len(exclude) + len(rows)
    top = np.argpartition(-sims, take - 1)[:take]
    top = top[np.argsort(-sims[top], kind='stable')]
    seed_set = set(seeds)
    out = []
    for row in top:
        rid = int(ids[row])
        if rid in exclude or rid in seed_set:
            continue
        out.append(rid)
        if len(out) >= n:
            break
    return out


def metrics(ranked, liked):
    ranked = ranked[:K]
    gains = [1.0 if item in liked else 0.0 for item in ranked]
    dcg = sum(g / np.log2(pos + 2) for pos, g in enumerate(gains))
    ideal = sum(1.0 / np.log2(pos + 2) for pos in range(min(K, len(liked))))
    found = sum(gains)
    return {'hit': float(found > 0), 'precision': found / K,
            'recall': found / len(liked), 'ndcg': dcg / ideal}


class Users:
    """Per-user history, seeds, held-out likes and cached source lists."""

    def __init__(self, train, held_out, n_users):
        history = defaultdict(list)
        for uid, rid, rating in train[['user_id', 'recipe_id', 'rating']].itertuples(index=False):
            history[uid].append((int(rid), rating))
        liked = defaultdict(set)
        for uid, rid, rating in held_out.itertuples(index=False):
            if rating >= RELEVANT:
                liked[uid].add(int(rid))
        eligible = sorted(
            uid for uid, items in liked.items()
            if items and any(r >= RELEVANT for _, r in history.get(uid, []))
        )
        rng = np.random.default_rng(SEED)
        chosen = (eligible if n_users is None or n_users >= len(eligible)
                  else sorted(rng.choice(eligible, size=n_users, replace=False)))
        self.n_eligible = len(eligible)
        self.ids = list(chosen)
        self.seen = {uid: {rid for rid, _ in history[uid]} for uid in self.ids}
        self.liked = {uid: liked[uid] for uid in self.ids}
        # Backend RatingsService.history: rating desc, then most recent first.
        # The interactions file has no per-user timestamp order here, so ties
        # keep file order (stable sort) - documented as a limitation.
        self.seeds = {
            uid: [rid for rid, r in sorted(history[uid], key=lambda x: -x[1]) if r >= RELEVANT]
            for uid in self.ids
        }
        self.history_size = {uid: len(history[uid]) for uid in self.ids}


def evaluate(users, lists_for_user):
    per_user = {}
    recommended = set()
    kaggle_slots = 0
    for uid in users.ids:
        ranked = lists_for_user(uid)
        per_user[uid] = metrics(ranked, users.liked[uid])
        recommended.update(ranked[:K])
        kaggle_slots += sum(r in KAGGLE_IDS for r in ranked[:K])
    n = len(users.ids)
    summary = {name: float(sum(m[name] for m in per_user.values()) / n)
               for name in ('hit', 'precision', 'recall', 'ndcg')}
    summary['distinct_recommended'] = len(recommended)
    # Kaggle recipes (ch.49) have no interactions, so they can never be hits.
    summary['kaggle_share_top10'] = kaggle_slots / (n * K)
    return summary, per_user


def fuse(cf, content, popular, cfg):
    fused = reciprocal_rank_fusion(
        [cf, content, popular], k=cfg['rrf_k'],
        weights=[cfg['w_cf'], cfg['w_content'], cfg['w_pop']],
    )
    return list(fused)


class Sources:
    def __init__(self, train, users):
        started = time.time()
        self.cf = GeneralisedItemCF(train)
        self.matrix, self.tfidf_ids, self.kaggle_ids, self.tfidf_info = load_tfidf()
        self.row_of = {int(rid): n for n, rid in enumerate(self.tfidf_ids)}
        KAGGLE_IDS.update(self.kaggle_ids)
        counts = train['recipe_id'].value_counts()
        self.popular_all = [int(r) for r in counts.index[:N_PER_SOURCE + 2000]]
        self.users = users
        self._content = {}
        self._cf = {}
        self.setup_seconds = round(time.time() - started, 1)

    def popular(self, uid):
        seen = self.users.seen[uid]
        return [r for r in self.popular_all if r not in seen][:N_PER_SOURCE]

    def content(self, uid, n_seeds):
        key = (uid, n_seeds)
        if key not in self._content:
            self._content[key] = content_top(
                self.matrix, self.row_of, self.tfidf_ids,
                self.users.seeds[uid][:n_seeds], N_PER_SOURCE, self.users.seen[uid])
        return self._content[key]

    def cf_list(self, uid, n_seeds, a, u, b, cache=False):
        key = (uid, n_seeds, a, u, b)
        if key in self._cf:
            return self._cf[key]
        seeds = self.users.seeds[uid][:n_seeds]
        ranked = self.cf.top(self.cf.scores(seeds, a, u, b), N_PER_SOURCE,
                             self.users.seen[uid] | set(seeds))
        if cache:
            self._cf[key] = ranked
        return ranked

    def config_list(self, uid, cfg):
        cf = self.cf_list(uid, cfg['seeds'], cfg['a'], cfg['u'], cfg['b'], cache=True)
        content = self.content(uid, cfg['seeds']) if cfg['w_content'] else []
        popular = self.popular(uid) if cfg['w_pop'] else []
        return fuse(cf, content, popular, cfg)


def check_production_equivalence(train, sources, users, n_check=200):
    """a=b=0.5, u=0 must give the same list as recommendation.item_cf.ItemCF."""
    item_cf = ItemCF(train, positive_threshold=RELEVANT)
    same, max_rel = 0, 0.0
    for uid in users.ids[:n_check]:
        seeds = users.seeds[uid][:3]
        ours = sources.cf.scores(seeds, 0.5, 0.0, 0.5)
        theirs = item_cf.scores(seeds)
        if ours is None or theirs is None:
            same += int(ours is None and theirs is None)
            continue
        # Same item order? Map production columns onto ours.
        cols = np.array([sources.cf.index[int(i)] for i in item_cf.item_ids])
        aligned = np.zeros_like(ours)
        aligned[cols] = theirs
        rel = np.abs(ours - aligned).max() / max(float(np.abs(aligned).max()), 1e-12)
        max_rel = max(max_rel, float(rel))
        # Top-10 equal up to ties: the 10th score of each list must match.
        a_top = sources.cf.top(ours, K, users.seen[uid] | set(seeds))
        b_top = list(item_cf.recommend(seeds, K, exclude=users.seen[uid]))
        a_scores = sorted((ours[sources.cf.index[i]] for i in a_top), reverse=True)
        b_scores = sorted((aligned[sources.cf.index[i]] for i in b_top), reverse=True)
        same += int(np.allclose(a_scores, b_scores, rtol=1e-5))
    return {'users_checked': min(n_check, len(users.ids)),
            'top10_scores_equal': same, 'max_relative_score_diff': max_rel}


def run_dev(out_path, n_users):
    started = time.time()
    train, held_out, split_info = splits('dev')
    users = Users(train, held_out, n_users)
    print('dev users', len(users.ids), 'of', users.n_eligible, flush=True)
    sources = Sources(train, users)
    equivalence = check_production_equivalence(train, sources, users)
    print('equivalence', equivalence, flush=True)

    popularity, _ = evaluate(users, sources.popular)
    production, _ = evaluate(users, lambda uid: sources.config_list(uid, PRODUCTION))
    print('popularity', popularity, '\nproduction', production, flush=True)

    cf_rows = []
    for n_seeds, a, u, b in itertools.product(SEED_COUNTS, EXPONENTS_A, EXPONENTS_U, EXPONENTS_B):
        t0 = time.time()
        summary, _ = evaluate(users, lambda uid: sources.cf_list(uid, n_seeds, a, u, b))
        cf_rows.append({'seeds': n_seeds, 'a': a, 'u': u, 'b': b, **summary,
                        'seconds': round(time.time() - t0, 1)})
        print('cf', cf_rows[-1], flush=True)
    best_cf = {}
    for n_seeds in SEED_COUNTS:
        rows = [r for r in cf_rows if r['seeds'] == n_seeds]
        best_cf[n_seeds] = max(rows, key=lambda r: r['ndcg'])

    fusion_rows = []
    for n_seeds in SEED_COUNTS:
        bc = best_cf[n_seeds]
        for wc, wp, rk in itertools.product(FUSION_W_CONTENT, FUSION_W_POP, FUSION_RRF_K):
            cfg = {'seeds': n_seeds, 'a': bc['a'], 'u': bc['u'], 'b': bc['b'],
                   'w_cf': 1.0, 'w_content': wc, 'w_pop': wp, 'rrf_k': rk}
            summary, _ = evaluate(users, lambda uid: sources.config_list(uid, cfg))
            fusion_rows.append({**cfg, **summary})
            print('fusion', fusion_rows[-1], flush=True)
    # Production fusion weights on top of the production CF, other seed counts.
    production_seeds = []
    for n_seeds in SEED_COUNTS:
        cfg = dict(PRODUCTION, seeds=n_seeds)
        summary, _ = evaluate(users, lambda uid: sources.config_list(uid, cfg))
        production_seeds.append({**cfg, **summary})
    selected = max(fusion_rows, key=lambda r: r['ndcg'])
    selected_cfg = {k: selected[k] for k in PRODUCTION}

    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'stage': 'dev', 'seed': SEED, 'k': K, 'relevant_rating': RELEVANT,
        'selection_rule': 'highest validation NDCG@10 over the fusion grid',
        'split': split_info, 'eligible_users': users.n_eligible,
        'evaluated_users': len(users.ids), 'tfidf': sources.tfidf_info,
        'production_equivalence': equivalence,
        'grid': {'seeds': SEED_COUNTS, 'a': EXPONENTS_A, 'u': EXPONENTS_U,
                 'b': EXPONENTS_B, 'w_content': FUSION_W_CONTENT,
                 'w_pop': FUSION_W_POP, 'rrf_k': FUSION_RRF_K},
        'popularity': popularity, 'production': {**PRODUCTION, **production},
        'production_weights_by_seeds': production_seeds,
        'cf_grid': cf_rows, 'best_cf_by_seeds': {str(k): v for k, v in best_cf.items()},
        'fusion_grid': fusion_rows, 'selected': selected_cfg,
        'runtime_seconds': round(time.time() - started, 1),
    }
    Path(out_path).write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('selected', selected, '\nsaved', out_path)


def paired_bootstrap(a, b, keys, metric):
    rng = np.random.default_rng(SEED)
    diff = np.array([b[k][metric] - a[k][metric] for k in keys])
    means = np.array([diff[rng.integers(0, len(diff), len(diff))].mean()
                      for _ in range(BOOTSTRAP)])
    return {'mean_diff': float(diff.mean()),
            'ci95': [float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))]}


def by_history(users, per_user, bins=((1, 5), (6, 20), (21, 100), (101, 10 ** 9))):
    rows = []
    for low, high in bins:
        keys = [u for u in users.ids if low <= users.history_size[u] <= high]
        if keys:
            rows.append({'train_ratings': [low, high], 'users': len(keys),
                         'hit': float(np.mean([per_user[u]['hit'] for u in keys])),
                         'ndcg': float(np.mean([per_user[u]['ndcg'] for u in keys]))})
    return rows


def run_test(out_path, dev_path, n_users, override=None):
    """``override``: a config chosen by the user instead of the dev rule
    (ch.57: the user preferred coverage); recorded in the output."""
    started = time.time()
    dev = json.loads(Path(dev_path).read_text(encoding='utf-8'))
    selected = dev['selected'] if override is None else dict(override)
    train, held_out, split_info = splits('test')
    users = Users(train, held_out, n_users)
    print('test users', len(users.ids), 'of', users.n_eligible, flush=True)
    sources = Sources(train, users)
    configs = {
        'popularity': None,
        'production': PRODUCTION,
        'selected_cf_only': dict(selected, w_content=0.0, w_pop=0.0),
        'selected': selected,
    }
    if override is None:
        configs['production_20_seeds'] = dict(PRODUCTION, seeds=20)
    results, per_user = {}, {}
    for name, cfg in configs.items():
        t0 = time.time()
        fn = sources.popular if cfg is None else (lambda uid, c=cfg: sources.config_list(uid, c))
        results[name], per_user[name] = evaluate(users, fn)
        results[name]['config'] = cfg
        results[name]['seconds'] = round(time.time() - t0, 1)
        print(name, results[name], flush=True)
    keys = users.ids
    comparisons = {
        'selected_vs_production': {m: paired_bootstrap(per_user['production'], per_user['selected'], keys, m)
                                   for m in ('ndcg', 'hit')},
        'selected_vs_popularity': {m: paired_bootstrap(per_user['popularity'], per_user['selected'], keys, m)
                                   for m in ('ndcg', 'hit')},
    }
    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'stage': 'test', 'seed': SEED, 'k': K, 'relevant_rating': RELEVANT,
        'dev_file': Path(dev_path).name, 'split': split_info,
        'selected_by': 'dev rule (highest validation NDCG@10)' if override is None
                       else 'user choice (coverage over accuracy), config given on the command line',
        'dev_rule_selected': dev['selected'],
        'eligible_users': users.n_eligible, 'evaluated_users': len(users.ids),
        'results': results, 'bootstrap': {'resamples': BOOTSTRAP, **comparisons},
        'by_history_size': {name: by_history(users, per_user[name])
                            for name in ('popularity', 'production', 'selected')},
        'runtime_seconds': round(time.time() - started, 1),
    }
    Path(out_path).write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('saved', out_path)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    stage = sys.argv[1]
    if stage == 'dev':
        run_dev(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 2000)
    elif stage == 'test':
        n_users = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] != 'all' else None
        override = None
        if len(sys.argv) > 5:  # JSON text or a path to a JSON file
            text = sys.argv[5]
            override = json.loads(Path(text).read_text(encoding='utf-8')
                                  if Path(text).is_file() else text)
        run_test(sys.argv[2], sys.argv[3], n_users, override)
    else:
        raise SystemExit('stage must be dev or test')


if __name__ == '__main__':
    main()
