"""Calorie-aware re-ranking of hybrid (blend_rrf) candidates (ch.58 #2).

Users with liked recipes get the blend_rrf list (Item-CF + TF-IDF fused by
reciprocal rank fusion). When the web client asks for recipes close to a
per-meal calorie target, the fused candidates are re-ordered by

    combined_j = (1 - w) * s_j / max(s) + w * 1 / (1 + |c_j - T| / T)

where s_j is the fusion score, c_j the recipe calories per serving and T the
target. The calorie term is the same closeness as the cold-start profile
ranking (recommendations.recommend_for_new_user, which adds 2 * closeness).
The legacy svd_tfidf strategy uses the same formula with s_j = 1 / (k + rank)
(ch.71). w = 0 keeps the hybrid order; w = 1 orders by calories only. Recipes without
calories get closeness 0. The weight is chosen offline
(ML/src/evaluation/hybrid_calorie_tuning.py).
"""

import math


def calorie_closeness(calories, target):
    """1 / (1 + relative distance); 0 when calories are unknown."""
    if calories is None:
        return 0.0
    try:
        value = float(calories)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(value) or value < 0:
        return 0.0
    return 1.0 / (1.0 + abs(value - target) / target)


def rerank_by_calories(items, calories_of, target, weight):
    """Re-order ``items`` (dicts with 'id' and 'score', best first).

    ``calories_of(recipe_id)`` returns calories per serving or None. Ties keep
    the incoming order. Returns new dicts with 'score' set to the combined
    value and 'fusionScore' keeping the original.
    """
    if not items:
        return []
    if target is None or not target > 0:
        raise ValueError('target must be positive.')
    if not 0.0 <= weight <= 1.0:
        raise ValueError('weight must be from 0 to 1.')
    top = max(float(item['score']) for item in items)
    scale = top if top > 0 else 1.0
    scored = []
    for position, item in enumerate(items):
        closeness = calorie_closeness(calories_of(item['id']), target)
        combined = (1.0 - weight) * float(item['score']) / scale + weight * closeness
        scored.append((-combined, position, dict(item, score=combined, fusionScore=item['score'])))
    scored.sort(key=lambda entry: (entry[0], entry[1]))
    return [entry[2] for entry in scored]
