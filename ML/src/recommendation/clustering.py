"""Clustering of recipes whose tags map to no meal category ("other").

Shared by the preprocessing pipeline and ML/src/evaluation/cluster_other_recipes.py
so the saved model, the chosen k and the reported silhouette/elbow numbers all
come from the same code path.

Features (unchanged from the original pipeline):
    0.6 * TF-IDF(ingredients, 100 terms, common ingredients removed, sublinear tf)
  + 0.3 * TF-IDF(tags, 50 terms)
  + 0.1 * StandardScaler(minutes, calories, total_fat_pdv, sugar_pdv, protein_pdv)

Selection rule: k with the highest mean silhouette over fixed random samples.
The elbow point (largest distance from the inertia curve to the chord between
its end points) is reported alongside but does not decide k.
"""

import numpy as np
from scipy.sparse import csr_matrix, hstack
from sklearn.cluster import MiniBatchKMeans
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import silhouette_score
from sklearn.preprocessing import StandardScaler

COMMON_INGREDIENTS_TO_FILTER = {'salt', 'pepper', 'butter', 'water', 'oil', 'garlic', 'onion'}
NUMERIC_FEATURES = ['minutes', 'calories', 'total_fat_pdv', 'sugar_pdv', 'protein_pdv']
WEIGHTS = {'ingredients': 0.6, 'tags': 0.3, 'numeric': 0.1}
SEED = 42
K_RANGE = range(2, 11)
SILHOUETTE_SAMPLE = 10000
SILHOUETTE_SEEDS = (42, 43, 44)


def ingredient_text(items):
    if not isinstance(items, list):
        return ''
    return ' '.join(
        str(item).lower() for item in items
        if str(item).lower() not in COMMON_INGREDIENTS_TO_FILTER
    )


def tag_text(items):
    if not isinstance(items, list):
        return ''
    return ' '.join(str(tag).lower() for tag in items if isinstance(tag, str))


def numeric_frame(frame):
    data = frame[NUMERIC_FEATURES].apply(lambda col: col.astype(float))
    return data.fillna(data.median())


def combine(ingredient_matrix, tag_matrix, numeric_scaled):
    return hstack([
        WEIGHTS['ingredients'] * ingredient_matrix,
        WEIGHTS['tags'] * tag_matrix,
        WEIGHTS['numeric'] * csr_matrix(numeric_scaled),
    ]).tocsr().astype('float32')


def fit_features(frame):
    """Fit the vectorizers/scaler on ``frame`` and return (X, components)."""
    ing_vec = TfidfVectorizer(max_features=100, stop_words='english',
                              dtype=np.float32, sublinear_tf=True)
    tag_vec = TfidfVectorizer(max_features=50, dtype=np.float32)
    scaler = StandardScaler()
    matrix = combine(
        ing_vec.fit_transform(frame['ingredients'].apply(ingredient_text)),
        tag_vec.fit_transform(frame['tags'].apply(tag_text)),
        scaler.fit_transform(numeric_frame(frame)).astype('float32'),
    )
    return matrix, {
        'ingredient_vectorizer_cluster': ing_vec,
        'tag_vectorizer_cluster': tag_vec,
        'scaler_cluster': scaler,
    }


def transform_features(frame, components):
    """Featurize ``frame`` with already fitted components."""
    return combine(
        components['ingredient_vectorizer_cluster'].transform(
            frame['ingredients'].apply(ingredient_text)),
        components['tag_vectorizer_cluster'].transform(frame['tags'].apply(tag_text)),
        components['scaler_cluster'].transform(numeric_frame(frame)).astype('float32'),
    )


def make_kmeans(k):
    return MiniBatchKMeans(n_clusters=k, batch_size=1024, n_init=3, random_state=SEED)


def silhouette_stats(matrix, labels):
    if len(set(labels)) < 2:
        return None, None
    size = min(SILHOUETTE_SAMPLE, matrix.shape[0])
    scores = [
        float(silhouette_score(matrix, labels, sample_size=size, random_state=seed))
        for seed in SILHOUETTE_SEEDS
    ]
    return float(np.mean(scores)), float(np.std(scores))


def evaluate_k(matrix, k_values=K_RANGE):
    rows = []
    for k in k_values:
        model = make_kmeans(k)
        labels = model.fit_predict(matrix)
        mean, std = silhouette_stats(matrix, labels)
        rows.append({
            'k': int(k), 'inertia': float(model.inertia_),
            'silhouette_mean': mean, 'silhouette_std': std,
            'smallest_cluster': int(np.bincount(labels).min()),
        })
    return rows


def evaluate_k_full_kmeans(matrix, k_values=K_RANGE):
    """Robustness check: full-batch KMeans (n_init=10) instead of MiniBatch."""
    from sklearn.cluster import KMeans

    dense = matrix.toarray()  # ~21k x 150 floats; dense Lloyd is much faster
    rows = []
    for k in k_values:
        model = KMeans(n_clusters=k, n_init=10, random_state=SEED)
        labels = model.fit_predict(dense)
        mean, std = silhouette_stats(matrix, labels)
        rows.append({'k': int(k), 'inertia': float(model.inertia_),
                     'silhouette_mean': mean, 'silhouette_std': std})
    return rows


def elbow_k(rows):
    """k whose (k, inertia) point is farthest from the chord of the curve."""
    ks = np.array([r['k'] for r in rows], dtype=float)
    inertia = np.array([r['inertia'] for r in rows], dtype=float)
    x = (ks - ks[0]) / (ks[-1] - ks[0])
    y = (inertia - inertia[-1]) / (inertia[0] - inertia[-1])
    distance = np.abs(x + y - 1) / np.sqrt(2)  # distance to the line y = 1 - x
    return int(ks[int(np.argmax(distance))])


def best_silhouette_k(rows):
    return max(rows, key=lambda r: r['silhouette_mean'] or -1)['k']
