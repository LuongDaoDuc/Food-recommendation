
import os
import sys


SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(os.path.dirname(SCRIPT_DIR))
ML_SRC_DIR = os.path.join(BASE_DIR, 'ML', 'src')
for import_path in (SCRIPT_DIR, ML_SRC_DIR, BASE_DIR):
    if import_path not in sys.path:
        sys.path.insert(0, import_path)

from recipe_app.config import (
    BASE_DIR, CACHE_FILE, CONFIG, DATA_PROCESSED_DIR, DB_FILE,
    INTERACTIONS_FILE, MODELS_DIR, MODELS_FILE, RECIPES_FILE, logger
)
from recipe_app import database as _database
from recommendation import data_loader as _data_loader
from recommendation.data_loader import (
    _normalize_recipe_list_columns, _parse_recipe_list
)
from recipe_app.health_workflow import (
    build_weekly_meal_plan, display_weekly_meal_plan,
    run_health_calculator_ui, run_health_guided_weekly_plan
)
from recipe_app.main import run_recommender_system
from recommendation.recommendations import (
    content_based_recommendation, hybrid_recommendations,
    recommend_for_new_user
)
from recommendation.surprise_support import (
    Dataset, PredictionImpossible, Reader, SURPRISE_AVAILABLE, SVD
)
from recipe_app.ui import (
    CUISINE_OPTIONS, DIETARY_OPTIONS, create_user_profile_interaction,
    display_recs_ui, rate_recipe_ui
)

__all__ = [
    "BASE_DIR", "CACHE_FILE", "CONFIG", "DATA_PROCESSED_DIR", "DB_FILE",
    "INTERACTIONS_FILE", "MODELS_DIR", "MODELS_FILE", "RECIPES_FILE",
    "logger", "load_and_prepare_data", "init_db", "db_execute",
    "save_rating_db", "save_user_profile_db", "load_user_profile_db",
    "save_health_plan_db", "save_weekly_meal_plan_db",
    "build_weekly_meal_plan", "display_weekly_meal_plan",
    "run_health_calculator_ui", "run_health_guided_weekly_plan",
    "run_recommender_system", "content_based_recommendation",
    "hybrid_recommendations", "recommend_for_new_user", "Dataset",
    "PredictionImpossible", "Reader", "SURPRISE_AVAILABLE", "SVD",
    "CUISINE_OPTIONS", "DIETARY_OPTIONS",
    "create_user_profile_interaction", "display_recs_ui", "rate_recipe_ui",
    "_normalize_recipe_list_columns", "_parse_recipe_list",
]


def load_and_prepare_data(use_cache=CONFIG['use_cache']):
    """Keep the original entry-point cache override working."""
    return _data_loader.load_and_prepare_data(
        use_cache=use_cache, cache_file=CACHE_FILE
    )


def _db_file_override():
    if DB_FILE == _database.DB_FILE and _database.DB_ENGINE != 'sqlite':
        return None
    return DB_FILE


def init_db():
    """Initialize the configured database or a legacy SQLite test override."""
    return _database.init_db(db_file=_db_file_override())


def db_execute(query, params=(), fetchone=False, fetchall=False):
    """Execute a query against the configured database."""
    return _database.db_execute(
        query, params, fetchone=fetchone, fetchall=fetchall,
        db_file=_db_file_override()
    )


def save_rating_db(user_id, recipe_id, rating):
    return _database.save_rating_db(
        user_id, recipe_id, rating, db_file=_db_file_override()
    )


def save_user_profile_db(profile):
    return _database.save_user_profile_db(
        profile, db_file=_db_file_override()
    )


def load_user_profile_db(username):
    return _database.load_user_profile_db(
        username, db_file=_db_file_override()
    )


def save_health_plan_db(user_id, gender, age, height_cm, weight_kg,
                        activity_level, goal, body_fat, calorie_results):
    return _database.save_health_plan_db(
        user_id, gender, age, height_cm, weight_kg, activity_level, goal,
        body_fat, calorie_results, db_file=_db_file_override()
    )


def save_weekly_meal_plan_db(user_id, target_daily_calories, goal,
                             meals_per_day, weekly_plan):
    return _database.save_weekly_meal_plan_db(
        user_id, target_daily_calories, goal, meals_per_day, weekly_plan,
        db_file=_db_file_override()
    )


if __name__ == "__main__":
    if not SURPRISE_AVAILABLE:
        logger.error(
            "Surprise library not found. Collaborative filtering may be "
            "unavailable; install scikit-surprise to enable it."
        )
    run_recommender_system()
