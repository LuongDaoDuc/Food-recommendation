import numpy as np
import pandas as pd
from sklearn.metrics.pairwise import cosine_similarity

from recipe_app.config import CONFIG, logger
from recommendation.cuisines import cuisines_of
from .dedup import normalized_name
from .surprise_support import (
    SURPRISE_AVAILABLE, PredictionImpossible
)


def content_based_recommendation(seed_recipe_ids, recipes_df, tfidf_matrix,
                                 top_n):
    """Generate content-based recommendations from seed recipe IDs."""
    if not isinstance(seed_recipe_ids, list):
        seed_recipe_ids = [seed_recipe_ids]
    seed_indices = recipes_df.index[
        recipes_df['id'].isin(seed_recipe_ids)
    ].tolist()
    if not seed_indices:
        return {}

    seed_vectors = tfidf_matrix[seed_indices]
    similarities = cosine_similarity(seed_vectors, tfidf_matrix)
    aggregate_similarities = similarities.max(axis=0)
    sorted_indices = np.argsort(aggregate_similarities)[::-1]

    recommendations = {}
    for index in sorted_indices:
        recipe_id = recipes_df.iloc[index]['id']
        if recipe_id not in seed_recipe_ids:
            recommendations[recipe_id] = aggregate_similarities[index]
            if len(recommendations) >= top_n:
                break
    return recommendations


def hybrid_recommendations(user_id, seed_recipe_ids, data_cache, n_recs):
    """Generate hybrid collaborative/content-based recommendations."""
    user_id = str(user_id)
    recipes_df = data_cache['recipes_df']
    svd_model = data_cache['svd_model']
    tfidf_matrix = data_cache['tfidf_matrix']
    user_item_map = data_cache['user_item_map']
    n_ratings_map = data_cache['n_ratings_map']

    candidates = content_based_recommendation(
        seed_recipe_ids,
        recipes_df,
        tfidf_matrix,
        top_n=CONFIG['content_based_candidates'],
    )
    rated_items = user_item_map.get(user_id, set())
    candidate_ids = [
        recipe_id for recipe_id in candidates if recipe_id not in rated_items
    ]

    if len(candidate_ids) < n_recs:
        num_needed = n_recs - len(candidate_ids) + 20
        popular_unrated = [
            recipe_id
            for recipe_id in n_ratings_map.sort_values(
                ascending=False
            ).index
            if recipe_id not in rated_items and recipe_id not in candidate_ids
        ][:num_needed]
        candidate_ids.extend(popular_unrated)
        candidate_ids = list(set(candidate_ids))

    if not candidate_ids:
        logger.warning(
            "No hybrid candidates for user %s; using popular fallback.",
            user_id
        )
        fallback_ids = n_ratings_map.sort_values(
            ascending=False
        )
        fallback_ids = fallback_ids[
            ~fallback_ids.index.isin(rated_items)
        ].head(n_recs).index
        recipe_details = recipes_df.set_index('id')
        return [
            _recommendation_from_row(
                recipe_details.loc[recipe_id],
                n_ratings_map.get(recipe_id, 0)
            )
            for recipe_id in fallback_ids
            if recipe_id in recipe_details.index
        ]

    scored_candidates = []
    for recipe_id in candidate_ids:
        collaborative_score = CONFIG['default_cf_score']
        if SURPRISE_AVAILABLE and svd_model:
            try:
                collaborative_score = svd_model.predict(
                    uid=user_id, iid=recipe_id
                ).est
            except PredictionImpossible:
                pass
            except Exception:
                logger.debug(
                    "SVD prediction failed for user %s, recipe %s.",
                    user_id, recipe_id, exc_info=True
                )

        content_score = 1 + candidates.get(recipe_id, 0) * 4
        hybrid_score = (
            CONFIG['hybrid_alpha'] * collaborative_score
            + (1 - CONFIG['hybrid_alpha']) * content_score
        )
        scored_candidates.append((recipe_id, hybrid_score))

    scored_candidates.sort(key=lambda result: result[1], reverse=True)
    recipe_details = recipes_df.set_index('id')
    recommendations = []
    for recipe_id, score in scored_candidates[:n_recs]:
        if recipe_id not in recipe_details.index:
            logger.warning(
                "Recipe ID %s is missing from recipe data.", recipe_id
            )
            continue
        recommendations.append(
            _recommendation_from_row(recipe_details.loc[recipe_id], score)
        )
    return recommendations


