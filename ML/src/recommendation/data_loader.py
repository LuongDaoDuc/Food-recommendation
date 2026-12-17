import ast
import os
import pickle
import time
from collections import defaultdict
from datetime import datetime

import pandas as pd
from joblib import load
from scipy import sparse

from recipe_app.config import (
    CACHE_FILE, CONFIG, ENRICHMENT_FILE, EXTENDED_CATALOGUE_ENABLED,
    EXTENDED_CATALOGUE_FILE, EXTENDED_DEDUP_ENABLED, EXTENDED_DUPLICATES_FILE,
    EXTENDED_MISSING_LINES_FILE, EXTENDED_TFIDF_FILE, INGREDIENT_LINES_ENABLED,
    INGREDIENT_LINES_FILE, INTERACTIONS_FILE, DISH_TYPE_PHOTOS_ENABLED,
    MICRONUTRIENTS_ENABLED, MICRONUTRIENTS_FILE,
    PHOTO_FALLBACKS_ENABLED, PHOTO_FALLBACKS_FILE,
    MODELS_FILE, RECIPES_FILE, logger
)
from .recipe_extras import RecipeExtras
from .surprise_support import SURPRISE_AVAILABLE, SVD


def _parse_recipe_list(value):
    """Normalize a cached or CSV recipe list value without leaking raw strings."""
    if isinstance(value, list):
        return value, False
    if value is None:
        return [], False
    if not isinstance(value, str):
        if pd.api.types.is_scalar(value) and pd.isna(value):
            return [], False
        return [], True

    text = value.strip()
    if not text:
        return [], False
    if text.startswith("[") or text.endswith("]"):
        try:
            parsed = ast.literal_eval(text)
        except (ValueError, SyntaxError):
            return [], True
        if isinstance(parsed, list):
            return [str(item) for item in parsed if item is not None], False
        return [], True
    return [
        item.strip().strip("'\"")
        for item in text.split(",")
        if item.strip()
    ], False


def _normalize_recipe_list_columns(recipes_df):
    """Make ingredients and tags lists consistent after CSV or cache loading."""
    for column in ("ingredients", "tags"):
        if column not in recipes_df.columns:
            logger.warning("Recipe data is missing the '%s' column.", column)
            continue

        missing_count = int(recipes_df[column].isna().sum())
        normalized = []
        invalid_count = 0
        for value in recipes_df[column]:
            items, invalid = _parse_recipe_list(value)
            normalized.append(items)
            invalid_count += int(invalid)
        recipes_df[column] = normalized
        if missing_count:
            logger.warning(
                "Recipe data has %d missing values in '%s'.",
                missing_count, column
            )
        if invalid_count:
            logger.warning(
                "Could not parse %s values for %d recipe rows; those values "
                "were left empty.",
                column, invalid_count
            )
    return recipes_df


def load_recipe_enrichment(path=None):
    """Optional grams/servings/image table keyed by recipe id (None if absent).

    Kept out of data_cache.pkl so it can be rebuilt without reprocessing.
    """
    path = ENRICHMENT_FILE if path is None else path
    if not os.path.exists(path):
        logger.info("No recipe enrichment file at %s; grams/images disabled.", path)
        return None
    try:
        frame = pd.read_csv(path)
    except Exception:
        logger.warning("Could not read recipe enrichment %s.", path, exc_info=True)
        return None
    frame = frame.drop_duplicates('id').set_index('id')
    logger.info("Recipe enrichment loaded: %d recipes.", len(frame))
    return frame


EXTENDED_ENRICHMENT_COLUMNS = (
    'calories_kcal', 'fat_g', 'saturated_fat_g', 'cholesterol_mg', 'sodium_mg',
    'carbohydrate_g', 'fiber_g', 'sugar_g', 'protein_g', 'servings',
    'yield_text', 'image_url',
)
SOURCE_RAW = 'raw'
SOURCE_KAGGLE = 'kaggle'


def load_extended_catalogue(csv_path=None, tfidf_path=None):
    """Kaggle-only recipes and their TF-IDF rows, or None when absent/disabled."""
    if not EXTENDED_CATALOGUE_ENABLED:
        logger.info("Extended catalogue disabled (ML_EXTENDED_CATALOGUE=0).")
        return None
    csv_path = EXTENDED_CATALOGUE_FILE if csv_path is None else csv_path
    tfidf_path = EXTENDED_TFIDF_FILE if tfidf_path is None else tfidf_path
    if not (os.path.exists(csv_path) and os.path.exists(tfidf_path)):
        logger.info("No extended catalogue at %s; using the RAW catalogue only.", csv_path)
        return None
    # content_features is only the TF-IDF source text; its rows are precomputed.
    frame = pd.read_csv(csv_path, usecols=lambda column: column != 'content_features')
    matrix = sparse.load_npz(tfidf_path).tocsr()
    if matrix.shape[0] != len(frame):
        logger.warning(
            "Extended catalogue has %d rows but %d TF-IDF rows; ignored.",
            len(frame), matrix.shape[0],
        )
        return None
    frame = _normalize_recipe_list_columns(frame)
    return frame, matrix


