"""Offline evaluation of the recommendation models used by the system.

Measures, on a reproducible 80/20 split of ``cf_interactions.csv``:
  * rating prediction: global mean, Surprise BaselineOnly, Surprise SVD
    (the original configuration 100 factors / reg 0.02, kept fixed so the
    chapter-19 baseline stays reproducible; tuned values are evaluated by
    tune_svd.py) -> RMSE / MAE;
  * top-K ranking from predicted ratings: Precision@K / Recall@K (relevant =
    test rating >= 4);
  * candidate retrieval on sampled users: popularity, TF-IDF content-based,
    hybrid (content candidates re-ranked by 0.7 * SVD + 0.3 * content),
    item-based CF on positive ratings, and a reciprocal-rank-fusion blend of
    Item-CF + TF-IDF + popularity -> HitRate@K / Precision@K / Recall@K over
    unseen recipes, plus the number of distinct recipes recommended.

Writes ``Report/report_assets/model_metrics.json``. Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\evaluate_models.py
"""

import json
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
from joblib import load
from sklearn.metrics.pairwise import cosine_similarity
from surprise import SVD, BaselineOnly, Dataset, Reader, accuracy
from surprise.model_selection import train_test_split

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recipe_app.config import CONFIG, INTERACTIONS_FILE, MODELS_FILE  # noqa: E402
from recommendation.item_cf import ItemCF, reciprocal_rank_fusion  # noqa: E402

OUTPUT = PROJECT_ROOT / 'Report' / 'report_assets' / 'model_metrics.json'
SEED = 42
K_VALUES = (5, 10)
RETRIEVAL_K = 10
SAMPLE_USERS = 1000
RELEVANT_RATING = 4


def precision_recall_at_k(predictions, k, threshold=RELEVANT_RATING):
    by_user = defaultdict(list)
    for uid, _, true_r, est, _ in predictions:
        by_user[uid].append((est, true_r))
    precisions, recalls = [], []
    for ratings in by_user.values():
        ratings.sort(key=lambda item: item[0], reverse=True)
        n_relevant = sum(true_r >= threshold for _, true_r in ratings)
        top = ratings[:k]
        n_rec_relevant = sum(
            true_r >= threshold and est >= threshold for est, true_r in top
        )
        n_rec = sum(est >= threshold for est, _ in top)
        precisions.append(n_rec_relevant / n_rec if n_rec else 0.0)
        recalls.append(n_rec_relevant / n_relevant if n_relevant else 0.0)
    return float(np.mean(precisions)), float(np.mean(recalls))


def evaluate_rating_models(interactions):
    reader = Reader(rating_scale=(1, 5))
    data = Dataset.load_from_df(interactions[['user_id', 'recipe_id', 'rating']], reader)
    trainset, testset = train_test_split(data, test_size=0.2, random_state=SEED)
    global_mean = trainset.global_mean
    truth = np.array([rating for _, _, rating in testset], dtype=float)
    results = {
        'global_mean': {
            'rmse': float(np.sqrt(np.mean((truth - global_mean) ** 2))),
            'mae': float(np.mean(np.abs(truth - global_mean))),
            'fit_seconds': 0.0,
        }
    }
    fitted = {}
    for name, model in (
        ('baseline_only', BaselineOnly(bsl_options={'method': 'als'}, verbose=False)),
        ('svd', SVD(n_factors=100, n_epochs=20, lr_all=0.005, reg_all=0.02,
                    random_state=SEED)),
    ):
        started = time.time()
        model.fit(trainset)
        fit_seconds = time.time() - started
        predictions = model.test(testset)
        entry = {
            'rmse': float(accuracy.rmse(predictions, verbose=False)),
            'mae': float(accuracy.mae(predictions, verbose=False)),
            'fit_seconds': round(fit_seconds, 2),
        }
        for k in K_VALUES:
            precision, recall = precision_recall_at_k(predictions, k)
            entry['precision_at_{}'.format(k)] = precision
            entry['recall_at_{}'.format(k)] = recall
        results[name] = entry
        fitted[name] = model
    split = {
        'train_ratings': trainset.n_ratings,
        'test_ratings': len(testset),
        'global_mean_rating': float(global_mean),
    }
    return results, split, fitted['svd'], trainset, testset


