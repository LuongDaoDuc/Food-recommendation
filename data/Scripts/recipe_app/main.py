import os
import time
from datetime import datetime

import pandas as pd

from .config import CONFIG, logger
from .database import init_db
from .health_workflow import (
    run_health_calculator_ui, run_health_guided_weekly_plan
)
from recommendation.data_loader import load_and_prepare_data
from recommendation.recommendations import (
    hybrid_recommendations, recommend_for_new_user
)
from .ui import (
    create_user_profile_interaction, display_recs_ui, rate_recipe_ui
)


def run_recommender_system():
    """Application entry point and CLI router."""
    os.system('cls' if os.name == 'nt' else 'clear')
    print(
        "=" * 60
        + "\n📚 IMPROVED RECIPE RECOMMENDATION SYSTEM 📚 "
        + "(UTC: {})\n".format(datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"))
        + "=" * 60
    )
    init_db()

    app_choice = input(
        "Choose: 1) Health-guided weekly plan 2) Health calculator only "
        "3) Recipe recommendations (1/2/3): "
    ).strip()
    if app_choice == '1':
        run_health_guided_weekly_plan()
        return
    if app_choice == '2':
        run_health_calculator_ui()
        return
    if app_choice != '3':
        print("Invalid choice.")
        return

    logger.info("Initializing recommendation system...")
    start_time = time.time()
    try:
        data_cache = load_and_prepare_data()
    except Exception:
        logger.critical(
            "Failed to load essential data/models.", exc_info=True
        )
        print("CRITICAL ERROR: Could not initialize system. Check logs. Exiting.")
        return
    logger.info("System initialized in %.2fs.", time.time() - start_time)

    choice = input(
        "User type: 1) New User 2) Existing User (1/2): "
    ).strip()
    recommendations = []
    user_for_rating = None
    is_new_user = False

    if choice == '1':
        is_new_user = True
        profile = create_user_profile_interaction()
        user_for_rating = profile
        recommendations = recommend_for_new_user(
            profile,
            data_cache['recipes_df'],
            data_cache['n_ratings_map'],
            CONFIG['top_n_recommendations'],
        )
        display_recs_ui(
            recommendations,
            "RECOMMENDATIONS FOR {}".format(profile['username'].upper())
        )
    elif choice == '2':
        print("\n--- Existing User ---")
        if data_cache['user_item_map']:
            print(
                "Sample User IDs:",
                list(data_cache['user_item_map'].keys())[:3]
            )
        user_id = ""
        while not user_id:
            user_id = input("Enter your User ID: ").strip()
        user_for_rating = user_id

        interactions = data_cache.get('interactions_df', pd.DataFrame())
        user_ratings = (
            interactions[interactions['user_id'] == str(user_id)]
            if not interactions.empty else pd.DataFrame()
        )
        if user_ratings.empty:
            logger.info(
                "No ratings for user %s; using popular fallback.", user_id
            )
            popular_ids = data_cache['n_ratings_map'].sort_values(
                ascending=False
            ).head(CONFIG['top_n_recommendations']).index
            recipe_details = data_cache['recipes_df'].set_index('id')
            recommendations = [
                {
                    'id': recipe_id,
                    'name': recipe_details.loc[recipe_id, 'name'],
                    'score': data_cache['n_ratings_map'].get(recipe_id, 0),
                    'minutes': recipe_details.loc[recipe_id, 'minutes'],
                    'ingredients': recipe_details.loc[
                        recipe_id, 'ingredients'
                    ][:3],
                }
                for recipe_id in popular_ids
                if recipe_id in recipe_details.index
            ]
        else:
            seeds = list(
                user_ratings.sort_values(
                    'rating', ascending=False
                )['recipe_id'].unique()[
                    :CONFIG['existing_user_num_seed_recipes']
                ]
            )
            if not seeds:
                logger.warning(
                    "No seed recipes for user %s; using popular fallback.",
                    user_id
                )
                popular_ids = data_cache['n_ratings_map'].sort_values(
                    ascending=False
                ).head(CONFIG['top_n_recommendations']).index
                recipe_details = data_cache['recipes_df'].set_index('id')
                recommendations = [
                    {
                        'id': recipe_id,
                        'name': recipe_details.loc[recipe_id, 'name'],
                        'score': data_cache['n_ratings_map'].get(recipe_id, 0),
                        'minutes': recipe_details.loc[recipe_id, 'minutes'],
                        'ingredients': recipe_details.loc[
                            recipe_id, 'ingredients'
                        ][:3],
                    }
                    for recipe_id in popular_ids
                    if recipe_id in recipe_details.index
                ]
            else:
                recommendations = hybrid_recommendations(
                    user_id, seeds, data_cache,
                    CONFIG['top_n_recommendations']
                )
        display_recs_ui(
            recommendations, "RECOMMENDATIONS FOR USER {}".format(user_id)
        )
    else:
        print("Invalid choice.")

    if recommendations and user_for_rating:
        rate_recipe_ui(
            user_for_rating, recommendations, is_new_user,
            data_cache['recipes_df']
        )

    print(
        "\n" + "=" * 60
        + "\nThank you! For issues, check logs or the project page.\n"
        + "Ensure libraries in ML/requirements.txt are installed."
    )