def load_extended_duplicates(path=None):
    """Kaggle ids that copy a RAW recipe (find_extended_duplicates.py, ch.51);
    empty when the list is absent or ML_DEDUP_EXTENDED=0."""
    if not EXTENDED_DEDUP_ENABLED:
        logger.info("Extended-catalogue de-duplication disabled (ML_DEDUP_EXTENDED=0).")
        return frozenset()
    path = EXTENDED_DUPLICATES_FILE if path is None else path
    if not os.path.exists(path):
        logger.info("No extended duplicate list at %s; nothing dropped.", path)
        return frozenset()
    try:
        ids = pd.read_csv(path, usecols=['kaggle_id'])['kaggle_id']
    except Exception:
        logger.warning("Could not read extended duplicate list %s.", path, exc_info=True)
        return frozenset()
    return frozenset(int(i) for i in ids)


def load_extended_missing_lines(path=None):
    """{Kaggle id: ingredient lines lost by RecipeIngredientParts} from
    find_incomplete_ingredients.py (ch.53); empty when the file is absent."""
    path = EXTENDED_MISSING_LINES_FILE if path is None else path
    if not os.path.exists(path):
        logger.info("No missing-ingredient list at %s; Kaggle recipes treated as complete.", path)
        return {}
    try:
        frame = pd.read_csv(path, usecols=['id', 'missing_lines'])
    except Exception:
        logger.warning("Could not read missing-ingredient list %s.", path, exc_info=True)
        return {}
    return dict(zip(frame['id'].astype(int), frame['missing_lines'].astype(int)))


def merge_extended_catalogue(data_cache, extended, drop_ids=frozenset(), missing_lines=None):
    """Append Kaggle-only recipes to the catalogue, in place.

    The TF-IDF rows are stacked in the same order as the recipe rows (the
    content-based code indexes the matrix by row position). The recipes get
    popularity from their Kaggle ReviewCount and no interactions. Ids in
    drop_ids (Kaggle copies of RAW recipes) are left out. missing_lines
    ({id: n}) fills the missing_ingredient_lines column (0 elsewhere).
    """
    recipes_df = data_cache['recipes_df']
    if 'source' not in recipes_df.columns:
        recipes_df['source'] = SOURCE_RAW
    if 'missing_ingredient_lines' not in recipes_df.columns:
        recipes_df['missing_ingredient_lines'] = 0
    if extended is None:
        return data_cache
    frame, matrix = extended
    tfidf = data_cache['tfidf_matrix']
    if matrix.shape[1] != tfidf.shape[1]:
        logger.warning(
            "Extended TF-IDF has %d features, catalogue %d; extended catalogue ignored.",
            matrix.shape[1], tfidf.shape[1],
        )
        return data_cache
    copies = frame['id'].isin(drop_ids) if drop_ids else pd.Series(False, index=frame.index)
    data_cache['extended_duplicates_dropped'] = int(copies.sum())
    frame = frame[~frame['id'].isin(recipes_df['id']) & ~copies]
    matrix = matrix[frame.index.to_numpy()]
    recipe_columns = [c for c in frame.columns if c not in EXTENDED_ENRICHMENT_COLUMNS]
    missing_lines = missing_lines or {}
    added = frame[recipe_columns].assign(
        source=SOURCE_KAGGLE,
        missing_ingredient_lines=frame['id'].map(lambda i: missing_lines.get(int(i), 0)).astype(int),
    )
    data_cache['recipes_df'] = pd.concat([recipes_df, added], ignore_index=True)
    data_cache['tfidf_matrix'] = sparse.vstack([tfidf, matrix]).tocsr()
    data_cache['n_ratings_map'] = pd.concat([
        data_cache['n_ratings_map'],
        pd.Series(added['n_ratings'].to_numpy(), index=added['id'].to_numpy()),
    ])
    enrichment = frame.set_index('id')[
        [c for c in EXTENDED_ENRICHMENT_COLUMNS if c in frame.columns]
    ]
    current = data_cache.get('enrichment_df')
    data_cache['enrichment_df'] = (
        enrichment if current is None else pd.concat([current, enrichment])
    )
    logger.info(
        "Extended catalogue merged: %d Kaggle-only recipes (%d copies of RAW recipes dropped).",
        len(added), data_cache['extended_duplicates_dropped'],
    )
    return data_cache