def _recipe_calories(recipe_row):
    """Return a recipe's calorie value, or None when unavailable."""
    calories = pd.to_numeric(recipe_row.get('calories'), errors='coerce')
    return float(calories) if pd.notna(calories) else None


def _recommendation_from_row(recipe_row, score):
    ingredients = recipe_row.get('ingredients')
    # Rows taken from ``recipes_df.set_index('id')`` carry the ID as the
    # Series name instead of an 'id' field.
    recipe_id = recipe_row['id'] if 'id' in recipe_row.index else recipe_row.name
    return {
        'id': recipe_id,
        'name': recipe_row.get('name'),
        'score': score,
        'minutes': recipe_row.get('minutes'),
        'ingredients': ingredients[:3] if isinstance(ingredients, list) else [],
        'calories': _recipe_calories(recipe_row),
    }


MACRO_PDV_COLUMNS = ('protein_pdv', 'total_fat_pdv', 'carbohydrates_pdv')
# Food.com %DV references (US FDA labels before 2016), grams per 100 %.
MACRO_PDV_GRAMS = {'protein_pdv': 50, 'total_fat_pdv': 65, 'carbohydrates_pdv': 300}
MACRO_KCAL_PER_G = {'protein_pdv': 4, 'total_fat_pdv': 9, 'carbohydrates_pdv': 4}


def macro_energy_shares(recipes_df):
    """Protein/fat/carbohydrate shares of each recipe's macro energy."""
    kcal = pd.DataFrame({
        column: pd.to_numeric(recipes_df[column], errors='coerce').fillna(0)
        / 100 * MACRO_PDV_GRAMS[column] * MACRO_KCAL_PER_G[column]
        for column in MACRO_PDV_COLUMNS
    }, index=recipes_df.index)
    total = kcal.sum(axis=1)
    return kcal.div(total.where(total > 0), axis=0)


def macro_fit(recipes_df, target_shares):
    """1 - half the L1 distance between recipe and target macro shares (0-1)."""
    shares = macro_energy_shares(recipes_df)
    distance = sum(
        (shares[column] - target_shares[key]).abs()
        for column, key in zip(MACRO_PDV_COLUMNS, ('protein', 'fat', 'carbohydrate'))
    )
    return (1 - distance / 2).fillna(0).clip(lower=0)


