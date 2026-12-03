"""Item-based collaborative filtering on implicit positive feedback.

A rating >= ``positive_threshold`` is treated as a positive interaction.
With the binary user x item matrix X, item-item cosine similarity is

    sim(i, j) = (X^T X)_ij / (||x_i|| * ||x_j||)

where ||x_i|| = sqrt(number of users who liked i). The score of a candidate
item j for a set of liked (seed) items S is the sum of sim(i, j) over i in S.
The full item-item matrix is never materialised: the score vector is
computed as X^T (X q) / ||x_j|| with q_i = 1 / ||x_i|| for i in S, which costs
two sparse matrix-vector products per request.

Generalised form (ch.57, tuned by evaluation/retrieval_tuning.py):

    s_j = deg_j^-b * sum_u X_uj * deg_u^-u * sum_{i in S} X_ui * deg_i^-a

with deg_i = users who liked i and deg_u = items user u liked. The defaults
a = b = 0.5, u = 0 are the cosine form above (identical scores).

Also provides reciprocal rank fusion (RRF) used to blend candidate lists.
"""

import numpy as np
import pandas as pd
from scipy import sparse

DEFAULT_POSITIVE_THRESHOLD = 4
RRF_K = 60


class ItemCF:
    """Item-item cosine CF over positive interactions."""

    def __init__(self, interactions, positive_threshold=DEFAULT_POSITIVE_THRESHOLD,
                 seed_exponent=0.5, user_exponent=0.0, target_exponent=0.5):
        """``interactions``: DataFrame with user_id, recipe_id, rating.

        The exponents are a, u, b of the generalised score (module docstring).
        """
        positives = interactions.loc[
            interactions['rating'] >= positive_threshold, ['user_id', 'recipe_id']
        ].drop_duplicates()
        user_codes, _ = pd.factorize(positives['user_id'].astype(str))
        item_codes, item_ids = pd.factorize(positives['recipe_id'])
        self.item_ids = np.asarray(item_ids)
        self.item_index = pd.Series(np.arange(len(item_ids)), index=item_ids)
        n_users = int(user_codes.max()) + 1 if len(user_codes) else 0
        self.matrix = sparse.csr_matrix(
            (np.ones(len(positives), dtype=np.float32), (user_codes, item_codes)),
            shape=(n_users, len(item_ids)),
        )
        self.matrix_t = self.matrix.T.tocsr()
        counts = np.asarray(self.matrix.sum(axis=0)).ravel()
        self.item_norm = np.sqrt(counts).astype(np.float32)
        self.item_degree = counts.astype(np.float32)
        user_counts = np.asarray(self.matrix.sum(axis=1)).ravel().astype(np.float32)
        self.seed_exponent = float(seed_exponent)
        self.user_exponent = float(user_exponent)
        self.target_exponent = float(target_exponent)
        with np.errstate(divide='ignore'):
            self._seed_weight = np.where(counts > 0, self.item_degree ** -self.seed_exponent, 0.0).astype(np.float32)
            self._target_weight = np.where(counts > 0, self.item_degree ** -self.target_exponent, 0.0).astype(np.float32)
            self._user_weight = np.where(user_counts > 0, user_counts ** -self.user_exponent, 0.0).astype(np.float32)
        self.positive_threshold = positive_threshold
        self.n_users = n_users
        self.n_positive = int(len(positives))

    @property
    def n_items(self):
        return len(self.item_ids)

    def scores(self, seed_item_ids):
        """Return a dense score vector over ``self.item_ids`` (or None)."""
        seed_cols = [
            int(self.item_index[i]) for i in seed_item_ids if i in self.item_index.index
        ]
        if not seed_cols:
            return None
        query = np.zeros(self.n_items, dtype=np.float32)
        query[seed_cols] = self._seed_weight[seed_cols]
        user_weights = (self.matrix @ query) * self._user_weight
        scores = (self.matrix_t @ user_weights) * self._target_weight
        scores[seed_cols] = 0.0
        return scores

    def recommend(self, seed_item_ids, top_n, exclude=()):
        """Return ``{recipe_id: score}`` for the top-N items, best first."""
        scores = self.scores(seed_item_ids)
        if scores is None:
            return {}
        exclude = set(exclude) | set(seed_item_ids)
        n_take = min(self.n_items, top_n + len(exclude))
        top = np.argpartition(-scores, n_take - 1)[:n_take] if n_take else []
        top = sorted(top, key=lambda col: -scores[col])
        result = {}
        for col in top:
            if scores[col] <= 0:
                break
            item = self.item_ids[col]
            item = int(item) if isinstance(item, (np.integer, int)) else item
            if item in exclude:
                continue
            result[item] = float(scores[col])
            if len(result) >= top_n:
                break
        return result


def reciprocal_rank_fusion(ranked_lists, k=RRF_K, weights=None):
    """Fuse ranked ID lists: score(d) = sum_l w_l / (k + rank_l(d)), rank from 1."""
    weights = weights or [1.0] * len(ranked_lists)
    fused = {}
    for weight, ranked in zip(weights, ranked_lists):
        for rank, item in enumerate(ranked, start=1):
            fused[item] = fused.get(item, 0.0) + weight / (k + rank)
    return dict(sorted(fused.items(), key=lambda pair: -pair[1]))