def load_and_prepare_data(use_cache=CONFIG['use_cache'], cache_file=None):
    """Load recipe/interaction data, the optional enrichment table and the
    optional extended (Kaggle-only) catalogue."""
    data_cache = _load_core_data(use_cache, cache_file)
    data_cache['enrichment_df'] = load_recipe_enrichment()
    data_cache['recipe_extras'] = RecipeExtras(
        INGREDIENT_LINES_FILE if INGREDIENT_LINES_ENABLED else None,
        PHOTO_FALLBACKS_FILE if PHOTO_FALLBACKS_ENABLED else None,
        dish_type_photos=DISH_TYPE_PHOTOS_ENABLED,
        micronutrients_path=MICRONUTRIENTS_FILE if MICRONUTRIENTS_ENABLED else None)
    if data_cache.get('tfidf_matrix') is None:
        # Without catalogue TF-IDF rows the extended rows could not be aligned.
        logger.warning("No TF-IDF matrix in the data cache; extended catalogue skipped.")
        return merge_extended_catalogue(data_cache, None)
    return merge_extended_catalogue(
        data_cache, load_extended_catalogue(), load_extended_duplicates(),
        load_extended_missing_lines())


def _load_core_data(use_cache, cache_file):
    """Load recipe and interaction data, normalize fields, and apply caching."""
    cache_file = CACHE_FILE if cache_file is None else cache_file
    if use_cache and os.path.exists(cache_file):
        logger.info("Attempting to load data from cache: %s", cache_file)
        try:
            with open(cache_file, 'rb') as cache_stream:
                data_cache = pickle.load(cache_stream)
            required_keys = [
                'recipes_df', 'interactions_df', 'user_item_map', 'svd_model',
                'tfidf_vectorizer', 'tfidf_matrix', 'n_ratings_map'
            ]
            if all(key in data_cache for key in required_keys):
                logger.info("Cache loaded successfully.")
                if (
                    SURPRISE_AVAILABLE
                    and not isinstance(data_cache['svd_model'], SVD)
                ):
                    logger.warning(
                        "Cached SVD model type may be stale or incompatible."
                    )
                data_cache['recipes_df'] = _normalize_recipe_list_columns(
                    data_cache['recipes_df']
                )
                return data_cache
            logger.warning("Cache missing required keys; reprocessing.")
        except Exception:
            logger.warning("Cache invalid; reprocessing.", exc_info=True)

    logger.info("Loading and processing data from scratch...")
    start_time = time.time()
    for file_path in (RECIPES_FILE, INTERACTIONS_FILE, MODELS_FILE):
        if not os.path.exists(file_path):
            logger.error("Core file missing: %s", file_path)
            raise FileNotFoundError(
                "Core file missing: {}".format(file_path)
            )

    recipes_df = pd.read_csv(RECIPES_FILE)
    interactions_df = pd.read_csv(INTERACTIONS_FILE)
    interactions_df['user_id'] = interactions_df['user_id'].astype(str)

    if 'content_features' not in recipes_df.columns:
        logger.error(
            "'content_features' is mandatory in recipes_processed.csv."
        )
        required_text_columns = (
            'name', 'description', 'ingredients_text', 'tags_text'
        )
        if all(column in recipes_df.columns for column in required_text_columns):
            logger.warning("Re-creating 'content_features'.")
            recipes_df['content_features'] = (
                recipes_df['name'].fillna('') + ' '
                + recipes_df['description'].fillna('') + ' '
                + recipes_df['ingredients_text'].fillna('') + ' '
                + recipes_df['tags_text'].fillna('')
            )
        else:
            raise ValueError(
                "'content_features' and its source columns are missing."
            )

    recipes_df = _normalize_recipe_list_columns(recipes_df)
    popularity = interactions_df['recipe_id'].value_counts()
    recipes_df['n_ratings'] = (
        recipes_df['id'].map(popularity).fillna(0).astype(int)
    )
    n_ratings_map = recipes_df.set_index('id')['n_ratings']

    user_item_map = defaultdict(set)
    for _, row in interactions_df.iterrows():
        user_item_map[str(row['user_id'])].add(row['recipe_id'])

    models = load(MODELS_FILE)
    tfidf_vectorizer = models['tfidf_vectorizer']
    tfidf_matrix = tfidf_vectorizer.transform(recipes_df['content_features'])
    logger.info("Data loaded/processed in %.2fs.", time.time() - start_time)

    data_cache = {
        'recipes_df': recipes_df,
        'interactions_df': interactions_df,
        'user_item_map': user_item_map,
        'svd_model': models['svd_model'],
        'tfidf_vectorizer': tfidf_vectorizer,
        'tfidf_matrix': tfidf_matrix,
        'n_ratings_map': n_ratings_map,
        'cache_time': datetime.now(),
    }
    if use_cache:
        try:
            os.makedirs(os.path.dirname(cache_file), exist_ok=True)
            with open(cache_file, 'wb') as cache_stream:
                pickle.dump(data_cache, cache_stream)
            logger.info("Cache saved to %s", cache_file)
        except Exception:
            logger.error("Error saving cache.", exc_info=True)
    return data_cache
