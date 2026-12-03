# retrain_models.py
import os
import sys
from pathlib import Path

import pandas as pd
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from surprise import SVD, Dataset, Reader
from surprise.model_selection import train_test_split
from surprise import accuracy as surprise_accuracy # aliased to avoid conflict
from joblib import dump, load

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (
    PROJECT_ROOT / "data" / "Scripts",
    PROJECT_ROOT / "ML" / "src",
):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recipe_app.config import (
    CACHE_FILE, CONFIG, DB_ENGINE, INTERACTIONS_FILE, MODELS_DIR, MODELS_FILE,
    RECIPES_FILE, logger
)
from recipe_app.database import DB_ERROR_TYPES, get_db_connection

# --- Configuration ---
INITIAL_INTERACTIONS_FILE = INTERACTIONS_FILE
OUTPUT_MODEL_FILE = MODELS_FILE
CACHE_FILE_TO_DELETE = CACHE_FILE

def load_interactions_from_db():
    """Load new interactions from the configured application database."""
    conn = None
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT user_id, recipe_id, rating FROM interactions"
        )
        rows = cursor.fetchall()
        interactions_from_db = pd.DataFrame(
            rows, columns=("user_id", "recipe_id", "rating")
        )
        logger.info(f"Loaded {len(interactions_from_db)} new interactions from DB.")
        # Ensure user_id is string for consistency with SVD model and initial interactions
        if not interactions_from_db.empty:
            interactions_from_db['user_id'] = interactions_from_db['user_id'].astype(str)
        return interactions_from_db
    except DB_ERROR_TYPES as e:
        logger.error(f"Database error loading interactions: {e}", exc_info=True)
        return pd.DataFrame()
    finally:
        if conn:
            conn.close()

def load_backend_ratings():
    """Load ratings stored by the NestJS Backend (PostgreSQL ``app`` schema).

    Returns an empty frame when PostgreSQL is not configured or the table is
    not migrated yet, so retraining keeps working with the legacy sources.
    """
    if DB_ENGINE != 'postgresql':
        logger.info("PostgreSQL not configured; skipping Backend ratings.")
        return pd.DataFrame(columns=("user_id", "recipe_id", "rating"))
    conn = None
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            'SELECT user_id::text, recipe_id, rating FROM "app"."recipe_ratings"'
        )
        frame = pd.DataFrame(
            cursor.fetchall(), columns=("user_id", "recipe_id", "rating")
        )
        logger.info(f"Loaded {len(frame)} Backend ratings from app.recipe_ratings.")
        return frame
    except DB_ERROR_TYPES as e:
        logger.warning(f"Backend ratings unavailable ({type(e).__name__}); skipping.")
        return pd.DataFrame(columns=("user_id", "recipe_id", "rating"))
    finally:
        if conn:
            conn.close()


def retrain_svd_model_on_combined_data(interactions_df):
    """
    Retrain the SVD model using Surprise on the combined dataset.
    Includes a train-test split for evaluation before full training.
    """
    logger.info("Retraining SVD model on combined data...")
    if interactions_df.empty or len(interactions_df) < 10: # Min items for splitting
        logger.warning("Not enough interaction data to retrain SVD model.")
        return None

    reader = Reader(rating_scale=(1, 5))
    data = Dataset.load_from_df(interactions_df[['user_id', 'recipe_id', 'rating']], reader)

    logger.info("Performing train-test split for SVD model evaluation...")
    trainset, testset = train_test_split(data, test_size=0.2, random_state=42)
    svd_model_eval = SVD(**CONFIG['svd_params'])
    svd_model_eval.fit(trainset)
    predictions = svd_model_eval.test(testset)
    rmse = surprise_accuracy.rmse(predictions) # Use aliased import
    logger.info(f"Retrained SVD Model RMSE on test set: {rmse:.4f}")

    logger.info("Retraining SVD model on the full combined dataset for saving...")
    full_trainset = data.build_full_trainset()
    svd_model_final = SVD(**CONFIG['svd_params'])
    svd_model_final.fit(full_trainset)
    logger.info("SVD model retraining complete.")
    return svd_model_final

