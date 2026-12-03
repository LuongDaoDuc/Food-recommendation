import io
import json
import pickle
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import pandas as pd


PROJECT_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(PROJECT_ROOT / "data" / "Scripts"))

import recommender_app


class HealthMealPlanningTests(unittest.TestCase):
    def setUp(self):
        recipe_ids = list(range(1, 41))
        self.recipes = pd.DataFrame({
            "id": recipe_ids,
            "name": ["Recipe {}".format(recipe_id) for recipe_id in recipe_ids],
            "minutes": [25] * len(recipe_ids),
            "ingredients": [["beans", "rice"]] * len(recipe_ids),
            "tags": [["vegetarian"]] * len(recipe_ids),
            "vegetarian": [True] * len(recipe_ids),
            "category": [
                "category-{}".format(recipe_id % 4)
                for recipe_id in recipe_ids
            ],
            "calories": [
                float(100 + recipe_id * 20) for recipe_id in recipe_ids
            ],
        })
        self.ratings = pd.Series(0, index=recipe_ids)
        self.profile = {
            "username": "test-user",
            "dietary_preferences": {"vegetarian": True},
            "preferred_cuisines": [],
            "favorite_ingredients": [],
            "max_cook_time": None,
        }

    def test_calorie_ranking_and_strict_dietary_filtering(self):
        recommendations = recommender_app.recommend_for_new_user(
            self.profile,
            self.recipes,
            self.ratings,
            21,
            target_calories_per_meal=500,
            strict_dietary_filters=True,
        )

        self.assertEqual(len(recommendations), 21)
        self.assertEqual(recommendations[0]["calories"], 500)
        self.assertTrue(all(
            self.recipes.loc[
                self.recipes["id"] == recipe["id"], "vegetarian"
            ].iloc[0]
            for recipe in recommendations
        ))
        legacy_recommendations = recommender_app.recommend_for_new_user(
            self.profile, self.recipes, self.ratings, 5
        )
        self.assertEqual(len(legacy_recommendations), 5)

        nonvegetarian_recipes = self.recipes.copy()
        nonvegetarian_recipes["vegetarian"] = False
        self.assertEqual(
            recommender_app.recommend_for_new_user(
                self.profile,
                nonvegetarian_recipes,
                self.ratings,
                21,
                target_calories_per_meal=500,
                strict_dietary_filters=True,
            ),
            [],
        )
        self.assertEqual(
            recommender_app.recommend_for_new_user(
                self.profile,
                self.recipes.drop(columns=["vegetarian"]),
                self.ratings,
                21,
                target_calories_per_meal=500,
                strict_dietary_filters=True,
            ),
            [],
        )

    def test_weekly_plan_schedules_unique_recipes(self):
        recommendations = recommender_app.recommend_for_new_user(
            self.profile,
            self.recipes,
            self.ratings,
            21,
            target_calories_per_meal=500,
            strict_dietary_filters=True,
        )
        plan = recommender_app.build_weekly_meal_plan(
            recommendations, meals_per_day=3, target_daily_calories=1500
        )

        self.assertEqual(len(plan["days"]), 7)
        self.assertTrue(all(len(day["meals"]) == 3 for day in plan["days"]))
        recipe_ids = [
            meal["recipe_id"]
            for day in plan["days"]
            for meal in day["meals"]
        ]
        self.assertEqual(len(set(recipe_ids)), 21)
        with self.assertRaises(ValueError):
            recommender_app.build_weekly_meal_plan(
                recommendations, meals_per_day=2, target_daily_calories=1500
            )

    def test_weekly_plan_is_saved_and_updated(self):
        plan = {
            "days": [{"day": "Day 1", "meals": [], "estimated_calories": 0}],
            "meals_per_day": 3,
            "target_daily_calories": 1500,
        }
        original_db_file = recommender_app.DB_FILE
        with tempfile.TemporaryDirectory() as directory:
            recommender_app.DB_FILE = str(
                Path(directory) / "meal-plans.sqlite3"
            )
            try:
                recommender_app.init_db()
                recommender_app.save_weekly_meal_plan_db(
                    "test-user", 1500, "maintain", 3, plan
                )
                recommender_app.save_weekly_meal_plan_db(
                    "test-user", 1600, "gain_weight", 4, plan
                )
                row = recommender_app.db_execute(
                    "SELECT target_daily_calories, goal, meals_per_day, plan_json "
                    "FROM user_weekly_meal_plans WHERE user_id = %s",
                    ("test-user",),
                    fetchone=True,
                )
            finally:
                recommender_app.DB_FILE = original_db_file

        self.assertEqual(row[:3], (1600, "gain_weight", 4))
        self.assertEqual(json.loads(row[3]), plan)

    def test_postgres_rating_uses_returning_and_commits(self):
        class FakeCursor:
            query = None
            params = None

            def execute(self, query, params):
                self.query = query
                self.params = params

            def fetchone(self):
                return (17,)

        class FakeConnection:
            def __init__(self):
                self.test_cursor = FakeCursor()
                self.committed = False
                self.rolled_back = False
                self.closed = False

            def cursor(self):
                return self.test_cursor

            def commit(self):
                self.committed = True

            def rollback(self):
                self.rolled_back = True

            def close(self):
                self.closed = True

        database = recommender_app._database
        connection = FakeConnection()
        with patch.object(database, "DB_ENGINE", "postgresql"):
            with patch.object(
                database, "POSTGRES_DSN",
                "postgresql://test:test@localhost/test"
            ):
                with patch.object(
                    database.psycopg, "connect", return_value=connection
                ) as connect:
                    database.save_rating_db("test-user", 99, 5)

        self.assertIn("RETURNING interaction_id", connection.test_cursor.query)
        self.assertEqual(connection.test_cursor.params[:3], ("test-user", 99, 5))
        connect.assert_called_once_with(
            "postgresql://test:test@localhost/test", autocommit=False
        )
        self.assertTrue(connection.committed)
        self.assertFalse(connection.rolled_back)
        self.assertTrue(connection.closed)

    def test_cached_recipe_lists_are_normalized(self):
        cache = {
            "recipes_df": pd.DataFrame({
                "ingredients": ["['rice', 'beans']", None, "tofu, ginger"],
                "tags": ["['vegan']", "[]", "plant-based"],
            }),
            "interactions_df": pd.DataFrame(),
            "user_item_map": {},
            "svd_model": None,
            "tfidf_vectorizer": None,
            "tfidf_matrix": None,
            "n_ratings_map": pd.Series(dtype=float),
        }
        original_cache_file = recommender_app.CACHE_FILE
        with tempfile.TemporaryDirectory() as directory:
            cache_path = Path(directory) / "data_cache.pkl"
            with cache_path.open("wb") as cache_file:
                pickle.dump(cache, cache_file)
            recommender_app.CACHE_FILE = str(cache_path)
            try:
                loaded = recommender_app.load_and_prepare_data()
            finally:
                recommender_app.CACHE_FILE = original_cache_file

        self.assertEqual(
            loaded["recipes_df"]["ingredients"].tolist(),
            [["rice", "beans"], [], ["tofu", "ginger"]],
        )
        self.assertEqual(
            loaded["recipes_df"]["tags"].tolist(),
            [["vegan"], [], ["plant-based"]],
        )

    def test_selected_recipe_details_come_from_dataset_id(self):
        recipes = pd.DataFrame([
            {
                "id": 101,
                "name": "Dataset recipe one",
                "ingredients": ["first ingredient"],
                "calories": 100.0,
                "protein_pdv": 4.0,
                "sodium_pdv": 0.0,
            },
            {
                "id": 202,
                "name": "Dataset recipe two",
                "ingredients": [
                    "dataset ingredient one",
                    "dataset ingredient two",
                ],
                "calories": 321.5,
                "protein_pdv": 8.0,
                "sodium_pdv": float("nan"),
            },
        ])
        displayed_recs = [
            {"id": 101, "name": "List item one"},
            {
                "id": 202,
                "name": "Incorrect recommendation name",
                "ingredients": ["incorrect ingredient"],
                "calories": 9999,
            },
        ]
        output = io.StringIO()

        with patch("builtins.input", side_effect=["2", "5"]), \
                patch("recipe_app.ui.save_rating_db") as save_rating, \
                redirect_stdout(output):
            recommender_app.rate_recipe_ui(
                "test-user", displayed_recs, False, recipes
            )

        displayed = output.getvalue()
        details = displayed.split("===== SELECTED RECIPE =====", 1)[1]
        self.assertIn("Recipe Name: Dataset recipe two", details)
        self.assertIn("dataset ingredient one", details)
        self.assertIn("dataset ingredient two", details)
        self.assertIn("Calories: 321.5", details)
        self.assertIn("Protein Pdv: 8.0", details)
        self.assertIn("Sodium Pdv: Not available", details)
        self.assertNotIn("Incorrect recommendation name", details)
        self.assertNotIn("incorrect ingredient", details)
        self.assertNotIn("9999", details)
        save_rating.assert_called_once_with("test-user", 202, 5)


if __name__ == "__main__":
    unittest.main()