def evaluate_retrieval(svd, trainset, testset, recipes_df, tfidf_matrix):
    rng = np.random.default_rng(SEED)
    train_by_user = defaultdict(list)
    for inner_uid, inner_iid, rating in trainset.all_ratings():
        train_by_user[trainset.to_raw_uid(inner_uid)].append(
            (trainset.to_raw_iid(inner_iid), rating)
        )
    test_liked = defaultdict(set)
    for uid, iid, rating in testset:
        if rating >= RELEVANT_RATING:
            test_liked[uid].add(iid)

    eligible = [
        uid for uid, liked in test_liked.items()
        if liked and any(r >= RELEVANT_RATING for _, r in train_by_user.get(uid, []))
    ]
    users = rng.choice(eligible, size=min(SAMPLE_USERS, len(eligible)), replace=False)

    train_items = [trainset.to_raw_iid(i) for _, i, _ in trainset.all_ratings()]
    popularity = pd.Series(train_items).value_counts()
    id_to_row = pd.Series(np.arange(len(recipes_df)), index=recipes_df['id'])
    row_to_id = recipes_df['id'].to_numpy()
    alpha = CONFIG['hybrid_alpha']
    n_candidates = CONFIG['content_based_candidates']
    n_seeds = CONFIG['existing_user_num_seed_recipes']
    n_blend = CONFIG['blend_candidates_per_source']

    # Item-CF is fitted on the training ratings only (no test leakage).
    started = time.time()
    item_cf = ItemCF(pd.DataFrame({
        'user_id': [trainset.to_raw_uid(u) for u, _, _ in trainset.all_ratings()],
        'recipe_id': train_items,
        'rating': [r for _, _, r in trainset.all_ratings()],
    }), positive_threshold=RELEVANT_RATING)
    item_cf_fit_seconds = round(time.time() - started, 2)

    names = ('popularity', 'content_tfidf', 'hybrid', 'item_cf', 'blend_rrf')
    hits = defaultdict(int)
    precision_sum = defaultdict(float)
    recall_sum = defaultdict(float)
    seconds = defaultdict(float)
    recommended = defaultdict(set)
    item_cf_no_signal = 0
    for uid in users:
        history = train_by_user[uid]
        seen = {iid for iid, _ in history}
        liked = test_liked[uid]
        seeds = [iid for iid, r in sorted(history, key=lambda x: -x[1])
                 if r >= RELEVANT_RATING][:n_seeds]
        seed_rows = [id_to_row[s] for s in seeds if s in id_to_row.index]

        started = time.time()
        popular_long = [iid for iid in popularity.index[:n_blend + len(seen)]
                        if iid not in seen][:n_blend]
        popular = popular_long[:RETRIEVAL_K]
        seconds['popularity'] += time.time() - started

        started = time.time()
        content, content_scores = [], {}
        if seed_rows:
            sims = cosine_similarity(tfidf_matrix[seed_rows], tfidf_matrix).max(axis=0)
            for row in np.argsort(-sims)[: n_candidates + len(seen) + len(seed_rows)]:
                iid = int(row_to_id[row])
                if iid in seen:
                    continue
                content_scores[iid] = float(sims[row])
                if len(content_scores) >= n_candidates:
                    break
            content = list(content_scores)[:RETRIEVAL_K]
        content_seconds = time.time() - started
        seconds['content_tfidf'] += content_seconds

        started = time.time()
        hybrid_scored = [
            (iid, alpha * svd.predict(uid, iid).est
             + (1 - alpha) * (1 + 4 * score))
            for iid, score in content_scores.items()
        ]
        hybrid = [iid for iid, _ in sorted(hybrid_scored, key=lambda x: -x[1])][:RETRIEVAL_K]
        seconds['hybrid'] += content_seconds + time.time() - started

        started = time.time()
        cf_scores = item_cf.recommend(seeds, n_blend, exclude=seen)
        cf_ranked = list(cf_scores)
        seconds['item_cf'] += time.time() - started
        if not cf_ranked:
            item_cf_no_signal += 1

        started = time.time()
        blend = list(reciprocal_rank_fusion(
            [cf_ranked, list(content_scores), popular_long]
        ))[:RETRIEVAL_K]
        # Blend cost = fusion + its three sources (content, Item-CF, popularity).
        seconds['blend_rrf'] += time.time() - started + content_seconds

        for name, ranked in (('popularity', popular), ('content_tfidf', content),
                             ('hybrid', hybrid), ('item_cf', cf_ranked[:RETRIEVAL_K]),
                             ('blend_rrf', blend)):
            found = len(liked.intersection(ranked))
            hits[name] += int(found > 0)
            precision_sum[name] += found / RETRIEVAL_K
            recall_sum[name] += found / len(liked)
            recommended[name].update(ranked)

    n_users = len(users)
    return {
        'k': RETRIEVAL_K,
        'sampled_users': int(n_users),
        'relevant_rating_threshold': RELEVANT_RATING,
        'seeds_per_user': n_seeds,
        'candidates_per_source': n_blend,
        'item_cf': {
            'fit_seconds': item_cf_fit_seconds,
            'positive_interactions': item_cf.n_positive,
            'users': item_cf.n_users,
            'items': item_cf.n_items,
            'sampled_users_without_signal': item_cf_no_signal,
        },
        'models': {
            name: {
                'hit_rate': hits[name] / n_users,
                'precision': precision_sum[name] / n_users,
                'recall': recall_sum[name] / n_users,
                'distinct_recipes_recommended': len(recommended[name]),
                'avg_ms_per_user': 1000 * seconds[name] / n_users,
            }
            for name in names
        },
    }