def update_or_refit_tfidf_vectorizer(recipes_df):
    """
    Loads an existing TF-IDF vectorizer. If recipe content has significantly changed
    or the vectorizer is missing, it refits a new one.
    Assumes recipes_df contains the 'content_features' column.
    """
    logger.info("Handling TF-IDF vectorizer for retraining...")
    try:
        if os.path.exists(OUTPUT_MODEL_FILE):
            old_models = load(OUTPUT_MODEL_FILE)
            if 'tfidf_vectorizer' in old_models and old_models['tfidf_vectorizer'] is not None:
                logger.info("Loaded existing TF-IDF vectorizer. Not refitting unless recipes changed significantly (manual trigger).")
                # For simplicity, we're not auto-detecting "significant change" here.
                # In a production system, you might have a flag or versioning for recipe data.
                return old_models['tfidf_vectorizer']
        logger.info("No existing TF-IDF found or flagged for refit. Refitting TF-IDF vectorizer.")

        if 'content_features' not in recipes_df.columns:
            logger.error("'content_features' column missing in recipes_df. Cannot fit TF-IDF.")
            # Attempt to create it if underlying text columns are present
            if 'name' in recipes_df.columns and 'description' in recipes_df.columns and \
               'ingredients_text' in recipes_df.columns and 'tags_text' in recipes_df.columns:
                logger.info("Re-creating 'content_features' for TF-IDF.")
                recipes_df['content_features'] = (
                    recipes_df['name'].fillna('') + ' ' +
                    recipes_df['description'].fillna('') + ' ' +
                    recipes_df['ingredients_text'].fillna('') + ' ' +
                    recipes_df['tags_text'].fillna('')
                )
            else:
                raise ValueError("'content_features' and its constituent columns are missing in recipes_df.")


        if recipes_df['content_features'].empty:
            logger.error("No content features available to train TF-IDF vectorizer.")
            return None

        tfidf_vectorizer = TfidfVectorizer(stop_words='english', max_features=5000, ngram_range=(1, 2), dtype=np.float32)
        tfidf_vectorizer.fit(recipes_df['content_features'])
        logger.info("TF-IDF vectorizer refitted successfully.")
        return tfidf_vectorizer

    except Exception as e:
        logger.error(f"Error handling TF-IDF vectorizer: {e}", exc_info=True)
        return None

def main():
    logger.info("--- Starting Model Retraining Script ---")

    # 1. Load Data
    logger.info("Loading recipe data and initial interactions...")
    try:
        recipes_df = pd.read_csv(RECIPES_FILE) # This should have 'content_features'
        initial_interactions_df = pd.read_csv(INITIAL_INTERACTIONS_FILE)
        # Ensure user_id is string
        initial_interactions_df['user_id'] = initial_interactions_df['user_id'].astype(str)
    except FileNotFoundError as e:
        logger.error(f"Critical data file not found: {e}", exc_info=True)
        return
    except Exception as e:
        logger.error(f"Error loading initial data: {e}", exc_info=True)
        return

    new_interactions_df = pd.concat(
        [load_interactions_from_db(), load_backend_ratings()],
        ignore_index=True,
    )

    logger.info(f"Initial interactions: {len(initial_interactions_df)}. New interactions from DB: {len(new_interactions_df)}")
    if not new_interactions_df.empty:
        combined_interactions_df = pd.concat([initial_interactions_df, new_interactions_df], ignore_index=True)
    else:
        combined_interactions_df = initial_interactions_df.copy()

    combined_interactions_df = combined_interactions_df.drop_duplicates(subset=['user_id', 'recipe_id'], keep='last')
    logger.info(f"Total unique interactions for retraining: {len(combined_interactions_df)}")

    # 2. Retrain SVD Model
    svd_model_retrained = retrain_svd_model_on_combined_data(combined_interactions_df)

    # 3. Update/Refit TF-IDF Vectorizer
    # Assumes recipes_df loaded is the latest version. If recipes can be added/modified
    # independently, recipes_df should be re-generated or updated from its source.
    tfidf_vectorizer_updated = update_or_refit_tfidf_vectorizer(recipes_df)

    # 4. Save Updated Models
    if svd_model_retrained and tfidf_vectorizer_updated:
        logger.info(f"Saving updated models to {OUTPUT_MODEL_FILE}...")
        updated_models = {
            'svd_model': svd_model_retrained,
            'tfidf_vectorizer': tfidf_vectorizer_updated
        }
        try:
            os.makedirs(MODELS_DIR, exist_ok=True)
            dump(updated_models, OUTPUT_MODEL_FILE)
            logger.info(f"Successfully saved updated models.")

            # 5. Invalidate (Delete) Old Cache File
            if os.path.exists(CACHE_FILE_TO_DELETE):
                try:
                    os.remove(CACHE_FILE_TO_DELETE)
                    logger.info(f"Successfully deleted old cache file: {CACHE_FILE_TO_DELETE}")
                except OSError as e:
                    logger.error(f"Error deleting cache file {CACHE_FILE_TO_DELETE}: {e}", exc_info=True)
            else:
                logger.info(f"Cache file {CACHE_FILE_TO_DELETE} not found, no need to delete.")
        except Exception as e:
            logger.error(f"Error saving models or deleting cache: {e}", exc_info=True)
    else:
        logger.warning("Skipping model saving and cache invalidation due to errors during model component generation.")

    logger.info("--- Model Retraining Script Finished ---")

if __name__ == "__main__":
    main()
    # TODO (Testing):
    # - Test loading of initial and DB interactions.
    # - Test concatenation and deduplication logic.
    # - Test SVD retraining and RMSE calculation.
    # - Test TF-IDF loading/refitting logic.
    # - Test model saving and cache deletion.
    # - Mock database interactions for testing DB loading.