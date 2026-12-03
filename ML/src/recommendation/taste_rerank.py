"""Taste-aware re-ranking of hybrid candidates (ch.76, audit M4).

Users with liked recipes get the hybrid list. Diet, excluded ingredients and
cooking time filter it, but their favourite cuisines and ingredients had no
effect: only the cold-start top-up used them. The candidates are now re-ordered
by

    combined_j = (1 - w) * s_j / max(s) + w * taste_j

where s_j is the score so far (fusion score, or the calorie re-ranking score
when a calorie target is set) and taste_j is the share of the stated
preferences that recipe j matches. The matching rules and the 2:1 weight of a
cuisine to an ingredient are those of the cold-start ranking
(recommendations.recommend_for_new_user). No new candidates are added. w = 0,
or a user without preferences, keeps the order. The weight is chosen offline
(ML/src/evaluation/hybrid_taste_tuning.py).
"""


from recommendation.cuisines import cuisines_of


def taste_match(tags, ingredients, cuisines, favourites,
                cuisine_score, ingredient_score):
    """0-1 share of the stated preferences that a recipe matches.

    One matching cuisine is enough (ch.83): someone who likes four cuisines
    does not want only the recipes that belong to all four.
    """
    total = cuisine_score * bool(cuisines) + ingredient_score * len(favourites)
    if total <= 0:
        return 0.0
    items = [str(item).lower() for item in ingredients]
    matched = cuisine_score * (
        not cuisines_of(tags).isdisjoint(cuisines)
    ) + ingredient_score * sum(
        any(favourite in item for item in items) for favourite in favourites
    )
    return matched / total


def rerank_by_taste(items, taste_of, weight):
    """Re-order ``items`` (dicts with 'id' and 'score', best first).

    ``taste_of(recipe_id)`` returns 0-1. Ties keep the incoming order.
    """
    if not 0.0 <= weight <= 1.0:
        raise ValueError('weight must be from 0 to 1.')
    if not items:
        return []
    top = max(float(item['score']) for item in items)
    scale = top if top > 0 else 1.0
    scored = [
        ((1.0 - weight) * float(item['score']) / scale + weight * taste_of(item['id']), item)
        for item in items
    ]
    scored.sort(key=lambda entry: -entry[0])  # stable
    return [dict(item, score=score) for score, item in scored]