def main():
    started = time.time()
    interactions = pd.read_csv(INTERACTIONS_FILE, usecols=['user_id', 'recipe_id', 'rating'])
    interactions['user_id'] = interactions['user_id'].astype(str)
    n_users = interactions['user_id'].nunique()
    n_items = interactions['recipe_id'].nunique()
    dataset = {
        'ratings': int(len(interactions)),
        'users': int(n_users),
        'recipes_with_ratings': int(n_items),
        'sparsity': float(1 - len(interactions) / (n_users * n_items)),
        'rating_distribution': {
            str(k): int(v) for k, v in
            interactions['rating'].value_counts().sort_index().items()
        },
    }
    print('Dataset:', dataset)

    rating_results, split, svd, trainset, testset = evaluate_rating_models(interactions)
    print('Rating models:', json.dumps(rating_results, indent=2))

    print('Loading data cache for TF-IDF retrieval evaluation...')
    from recommendation.data_loader import load_and_prepare_data
    cache = load_and_prepare_data()
    tfidf_vectorizer = load(MODELS_FILE)['tfidf_vectorizer']
    retrieval = evaluate_retrieval(
        svd, trainset, testset, cache['recipes_df'], cache['tfidf_matrix']
    )
    print('Retrieval:', json.dumps(retrieval, indent=2))

    matrix = cache['tfidf_matrix']
    clustering = {}
    clustering_file = PROJECT_ROOT / 'ML' / 'models' / 'clustering_model.joblib'
    if clustering_file.exists():
        clustering_model = load(clustering_file)
        clustering['optimal_k'] = int(clustering_model.get('optimal_k_cluster', 0))
        kmeans = clustering_model.get('kmeans_other_recipes')
        clustering['inertia'] = float(getattr(kmeans, 'inertia_', float('nan')))
    if 'category' in cache['recipes_df'].columns:
        clustering['category_distribution'] = {
            str(k): int(v) for k, v in
            cache['recipes_df']['category'].value_counts().items()
        }

    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'seed': SEED,
        'dataset': dataset,
        'split': split,
        'rating_prediction': rating_results,
        'retrieval': retrieval,
        'tfidf': {
            'vocabulary_size': int(len(tfidf_vectorizer.vocabulary_)),
            'ngram_range': list(tfidf_vectorizer.ngram_range),
            'matrix_shape': [int(matrix.shape[0]), int(matrix.shape[1])],
            'density': float(matrix.nnz / (matrix.shape[0] * matrix.shape[1])),
        },
        'clustering': clustering,
        'runtime_seconds': round(time.time() - started, 1),
    }
    OUTPUT.write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('Saved', OUTPUT)


if __name__ == '__main__':
    main()