def recommend_for_new_user(profile, recipes_df, n_ratings_map, n_recs,
                           target_calories_per_meal=None,
                           strict_dietary_filters=False,
                           target_macro_shares=None):
    """Rank recipes using profile preferences and optional calorie relevance.

    target_macro_shares ({'protein', 'fat', 'carbohydrate'} fractions of
    energy) adds CONFIG['new_user_macro_fit_weight'] * macro_fit so that
    recipes whose macro split is close to the day's target rank higher.
    """
    logger.info(
        "Generating recommendations for new user: %s",
        profile['username']
    )
    filtered_df = recipes_df.copy()

    if target_calories_per_meal is not None:
        try:
            target_calories_per_meal = float(target_calories_per_meal)
        except (TypeError, ValueError):
            raise ValueError(
                "target_calories_per_meal must be a positive number."
            )
        if (
            not np.isfinite(target_calories_per_meal)
            or target_calories_per_meal <= 0
        ):
            raise ValueError(
                "target_calories_per_meal must be a positive number."
            )

    for preference, selected in profile.get(
        'dietary_preferences', {}
    ).items():
        if not selected:
            continue
        if preference not in filtered_df.columns:
            logger.warning(
                "Dietary data is unavailable for preference '%s'.",
                preference
            )
            if strict_dietary_filters:
                return []
            continue
        if filtered_df[preference].dtype == bool:
            filtered_df = filtered_df[filtered_df[preference] == True]
        else:
            try:
                matches = pd.to_numeric(
                    filtered_df[preference], errors='raise'
                ) == 1.0
                filtered_df = filtered_df[matches]
            except (TypeError, ValueError):
                logger.warning(
                    "Cannot filter on non-boolean dietary column '%s'.",
                    preference
                )
                if strict_dietary_filters:
                    return []

    max_cook_time = profile.get('max_cook_time')
    if max_cook_time is not None and 'minutes' in filtered_df.columns:
        filtered_df = filtered_df[filtered_df['minutes'] <= max_cook_time]

    if filtered_df.empty and strict_dietary_filters:
        logger.warning(
            "No recipes match the user's dietary and cooking-time filters."
        )
        return []
    if filtered_df.empty:
        logger.warning(
            "No recipes matched preferences; falling back to all recipes."
        )
        filtered_df = recipes_df.copy()

    if strict_dietary_filters and target_calories_per_meal is not None:
        if 'calories' not in filtered_df.columns:
            logger.warning("Recipe calorie data is unavailable.")
            return []
        calorie_values = pd.to_numeric(
            filtered_df['calories'], errors='coerce'
        )
        filtered_df = filtered_df[calorie_values.notna()]
        if filtered_df.empty:
            logger.warning("No filtered recipes have usable calorie data.")
            return []

    scores = pd.Series(0.0, index=filtered_df.index, dtype=float)
    if target_calories_per_meal is not None:
        if 'calories' in filtered_df.columns:
            recipe_calories = pd.to_numeric(
                filtered_df['calories'], errors='coerce'
            )
            calorie_distance = (
                (recipe_calories - target_calories_per_meal).abs()
                / target_calories_per_meal
            )
            scores += (1 / (1 + calorie_distance)).fillna(0) * 2
        else:
            logger.warning(
                "Recipe calorie data is unavailable; using other preferences."
            )

    if (
        target_macro_shares is not None
        and set(MACRO_PDV_COLUMNS) <= set(filtered_df.columns)
    ):
        scores += CONFIG['new_user_macro_fit_weight'] * macro_fit(
            filtered_df, target_macro_shares
        )

    cuisines = set(profile.get('preferred_cuisines', []))
    if cuisines and ('_cuisines' in filtered_df.columns or 'tags' in filtered_df.columns):
        # Whole tags (ch.83). A recipe of several favourite cuisines counts
        # once, so it does not crowd out the others.
        of_recipe = (
            filtered_df['_cuisines'] if '_cuisines' in filtered_df.columns
            else filtered_df['tags'].map(cuisines_of)
        )
        mask = of_recipe.map(lambda found: not cuisines.isdisjoint(found)).astype(bool)
        scores[mask] += CONFIG['new_user_cuisine_score']

    for ingredient in profile.get('favorite_ingredients', []):
        if 'ingredients' in filtered_df.columns:
            mask = filtered_df['ingredients'].apply(
                lambda items: isinstance(items, list)
                and any(
                    ingredient in str(item).lower() for item in items
                )
            )
            scores[mask] += CONFIG['new_user_ingredient_score']

    popularity = (
        filtered_df['id'].map(n_ratings_map).fillna(0)
        .apply(lambda count: np.log1p(count)
               * CONFIG['new_user_popularity_bonus_factor'])
    )
    scores += popularity.values
    filtered_df['recommendation_score'] = scores
    ranked = filtered_df.sort_values('recommendation_score', ascending=False)
    if 'name' in ranked.columns:
        # One recipe per normalized name (ch.51): the best-ranked one is kept.
        # The pool is widened so the list is not shortened by duplicates.
        pool = ranked.head(n_recs * 6)
        ranked = pool[~pool['name'].map(normalized_name).duplicated()]
    top_recipes = ranked.head(n_recs * 2)

    recommendations = []
    if 'category' in top_recipes.columns and not top_recipes[
        'category'
    ].isnull().all():
        seen_categories = set()
        for _, row in top_recipes.iterrows():
            if len(recommendations) >= n_recs:
                break
            category = row.get('category')
            if category not in seen_categories or len(recommendations) < n_recs / 2:
                recommendations.append(
                    _recommendation_from_row(
                        row, row['recommendation_score']
                    )
                )
                if category:
                    seen_categories.add(category)
        if len(recommendations) < n_recs:
            seen_ids = {item['id'] for item in recommendations}
            for _, row in top_recipes.iterrows():
                if len(recommendations) >= n_recs:
                    break
                if row['id'] not in seen_ids:
                    recommendations.append(
                        _recommendation_from_row(
                            row, row['recommendation_score']
                        )
                    )
                    seen_ids.add(row['id'])
    else:
        for _, row in top_recipes.head(n_recs).iterrows():
            recommendations.append(
                _recommendation_from_row(row, row['recommendation_score'])
            )

    if not recommendations:
        if strict_dietary_filters:
            return []
        logger.info("Using popular fallback for new-user recommendations.")
        popular_ids = n_ratings_map.sort_values(
            ascending=False
        ).head(n_recs).index
        recipe_details = recipes_df.set_index('id')
        for recipe_id in popular_ids:
            if recipe_id in recipe_details.index:
                recommendations.append(
                    _recommendation_from_row(
                        recipe_details.loc[recipe_id],
                        n_ratings_map.get(recipe_id, 0)
                    )
                )
    return recommendations
