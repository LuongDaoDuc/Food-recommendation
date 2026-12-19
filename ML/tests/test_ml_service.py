import json
import os
import shutil
import socket
import sqlite3
import struct
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer

PROJECT_ROOT = Path(__file__).resolve().parents[2]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation.data_loader import merge_extended_catalogue  # noqa: E402
from recommendation.dedup import copy_rule, ingredient_set, normalized_name  # noqa: E402
from preprocessing.build_photo_fallbacks import (  # noqa: E402
    AVOID, DISHES, FAMILY, category_fits, content_words, dish_type, dish_type_anywhere, similar_ok)
from preprocessing.find_extended_duplicates import find_duplicates  # noqa: E402
from recommendation.kaggle_catalogue import (  # noqa: E402
    iso_minutes, legacy_name, missing_ingredient_lines, r_list, r_list_length,
)
from recommendation.recommendations import hybrid_recommendations  # noqa: E402
from service.engine import EngineInputError, RecommendationEngine  # noqa: E402
from service.server import EngineHolder, make_handler, MlServer  # noqa: E402


def build_cache():
    rows = []
    for recipe_id in range(1, 31):
        meat = recipe_id % 3 == 0
        rows.append({
            'id': recipe_id,
            'name': 'chicken soup {}'.format(recipe_id) if meat
            else 'veggie bowl {}'.format(recipe_id),
            'description': '',
            'minutes': 10 + recipe_id,
            'ingredients': ['chicken', 'salt'] if meat else ['rice', 'peanut'
                            if recipe_id % 5 == 0 else 'beans'],
            'tags': ['soups-stews'] if meat else [
                'breakfast' if recipe_id % 3 == 1 else 'main-dish', 'vegetarian'
            ],
            'steps': ['cook'],
            'category': 'other',  # re-derived from tags by the engine
            'calories': float(200 + recipe_id * 15),
            'protein_pdv': 10.0,
            'vegetarian': not meat,
            'vegan': False,
            'gluten_free': False,
            'dairy_free': False,
            'nut_free': False,
        })
    recipes = pd.DataFrame(rows)
    content = recipes['name'] + ' ' + recipes['ingredients'].apply(' '.join)
    tfidf = TfidfVectorizer().fit(content)
    interactions = pd.DataFrame({
        'user_id': ['u1', 'u1', 'u2'], 'recipe_id': [3, 6, 1],
        'rating': [5, 4, 5],
    })
    return {
        'recipes_df': recipes,
        'interactions_df': interactions,
        'user_item_map': {'u1': {3, 6}, 'u2': {1}},
        'svd_model': None,
        'tfidf_vectorizer': tfidf,
        'tfidf_matrix': tfidf.transform(content),
        'n_ratings_map': pd.Series(
            [recipe_id % 7 for recipe_id in recipes['id']],
            index=recipes['id'],
        ),
    }


def extended_frame():
    """Kaggle-only rows for merge_extended_catalogue tests."""
    return pd.DataFrame({
        'id': [5, 101, 102],  # 5 already exists and must be skipped
        'name': ['dup', 'Hearty Lentil Stew', 'Plain Veggie Plate'],
        'minutes': [20, 45, 15],
        'tags': ["['Stew']", "['Stew', 'Vegan']", "['Vegetable']"],
        'ingredients': ["['x']", "['lentils', 'carrots']", "['rice', 'beans']"],
        'steps': ["['cook']", "['simmer lentils with bacon bits']", "['serve']"],
        'description': ['', '', ''],
        'category': ['soup', 'soup', 'main_dish'],
        'calories': [300.0, 420.0, 380.0],
        'protein_pdv': [10.0, 30.0, 20.0],
        'n_ratings': [0, 12, 0],
        'content_features': ['dup', 'lentil stew lentils carrots', 'veggie rice beans'],
        'calories_kcal': [300.0, 420.0, 380.0], 'protein_g': [5.0, 15.0, 10.0],
        'fat_g': [1.0, 9.0, 6.0], 'saturated_fat_g': [0.1, 2.0, 1.0],
        'carbohydrate_g': [50.0, 55.0, 60.0], 'fiber_g': [1.0, 9.0, 4.0],
        'sugar_g': [1.0, 6.0, 2.0], 'sodium_mg': [10.0, 600.0, 200.0],
        'cholesterol_mg': [0.0, 5.0, 0.0], 'servings': [None, 6.0, 2.0],
        'yield_text': [None, None, None], 'image_url': [None, None, None],
    })


class EngineTests(unittest.TestCase):
    def setUp(self):
        self.cache = build_cache()
        self.engine = RecommendationEngine(self.cache)

    def test_enrichment_adds_grams_servings_and_image(self):
        self.assertIsNone(self.engine.recipe_summary(1)['nutrition'])
        cache = build_cache()
        cache['enrichment_df'] = pd.DataFrame({
            'id': [1, 2],
            'calories_kcal': [250.0, 300.0], 'protein_g': [12.5, None],
            'fat_g': [8.0, 5.0], 'saturated_fat_g': [2.0, 1.0],
            'carbohydrate_g': [30.0, 40.0], 'fiber_g': [3.0, 1.0],
            'sugar_g': [6.0, 2.0], 'sodium_mg': [400.0, 100.0],
            'cholesterol_mg': [20.0, 0.0], 'servings': [4.0, None],
            'yield_text': ['1 loaf', None],
            'image_url': ['https://img.example/1.jpg', 'http://insecure/2.jpg'],
        }).set_index('id')
        engine = RecommendationEngine(cache)
        first = engine.get_recipe(1)
        self.assertEqual(first['nutrition']['proteinG'], 12.5)
        self.assertEqual(first['nutrition']['carbohydrateG'], 30.0)
        self.assertEqual(first['nutrition']['source'], 'foodcom_grams')
        self.assertEqual(first['servings'], 4)
        self.assertEqual(first['imageUrl'], 'https://img.example/1.jpg')
        self.assertEqual(first['yieldText'], '1 loaf')
        second = engine.recipes_by_ids({'recipeIds': [2, 3]})
        # Missing protein -> no gram block; non-https image dropped; id 3 absent.
        self.assertIsNone(second[0]['nutrition'])
        self.assertIsNone(second[0]['servings'])
        self.assertIsNone(second[0]['imageUrl'])
        self.assertEqual(second[1]['nutrition'], None)

    def test_kaggle_helpers_parse_r_lists_names_and_durations(self):
        self.assertEqual(r_list('c("a", "b &amp; c")'), ['a', 'b & c'])
        self.assertEqual(r_list('Dessert'), ['Dessert'])
        self.assertEqual(r_list('character(0)'), [])
        self.assertEqual(r_list(float('nan')), [])
        self.assertEqual(legacy_name('&quot;21&quot; Apple Pie'), '21  apple pie')
        self.assertEqual(legacy_name('Rote Gr&uuml;tze'), 'rote grtze')
        self.assertEqual(iso_minutes('PT1H30M'), 90)
        self.assertEqual(iso_minutes('PT24H45M'), 1485)
        self.assertEqual(iso_minutes('P1DT2H'), 1560)
        self.assertIsNone(iso_minutes('PT'))
        self.assertIsNone(iso_minutes(None))

    def test_extended_catalogue_is_merged_without_dietary_flags(self):
        cache = build_cache()
        base = cache['recipes_df']
        frame = extended_frame()
        matrix = cache['tfidf_vectorizer'].transform(frame['content_features'])
        merge_extended_catalogue(cache, (frame, matrix))
        recipes = cache['recipes_df']
        self.assertEqual(len(recipes), len(base) + 2)
        self.assertEqual(cache['tfidf_matrix'].shape[0], len(recipes))
        self.assertEqual(list(recipes['source'].iloc[-2:]), ['kaggle', 'kaggle'])
        self.assertEqual(int(cache['n_ratings_map'][101]), 12)

        engine = RecommendationEngine(cache)
        self.assertEqual(engine.status()['extendedRecipes'], 2)
        stew = engine.get_recipe(101)
        # Category kept from the classifier (no RAW tags to re-derive it from).
        self.assertEqual(stew['category'], 'soup')
        self.assertEqual(stew['catalogue'], 'foodcom_kaggle')
        self.assertEqual(engine.recipe_summary(1)['catalogue'], 'foodcom_raw')
        self.assertEqual(stew['steps'], ['simmer lentils with bacon bits'])
        self.assertEqual(stew['nutrition']['proteinG'], 15.0)
        self.assertEqual(stew['servings'], 6)
        # Kaggle-only recipes never satisfy a dietary flag.
        self.assertFalse(any(engine.recipe_summary(102)['dietary'].values()))
        vegetarian = engine.profile_recommendations({
            'limit': 50, 'dietary': ['vegetarian'], 'strict': True,
        })
        self.assertFalse({101, 102} & {item['id'] for item in vegetarian})
        everyone = engine.profile_recommendations({'limit': 50})
        self.assertTrue({101, 102} <= {item['id'] for item in everyone})
        # Excluded ingredients are also looked for in the steps.
        no_bacon = engine.profile_recommendations({
            'limit': 50, 'excludedIngredients': ['bacon'],
        })
        self.assertNotIn(101, {item['id'] for item in no_bacon})
        # No missing-line list given: every Kaggle recipe counts as complete.
        self.assertIn(102, {item['id'] for item in no_bacon})
        self.assertEqual(engine.recipe_summary(102)['missingIngredientLines'], 0)
        # Content similarity reaches the stacked TF-IDF rows.
        similar = engine.similar_recipes({'recipeIds': [102], 'limit': 5})
        self.assertTrue(similar)

    def test_missing_ingredient_lines_helpers(self):
        self.assertEqual(r_list_length('c("1", NA, "2", NA)'), 4)
        self.assertEqual(r_list_length('NA'), 1)
        self.assertEqual(r_list_length('"3"'), 1)
        self.assertEqual(r_list_length('character(0)'), 0)
        self.assertEqual(r_list_length(float('nan')), 0)
        self.assertEqual(missing_ingredient_lines('c("1", NA, "2")', 'c("flour", "salt")'), 1)
        self.assertEqual(missing_ingredient_lines('c("1")', 'c("flour", "salt")'), 0)

    def test_incomplete_kaggle_recipes_are_left_out_when_excluding(self):
        cache = build_cache()
        frame = extended_frame()
        matrix = cache['tfidf_vectorizer'].transform(frame['content_features'])
        merge_extended_catalogue(cache, (frame, matrix), missing_lines={102: 2, 999: 1})
        engine = RecommendationEngine(cache)
        self.assertEqual(engine.recipe_summary(102)['missingIngredientLines'], 2)
        self.assertEqual(engine.get_recipe(101)['missingIngredientLines'], 0)
        self.assertEqual(engine.recipe_summary(1)['missingIngredientLines'], 0)
        status = engine.status()
        self.assertEqual(status['extendedIncompleteIngredients'], 1)
        self.assertTrue(status['excludeIncompleteOnExclusion'])
        # Without excluded ingredients the incomplete recipe is still offered.
        everyone = {item['id'] for item in engine.profile_recommendations({'limit': 50})}
        self.assertIn(102, everyone)
        # With any excluded ingredient it is not: its lost lines may hold it.
        payload = {'limit': 50, 'excludedIngredients': ['saffron']}
        no_saffron = {item['id'] for item in engine.profile_recommendations(payload)}
        self.assertNotIn(102, no_saffron)
        self.assertIn(101, no_saffron)
        self.assertEqual(no_saffron, everyone - {102})
        # ML_EXCLUDE_INCOMPLETE=0 behaviour.
        engine.exclude_incomplete = False
        kept = {item['id'] for item in engine.profile_recommendations(payload)}
        self.assertIn(102, kept)
        self.assertFalse(engine.status()['excludeIncompleteOnExclusion'])

    def test_dedup_name_key_and_copy_rules(self):
        self.assertEqual(normalized_name("Mom's  Meat-Loaf!"), 'mom s meat loaf')
        self.assertEqual(normalized_name('mom s meat loaf'), 'mom s meat loaf')
        self.assertEqual(normalized_name('Crème Brûlée'), 'crme brle')
        self.assertEqual(normalized_name(None), '')
        self.assertEqual(ingredient_set(['Carrots', 'tomatoes', 'glass']),
                         frozenset({'carrot', 'tomato', 'glass'}))
        full = ingredient_set(['beef', 'onion', 'salt', 'pepper', 'oil'])
        lost = ingredient_set(['beef', 'onion', 'salt', 'pepper'])
        other = ingredient_set(['rice', 'beans', 'salt'])
        self.assertEqual(copy_rule(500, 510, full, full), 'A')        # 2 % and J = 1
        self.assertEqual(copy_rule(500, 500.4, full, lost), 'A')      # J = 0.8
        short = ingredient_set(['beef', 'onion'])                     # J = 0.4, containment 1
        self.assertEqual(copy_rule(500, 503, full, short), 'B')       # 0.6 %
        self.assertIsNone(copy_rule(500, 520, full, short))           # 3.8 % > 1 %
        self.assertIsNone(copy_rule(500, 500, full, other))           # same kcal, other dish
        self.assertIsNone(copy_rule(None, 500, full, full))

    def test_find_duplicates_keeps_raw_and_drops_kaggle_copies(self):
        raw = pd.DataFrame({'id': [1, 2], 'name': ['Banana Bread', 'Chili'],
                            'ingredients': [['banana', 'flour', 'egg', 'sugar'], ['beef', 'bean']],
                            'cal': [300.0, 400.0]})
        ext = pd.DataFrame({'id': [10, 11, 12, 13],
                            'name': ['banana  bread', 'Banana Bread', 'Chili', 'Soup'],
                            'ingredients': [['banana', 'flour', 'egg', 'sugar'],
                                            ['zucchini', 'flour', 'nut'], ['beef'], ['water']],
                            'calories': [301.0, 300.0, 401.0, 50.0]})
        dupes, counts = find_duplicates(raw, ext)
        self.assertEqual(dict(zip(dupes['kaggle_id'], dupes['rule'])), {10: 'A', 12: 'B'})
        self.assertEqual(list(dupes['raw_id']), [1, 2])
        self.assertEqual(counts['kaggle_with_raw_same_name'], 3)

    def test_extended_copies_are_dropped_on_merge(self):
        cache = build_cache()
        frame = pd.DataFrame({
            'id': [101, 102], 'name': ['Lentil Stew', 'Veggie Plate'],
            'tags': ["['Stew']", "['Vegetable']"],
            'ingredients': ["['lentils']", "['rice']"], 'category': ['soup', 'main_dish'],
            'calories': [420.0, 380.0], 'n_ratings': [3, 0],
            'content_features': ['lentil stew lentils', 'veggie rice'],
            'protein_g': [15.0, 10.0],
        })
        matrix = cache['tfidf_vectorizer'].transform(frame['content_features'])
        merge_extended_catalogue(cache, (frame, matrix), frozenset({101}))
        recipes = cache['recipes_df']
        self.assertEqual(list(recipes['id'].iloc[-1:]), [102])
        self.assertNotIn(101, set(recipes['id']))
        self.assertEqual(cache['tfidf_matrix'].shape[0], len(recipes))
        self.assertEqual(cache['extended_duplicates_dropped'], 1)
        # The kept row is aligned with its own TF-IDF row.
        last = cache['tfidf_matrix'][len(recipes) - 1]
        self.assertAlmostEqual(abs(last - matrix[1]).sum(), 0.0)
        self.assertEqual(RecommendationEngine(cache).status()['extendedDuplicatesDropped'], 1)

    def test_recommendation_lists_have_one_recipe_per_name(self):
        cache = build_cache()
        recipes = cache['recipes_df']
        # 1, 2, 4, 5 (all vegetarian) share one normalized name.
        for recipe_id, name in ((1, 'Veggie Bowl'), (2, 'veggie bowl!'), (4, 'VEGGIE  BOWL'), (5, 'veggie-bowl')):
            recipes.loc[recipes['id'] == recipe_id, 'name'] = name
        engine = RecommendationEngine(cache)

        def keys(items):
            return [normalized_name(item['name']) for item in items]

        profile = engine.profile_recommendations({'limit': 30})
        self.assertEqual(len(keys(profile)), len(set(keys(profile))))
        self.assertEqual(keys(profile).count('veggie bowl'), 1)
        self.assertEqual(len(profile), 27)  # 30 recipes, 3 same-name copies left out
        similar = engine.similar_recipes({'recipeIds': [7], 'limit': 10})
        self.assertEqual(len(keys(similar)), len(set(keys(similar))))
        hybrid = engine.hybrid_recommendations({
            'userId': 'u9', 'seedRecipeIds': [7], 'limit': 20,
        })
        self.assertEqual(len(keys(hybrid)), len(set(keys(hybrid))))
        self.assertEqual(len(hybrid), 20)

    def test_extended_catalogue_with_other_vectorizer_is_ignored(self):
        cache = build_cache()
        frame = pd.DataFrame({'id': [200], 'name': ['x'], 'content_features': ['x'],
                              'ingredients': ["['x']"], 'tags': ["[]"], 'n_ratings': [0]})
        other = TfidfVectorizer().fit(['alpha beta gamma delta'])
        merge_extended_catalogue(cache, (frame, other.transform(frame['content_features'])))
        self.assertEqual(len(cache['recipes_df']), 30)

    def test_hybrid_recommendations_no_longer_raise_key_error(self):
        results = hybrid_recommendations('u1', [3], self.cache, 5)
        self.assertEqual(len(results), 5)
        self.assertTrue(all('id' in item for item in results))

    def test_profile_recommendations_apply_filters_and_calorie_target(self):
        items = self.engine.profile_recommendations({
            'limit': 5, 'dietary': ['vegetarian'],
            'excludedIngredients': ['peanut'],
            'targetCaloriesPerMeal': 400, 'categories': ['main_dish', 'breakfast'],
        })
        self.assertEqual(len(items), 5)
        for item in items:
            self.assertTrue(item['dietary']['vegetarian'])
            self.assertNotIn('peanut', item['ingredients'])
            self.assertIn(item['category'], ('main_dish', 'breakfast'))
        self.assertLess(abs(items[0]['calories'] - 400), 60)

    def test_hybrid_top_up_keeps_the_ids_the_caller_left_out(self):
        # ch.131: the cold-start top-up used to replace excludeRecipeIds with
        # its own list, so hidden and 1-2 star recipes could come back.
        left_out = list(range(5, 31))
        items = self.engine.hybrid_recommendations({
            'userId': 'new-user', 'seedRecipeIds': [2], 'excludeRecipeIds': left_out, 'limit': 20,
        })
        self.assertFalse({item['id'] for item in items} & set(left_out))
        # 1,000 hidden + 2,000 own ids fit; more do not.
        self.engine.search_recipes({'q': 'veggie', 'excludeRecipeIds': list(range(10_000, 13_000))})
        with self.assertRaises(EngineInputError):
            self.engine.search_recipes({'q': 'veggie', 'excludeRecipeIds': list(range(10_000, 13_001))})

    def test_hybrid_endpoint_excludes_seeds_rated_and_filtered_recipes(self):
        items = self.engine.hybrid_recommendations({
            'userId': 'new-user', 'seedRecipeIds': [2], 'ratedRecipeIds': [4],
            'dietary': ['vegetarian'], 'limit': 6,
        })
        ids = [item['id'] for item in items]
        self.assertEqual(len(ids), 6)
        self.assertNotIn(2, ids)
        self.assertNotIn(4, ids)
        self.assertTrue(all(item['dietary']['vegetarian'] for item in items))
        self.assertEqual(len(ids), len(set(ids)))

    def test_item_cf_cosine_scores_and_exclusions(self):
        from recommendation.item_cf import ItemCF, reciprocal_rank_fusion
        model = ItemCF(pd.DataFrame({
            'user_id': ['a', 'a', 'b', 'b', 'c', 'c', 'd'],
            'recipe_id': [1, 2, 1, 2, 1, 3, 4],
            'rating': [5, 5, 5, 4, 5, 5, 2],
        }))
        self.assertEqual((model.n_users, model.n_items), (3, 3))  # rating 2 dropped
        scores = model.recommend([1], 5)
        self.assertEqual(list(scores), [2, 3])
        self.assertAlmostEqual(scores[2], 2 / (3 ** 0.5 * 2 ** 0.5), places=5)
        self.assertEqual(list(model.recommend([1], 5, exclude={2})), [3])
        self.assertEqual(model.recommend([99], 5), {})
        fused = reciprocal_rank_fusion([[1, 2], [2, 3]])
        self.assertEqual(list(fused), [2, 1, 3])

    def test_item_cf_generalised_exponents(self):
        # ch.57: s_j = deg_j^-b * sum_u X_uj deg_u^-u * sum_{i in S} X_ui deg_i^-a
        from recommendation.item_cf import ItemCF, reciprocal_rank_fusion
        frame = pd.DataFrame({
            'user_id': ['a', 'a', 'b', 'b', 'c', 'c', 'c'],
            'recipe_id': [1, 2, 1, 2, 1, 3, 4],
            'rating': [5, 5, 5, 4, 5, 5, 5],
        })
        model = ItemCF(frame, seed_exponent=0.0, user_exponent=0.5, target_exponent=0.0)
        scores = model.recommend([1], 5)
        self.assertAlmostEqual(scores[2], 2 / 2 ** 0.5, places=5)   # users a, b (2 likes each)
        self.assertAlmostEqual(scores[3], 1 / 3 ** 0.5, places=5)   # user c (3 likes)
        cosine = ItemCF(frame)
        explicit = ItemCF(frame, seed_exponent=0.5, user_exponent=0.0, target_exponent=0.5)
        self.assertEqual(cosine.recommend([1], 5), explicit.recommend([1], 5))
        weighted = reciprocal_rank_fusion([[1, 2], [3, 1]], k=10, weights=[1.0, 0.0])
        self.assertEqual(list(weighted)[:2], [1, 2])

    def test_blend_strategy_uses_co_liked_recipes(self):
        # u1 liked 3 and 6, so Item-CF ranks 6 first for seed 3.
        items = self.engine.hybrid_recommendations({
            'userId': 'new-user', 'seedRecipeIds': [3], 'limit': 5,
        })
        ids = [item['id'] for item in items]
        self.assertEqual(len(ids), 5)
        self.assertEqual(ids[0], 6)
        self.assertNotIn(3, ids)

    def test_hybrid_calorie_target_reranks_candidates(self):
        # ch.58 #2: the hybrid branch used to ignore targetCaloriesPerMeal.
        from recipe_app.config import CONFIG
        base = {'userId': 'new-user', 'seedRecipeIds': [3], 'limit': 5}
        saved = CONFIG['hybrid_calorie_weight']
        try:
            CONFIG['hybrid_calorie_weight'] = 0.0
            plain = [i['id'] for i in self.engine.hybrid_recommendations(base)]
            same = [i['id'] for i in self.engine.hybrid_recommendations(dict(base, targetCaloriesPerMeal=500))]
            self.assertEqual(plain, same)  # weight 0 keeps the hybrid order
            CONFIG['hybrid_calorie_weight'] = 1.0
            ranked = self.engine.hybrid_recommendations(dict(base, targetCaloriesPerMeal=500))
            # calories = 200 + 15 * id; 500 kcal is recipe 20.
            devs = [abs(i['calories'] - 500) for i in ranked]
            self.assertEqual(devs, sorted(devs))
            self.assertNotIn(3, [i['id'] for i in ranked])
        finally:
            CONFIG['hybrid_calorie_weight'] = saved
        for bad in (0, -1, 'x', True):
            with self.assertRaises(EngineInputError):
                self.engine.hybrid_recommendations(dict(base, targetCaloriesPerMeal=bad))

    def _with_extras(self, lines=(), photos=(), incomplete=(), dish_type_photos=False):
        """Engine over build_cache() plus SQLite files with the given rows."""
        from recommendation.recipe_extras import RecipeExtras
        folder = tempfile.mkdtemp()
        lines_path = os.path.join(folder, 'lines.sqlite')
        photos_path = os.path.join(folder, 'photos.sqlite')
        db = sqlite3.connect(lines_path)
        db.execute('CREATE TABLE lines (id INTEGER PRIMARY KEY, lines TEXT, recovered INTEGER)')
        db.executemany('INSERT INTO lines VALUES (?, ?, ?)',
                       [(i, json.dumps(text), recovered) for i, text, recovered in lines])
        db.commit()
        db.close()
        db = sqlite3.connect(photos_path)
        db.execute('CREATE TABLE photos (id INTEGER PRIMARY KEY, url TEXT, kind TEXT, title TEXT, '
                   'author TEXT, license TEXT, license_url TEXT, page_url TEXT)')
        db.executemany('INSERT INTO photos VALUES (?, ?, ?, ?, ?, ?, ?, ?)', photos)
        db.commit()
        db.close()
        extras = RecipeExtras(lines_path, photos_path, dish_type_photos=dish_type_photos)
        # Windows cannot delete open files: close them when the test ends.
        self.addCleanup(shutil.rmtree, folder, True)
        self.addCleanup(extras._lines.close)
        self.addCleanup(extras._photos.close)
        cache = build_cache()
        cache['recipe_extras'] = extras
        if incomplete:
            cache['recipes_df']['missing_ingredient_lines'] = [
                2 if i in incomplete else 0 for i in cache['recipes_df']['id']]
        return RecommendationEngine(cache)

    def test_ingredient_lines_with_amounts(self):
        # ch.72. In build_cache() recipes 1, 2 and 4 list rice and beans.
        plain = self.engine.get_recipe(1)
        self.assertIsNone(plain['ingredientLines'])
        self.assertEqual(plain['otherIngredientNames'], [])
        engine = self._with_extras(lines=[
            (1, ['2 cups rice', '1 cup beans'], 0),
            (2, ['1 cup lentils or 1 cup beans'], 0),
        ])
        first = engine.get_recipe(1)
        self.assertEqual(first['ingredientLines'], ['2 cups rice', '1 cup beans'])
        self.assertFalse(first['ingredientLinesMayOmitChoices'])
        self.assertEqual(first['otherIngredientNames'], [])
        # A choice may hide another option: the name no line has is still shown.
        second = engine.get_recipe(2)
        self.assertEqual(second['ingredients'], ['rice', 'beans'])
        self.assertTrue(second['ingredientLinesMayOmitChoices'])
        self.assertEqual(second['otherIngredientNames'], ['rice'])
        self.assertIsNone(engine.get_recipe(4)['ingredientLines'])
        self.assertNotIn('ingredientLines', engine.recipe_summary(1))

    def test_link_tags_are_removed_from_ingredient_lines(self):
        # ch.75. An "or" in the address of a link is not a choice of ingredients.
        engine = self._with_extras(lines=[(1, [
            '2 cups rice (see my <a href="https://example.com/rice-or-beans-1">Rice Mix</a>)',
            '1 cup beans (<1g fat)',
        ], 0)])
        recipe = engine.get_recipe(1)
        self.assertEqual(recipe['ingredientLines'], ['2 cups rice (see my Rice Mix)', '1 cup beans (<1g fat)'])
        self.assertFalse(recipe['ingredientLinesMayOmitChoices'])

    def test_recovered_lines_replace_the_incomplete_exclusion(self):
        # ch.73. Recipes 1, 2, 4 and 7 lost names; 1 and 2 have verified lines.
        engine = self._with_extras(
            lines=[(1, ['2 cups rice', '1 cup beans'], 1), (2, ['1 cup rice', '2 tbsp Shrimp paste'], 1),
                   (4, ['1 cup rice'], 0), (5, ['1 cup shrimp'], 1)],
            incomplete={1, 2, 4, 7})

        def left(*terms):
            return set(engine._filtered_frame({'excludedIngredients': list(terms)})['id'])

        self.assertEqual(engine.status()['extendedRecoveredIngredients'], 2)
        self.assertEqual(engine.status()['extendedIncompleteIngredients'], 2)
        kept = left('shrimp')
        self.assertIn(1, kept)            # complete again, no shrimp in its lines
        self.assertNotIn(2, kept)         # its lines (any letter case) hold the excluded ingredient
        self.assertTrue({4, 7}.isdisjoint(kept))  # not verified: still left out
        self.assertIn(5, kept)            # was never incomplete: its search text is unchanged
        self.assertNotIn(1, left('beans'))  # the old names still count
        self.assertEqual(engine.recipe_summary(1)['missingIngredientLines'], 0)
        self.assertEqual(engine.recipe_summary(4)['missingIngredientLines'], 2)
        # Switched off: every incomplete recipe is left out, as in ch.53.
        import service.engine as module
        saved = module.RECOVERED_INGREDIENTS_ENABLED
        module.RECOVERED_INGREDIENTS_ENABLED = False
        try:
            engine = RecommendationEngine(dict(engine.data_cache))
            self.assertTrue({1, 2, 4, 7}.isdisjoint(left('shrimp')))
            self.assertEqual(engine.recipe_summary(1)['missingIngredientLines'], 2)
        finally:
            module.RECOVERED_INGREDIENTS_ENABLED = saved

    def test_illustration_only_without_an_own_photo(self):
        # ch.74: a stand-in photo is a separate field, never imageUrl.
        photos = [
            (1, 'https://img.example/same.jpg', 'same_name', 'Veggie Bowl', None, None, None, '/recipes/5'),
            (2, '/dish-photos/soup.jpg', 'dish_type', 'Soup', 'A. Author', 'CC BY 4.0',
             'https://example.org/by', 'https://example.org/soup'),
            (4, 'https://img.example/x.jpg', 'unknown_kind', None, None, None, None, None),
            (3, 'https://img.example/similar.jpg', 'similar_name', 'Veggie Soup', None, None, None, '/recipes/6'),
        ]
        # ch.84: photos of the kind of dish are hidden unless they are turned on.
        hidden = self._with_extras(photos=photos)
        self.assertIsNone(hidden.recipe_summary(2)['illustration'])
        self.assertIsNone(hidden.recipe_summary(3)['illustration'])
        self.assertEqual(hidden.recipe_summary(1)['illustration']['kind'], 'same_name')
        engine = self._with_extras(photos=photos, dish_type_photos=True)
        first = engine.recipe_summary(1)
        self.assertIsNone(first['imageUrl'])
        self.assertEqual(first['illustration']['kind'], 'same_name')
        self.assertEqual(engine.recipe_summary(2)['illustration'], {
            'url': '/dish-photos/soup.jpg', 'kind': 'dish_type', 'title': 'Soup', 'author': 'A. Author',
            'license': 'CC BY 4.0', 'licenseUrl': 'https://example.org/by', 'pageUrl': 'https://example.org/soup'})
        self.assertEqual(engine.recipe_summary(3)['illustration']['kind'], 'similar_name')  # ch.92
        self.assertEqual(engine.recipe_summary(3)['illustration']['pageUrl'], '/recipes/6')
        self.assertIsNone(engine.recipe_summary(4)['illustration'])
        self.assertIsNone(engine.recipe_summary(5)['illustration'])
        cache = dict(engine.data_cache)
        cache['enrichment_df'] = pd.DataFrame(
            {'id': [1], 'image_url': ['https://img.example/own.jpg']}).set_index('id')
        own = RecommendationEngine(cache).recipe_summary(1)
        self.assertEqual(own['imageUrl'], 'https://img.example/own.jpg')
        self.assertIsNone(own['illustration'])

    def test_ch92_steps_do_not_mix_up_dishes(self):
        dishes = json.loads(DISHES.read_text(encoding='utf-8'))
        phrases = {phrase: dish for dish in dishes for phrase in dish['phrases']}
        nouns = FAMILY | {phrase for phrase in phrases if ' ' not in phrase}

        def anywhere(name):
            found = dish_type_anywhere(normalized_name(name), phrases, nouns)
            return found['slug'] if found else None

        self.assertEqual(anywhere('Easy Chicken Salad Ala Low Fat'), 'chicken-salad')
        self.assertEqual(anywhere('Chicken With Mushrooms and Provolone'), 'chicken')
        # Another dish word after it, a "with" before it, or a word its photo contradicts.
        for name in ('Salmon and Feta Salad', 'Beef Tenderloin With Peanut Sauce', 'Purple Pineapple Drink'):
            self.assertIsNone(anywhere(name), name)
        self.assertFalse(category_fits(normalized_name('Purple Pineapple Drink'), 'category-main-dish'))
        self.assertFalse(category_fits(normalized_name('Orange Gelatin Salad'), 'category-salad'))
        self.assertTrue(category_fits(normalized_name('Peach Cooler'), 'category-beverage'))
        ok = lambda query, donor: similar_ok(content_words(query), content_words(donor))  # noqa: E731
        self.assertTrue(ok('cheese toast ii', 'easy garlic cheese toast'))
        for query, donor in (('chicken stew', 'chicken potato stew'), ('cheese soup', 'hamburger cheese soup'),
                             ('fried green tomato', 'fried green beans'), ('purple drink', 'purple cake')):
            self.assertFalse(ok(query, donor), (query, donor))

    def test_dish_type_photos_fit_the_name(self):
        dishes = json.loads(DISHES.read_text(encoding='utf-8'))
        phrases = {phrase: dish for dish in dishes for phrase in dish['phrases']}

        def slug(name):
            found = dish_type(normalized_name(name), phrases)
            return found['slug'] if found else None

        self.assertEqual(slug('Grandma\'s Potato Salad'), 'potato-salad')  # the longest ending
        self.assertEqual(slug('Easy Chicken Pot Pie'), 'pot-pie')
        self.assertEqual(slug('Spice Cake'), 'cake')
        # A wrong photo is worse than none, also when a wider type (soup) exists.
        for name in ('Crab Cakes', 'Vegan Chili', 'Vegan Noodle Soup', 'Falafel Tacos', 'Kidney Bean Curry',
                     'Veggie Burgers', 'Fettuccine With Kale Pesto',
                     'Icing for Cupcakes', 'Lime Sherbet Molded Salad', 'Tuna Steaks', 'Pancake Syrup', ''):
            self.assertIsNone(slug(name), name)
        # ch.90: broad types, still not for what clearly differs (those get the category photo).
        self.assertEqual(slug('Garlic White Cheese Sauce'), 'sauce')
        self.assertEqual(slug('Two Cheese Tossed Salad'), 'salad')
        for name in ('Walnut Cookies No Eggs', 'Tuna Salad', 'Vegan Chicken', 'Chicken Pot Pie Soup',
                     'Cornbread Dressing', 'Spring Rolls'):
            self.assertNotIn(slug(name), ('eggs', 'salad', 'chicken', 'pie', 'dressing', 'rolls'), name)
        # One photo for each catalogue category but 'other' (it gets the main_dish photo).
        categories = {dish['category'] for dish in dishes if dish.get('category')}
        self.assertEqual(categories, {'main_dish', 'dessert', 'condiment', 'appetizer', 'beverage', 'soup',
                                      'side_dish', 'breakfast', 'salad', 'bread'})
        self.assertTrue(all(not dish['phrases'] for dish in dishes if dish.get('category')))
        # Every photo has its file, and what its licence asks to show.
        public = Path(__file__).resolve().parents[2] / 'Frontend' / 'public'
        for dish in dishes:
            self.assertTrue((public / dish['file'].lstrip('/')).is_file(), dish['slug'])
            self.assertTrue(dish['author'] and dish['title'] and dish['license'], dish['slug'])
            # Commons (ch.74) or, through Openverse, Flickr (ch.90).
            self.assertTrue(dish['pageUrl'].startswith(('https://commons.wikimedia.org/', 'https://www.flickr.com/')),
                            dish['slug'])
            if dish['license'] != 'Public domain':
                self.assertRegex(dish['licenseUrl'], r'^https?://creativecommons\.org/', dish['slug'])
        self.assertEqual(set(AVOID) - {dish['slug'] for dish in dishes}, set())

    def test_unreadable_extras_are_turned_off(self):
        from recommendation.recipe_extras import RecipeExtras
        with tempfile.TemporaryDirectory() as folder:
            broken = os.path.join(folder, 'broken.sqlite')
            with open(broken, 'w') as handle:
                handle.write('not a database')
            extras = RecipeExtras(broken, os.path.join(folder, 'missing.sqlite'))
            self.assertFalse(extras.has_lines or extras.has_photos)
            broken_micros = RecipeExtras(micronutrients_path=broken)
            self.assertFalse(broken_micros.has_micronutrients)
            self.assertIsNone(broken_micros.micronutrients(1))
            self.assertIsNone(extras.lines(1))
            self.assertIsNone(extras.photo(1))
            self.assertEqual(extras.recovered_lines(), {})

    def test_estimated_micronutrients_only_for_trusted_recipes(self):
        # ch.101: USDA FoodData Central estimate, shown only with trusted = 1.
        from recommendation.recipe_extras import MICRONUTRIENT_COLUMNS, RecipeExtras
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, 'micros.sqlite')
        columns = ['sodium_mg'] + [column for column, _ in MICRONUTRIENT_COLUMNS]
        db = sqlite3.connect(path)
        db.execute('CREATE TABLE micros (id INTEGER PRIMARY KEY, trusted INTEGER, used_keys INTEGER, '
                   'unmatched_lines INTEGER, method TEXT, {})'.format(
                       ', '.join(c + ' REAL' for c in columns)))
        values = [500.0, 123.456, 0.0, None] + [1.23456] * (len(columns) - 4)
        marks = ', '.join('?' * (5 + len(columns)))
        db.execute('INSERT INTO micros VALUES ({})'.format(marks), [1, 1, 9, 0, 'baked'] + values)
        db.execute('INSERT INTO micros VALUES ({})'.format(marks), [2, 0, 9, 0, None] + values)
        db.commit()
        db.close()
        extras = RecipeExtras(micronutrients_path=path)
        self.addCleanup(extras._micros.close)
        cache = build_cache()
        cache['recipe_extras'] = extras
        engine = RecommendationEngine(cache)
        first = engine.get_recipe(1)['estimatedMicronutrients']
        self.assertEqual(first['source'], 'usda_fdc_estimate')
        amounts = first['perServing']
        self.assertNotIn('sodium', amounts)  # Food.com publishes sodium
        self.assertEqual(amounts['vitaminA'], 123.0)
        self.assertEqual(amounts['vitaminC'], 0.0)
        self.assertIsNone(amounts['vitaminD'])
        self.assertEqual(amounts['potassium'], 1.23)
        self.assertIsNone(engine.get_recipe(2)['estimatedMicronutrients'])
        self.assertIsNone(engine.get_recipe(3)['estimatedMicronutrients'])
        self.assertNotIn('estimatedMicronutrients', engine.recipe_summary(1))
        self.assertTrue(engine.status()['micronutrientEstimates'])
        self.assertIsNone(self.engine.get_recipe(1)['estimatedMicronutrients'])
        # ch.102: meal plan candidates carry it only when asked, trusted only.
        plain = engine.profile_recommendations({'limit': 50})
        self.assertTrue(all('estimatedMicronutrients' not in item for item in plain))
        listed = engine.profile_recommendations({'limit': 50, 'includeMicronutrients': True})
        self.assertEqual([item['id'] for item in listed], [item['id'] for item in plain])
        by_id = {item['id']: item['estimatedMicronutrients'] for item in listed}
        self.assertEqual(by_id[1], first)
        self.assertIsNone(by_id[2])
        self.assertTrue(all(value is None for key, value in by_id.items() if key != 1))
        self.assertEqual(set(extras.micronutrients_many([2, 1, 1, 99])), {1})
        self.assertEqual(self.engine.extras.micronutrients_many([1]), {})
        with self.assertRaises(EngineInputError):
            engine.profile_recommendations({'limit': 5, 'includeMicronutrients': 'yes'})
        batch = engine.recipes_by_ids({'recipeIds': [2, 1], 'includeMicronutrients': True})
        self.assertEqual([item['estimatedMicronutrients'] for item in batch], [None, first])
        self.assertNotIn('estimatedMicronutrients', engine.recipes_by_ids({'recipeIds': [1]})[0])
        with self.assertRaises(EngineInputError):
            engine.recipes_by_ids({'recipeIds': [1], 'includeMicronutrients': 1})

    def test_micronutrient_rich_candidates_follow_the_usual_list(self):
        # ch.110: extra trusted recipes richest in the person's needs are added
        # after the usual list, which stays as it was.
        from recommendation.recipe_extras import MICRONUTRIENT_COLUMNS, RecipeExtras
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, 'micros.sqlite')
        columns = ['sodium_mg'] + [column for column, _ in MICRONUTRIENT_COLUMNS]
        db = sqlite3.connect(path)
        db.execute('CREATE TABLE micros (id INTEGER PRIMARY KEY, trusted INTEGER, used_keys INTEGER, '
                   'unmatched_lines INTEGER, method TEXT, {})'.format(', '.join(c + ' REAL' for c in columns)))
        marks = ', '.join('?' * (5 + len(columns)))
        vitamin_c = columns.index('vitamin_c_mg')
        # recipe id: (trusted, vitamin C mg per serving)
        for recipe_id, (trusted, amount) in {4: (1, 5.0), 8: (1, 80.0), 10: (1, 40.0), 14: (0, 500.0),
                                             20: (1, None)}.items():
            values = [None] * len(columns)
            values[vitamin_c] = amount
            db.execute('INSERT INTO micros VALUES ({})'.format(marks), [recipe_id, trusted, 9, 0, None] + values)
        db.commit()
        db.close()
        extras = RecipeExtras(micronutrients_path=path)
        self.addCleanup(extras._micros.close)
        cache = build_cache()
        cache['recipe_extras'] = extras
        engine = RecommendationEngine(cache)
        self.assertEqual(extras.trusted_ids(), frozenset({4, 8, 10, 20}))
        usual = [item['id'] for item in engine.profile_recommendations({'limit': 3})]
        request = {'limit': 3, 'micronutrientRich': {'limit': 2, 'needs': {'vitaminC': 90}}}
        items = engine.profile_recommendations(request)
        listed = [item['id'] for item in items]
        self.assertEqual(listed[:3], usual)
        self.assertEqual([bool(item.get('micronutrientRich')) for item in items],
                         [False] * 3 + [True] * (len(items) - 3))
        extra = [recipe_id for recipe_id in listed[3:]]
        self.assertTrue(set(extra) <= {4, 8, 10, 20})
        self.assertNotIn(14, listed[3:])  # not trusted, however rich
        richest = [recipe_id for recipe_id in (8, 10) if recipe_id not in usual]
        self.assertEqual(extra[:len(richest)], richest)
        self.assertEqual(len(listed), len(set(listed)))
        for bad in ('yes', {'limit': 2}, {'limit': 2, 'needs': {}}, {'limit': 2, 'needs': {'sodium': 1}},
                    {'limit': 2, 'needs': {'vitaminC': 0}}, {'limit': 0, 'needs': {'vitaminC': 90}}):
            with self.assertRaises(EngineInputError):
                engine.profile_recommendations({'limit': 3, 'micronutrientRich': bad})
        self.assertEqual(self.engine.extras.trusted_ids(), frozenset())
        plain = [item['id'] for item in self.engine.profile_recommendations(request)]
        self.assertEqual(plain, [item['id'] for item in self.engine.profile_recommendations({'limit': 3})])

    def test_potassium_limit_and_fibre_minimum_per_1000_kcal(self):
        # ch.129: only trusted recipes with a figure pass, and only with a limit may a list be longer than 200.
        from recommendation.recipe_extras import MICRONUTRIENT_COLUMNS, RecipeExtras
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        path = os.path.join(folder, 'micros.sqlite')
        columns = ['sodium_mg'] + [column for column, _ in MICRONUTRIENT_COLUMNS]
        potassium = columns.index(next(column for column, key in MICRONUTRIENT_COLUMNS if key == 'potassium'))
        db = sqlite3.connect(path)
        db.execute('CREATE TABLE micros (id INTEGER PRIMARY KEY, trusted INTEGER, used_keys INTEGER, '
                   'unmatched_lines INTEGER, method TEXT, {})'.format(', '.join(c + ' REAL' for c in columns)))
        marks = ', '.join('?' * (5 + len(columns)))
        # calories = 200 + 15 * id, so recipe 4 has 260 kcal and recipe 8 has 320.
        for recipe_id, (trusted, amount) in {4: (1, 130.0), 8: (1, 640.0), 10: (0, 10.0), 14: (1, None)}.items():
            values = [None] * len(columns)
            values[potassium] = amount
            db.execute('INSERT INTO micros VALUES ({})'.format(marks), [recipe_id, trusted, 9, 0, None] + values)
        db.commit()
        db.close()
        extras = RecipeExtras(micronutrients_path=path)
        self.addCleanup(extras._micros.close)
        cache = build_cache()
        cache['recipe_extras'] = extras
        engine = RecommendationEngine(cache)

        def ids(**payload):
            return {item['id'] for item in engine.profile_recommendations(dict({'limit': 20}, **payload))}

        self.assertEqual(ids(maxPotassiumMgPer1000Kcal=500), {4})
        self.assertEqual(ids(maxPotassiumMgPer1000Kcal=499), set())
        self.assertEqual(ids(maxPotassiumMgPer1000Kcal=2000), {4, 8})
        every = ids(limit=200)
        for minimum in (1, 10, 30):
            found = ids(limit=200, minFiberGPer1000Kcal=minimum)
            self.assertEqual(found, {
                recipe_id for recipe_id in every
                for nutrition in [engine.recipe_summary(recipe_id)['nutrition']]
                if nutrition and nutrition['fiberG'] is not None
                and nutrition['fiberG'] * 1000 >= minimum * engine.recipe_summary(recipe_id)['calories']})
        for bad in (0, -1, True, 'x'):
            for key in ('maxPotassiumMgPer1000Kcal', 'minFiberGPer1000Kcal'):
                with self.assertRaises(EngineInputError):
                    ids(**{key: bad})
        with self.assertRaises(EngineInputError):
            ids(limit=201)
        self.assertEqual(self.engine.profile_recommendations({'limit': 5, 'maxPotassiumMgPer1000Kcal': 500}), [])

    def test_svd_strategy_also_uses_the_calorie_target(self):
        # ch.71: only blend_rrf used targetCaloriesPerMeal before.
        from recipe_app.config import CONFIG
        base = {'userId': 'new-user', 'seedRecipeIds': [3], 'limit': 5}
        saved = {key: CONFIG[key] for key in ('hybrid_strategy', 'hybrid_calorie_weight')}

        def ids(**extra):
            return [i['id'] for i in self.engine.hybrid_recommendations(dict(base, **extra))]

        try:
            CONFIG['hybrid_strategy'] = 'svd_tfidf'
            plain = ids()
            CONFIG['hybrid_calorie_weight'] = 0.0
            self.assertEqual(ids(targetCaloriesPerMeal=500), plain)  # weight 0: same order
            CONFIG['hybrid_calorie_weight'] = 1.0
            self.assertEqual(ids(), plain)  # no target: the weight has no effect
            ranked = ids(targetCaloriesPerMeal=500)
            # calories = 200 + 15 * id; recipe 20 has exactly 500 kcal.
            self.assertEqual(ranked[0], 20)
            distances = [abs(i - 20) for i in ranked]
            self.assertEqual(distances, sorted(distances))
            self.assertNotEqual(ranked, plain)
            # A large target must change the order the other way.
            self.assertEqual(ids(targetCaloriesPerMeal=650)[0], 30)
        finally:
            CONFIG.update(saved)

    def test_calorie_rerank_function(self):
        from recommendation.calorie_rerank import calorie_closeness, rerank_by_calories
        self.assertEqual(calorie_closeness(500, 500), 1.0)
        self.assertAlmostEqual(calorie_closeness(750, 500), 1 / 1.5)
        self.assertEqual(calorie_closeness(None, 500), 0.0)
        self.assertEqual(calorie_closeness(float('nan'), 500), 0.0)
        items = [{'id': 1, 'score': 1.0}, {'id': 2, 'score': 0.9}, {'id': 3, 'score': 0.5}]
        cal = {1: 1000.0, 2: 520.0, 3: 500.0}.get
        self.assertEqual([i['id'] for i in rerank_by_calories(items, cal, 500, 0.0)], [1, 2, 3])
        self.assertEqual([i['id'] for i in rerank_by_calories(items, cal, 500, 1.0)], [3, 2, 1])
        mixed = rerank_by_calories(items, cal, 500, 0.5)
        # 1 and 3 both score exactly 0.75: a tie keeps the incoming order.
        self.assertEqual([i['id'] for i in mixed], [2, 1, 3])
        self.assertEqual(mixed[0]['fusionScore'], 0.9)
        self.assertEqual(rerank_by_calories([], cal, 500, 0.5), [])
        with self.assertRaises(ValueError):
            rerank_by_calories(items, cal, 0, 0.5)
        with self.assertRaises(ValueError):
            rerank_by_calories(items, cal, 500, 1.5)

    def test_dietary_rules_v2_plurals_compounds_and_safe_phrases(self):
        from recommendation.dietary import dietary_flags_from_text
        flags = dietary_flags_from_text(pd.Series([
            'whole chickens | carrots',          # plural -> not vegetarian
            'crabmeat | lemon',                  # compound -> not vegetarian
            'celery ribs | hamburger buns',      # safe for vegetarian, not gluten-free
            'peanut butter | coconut milk',      # dairy-free, not nut-free
            'peanut butter chips | oats',        # chips keep milk -> not dairy-free
            'rice flour | ginger ale',           # gluten-free
            'bisquick | milk',                   # not gluten-free
            'marshmallow cream | sugar',         # vegetarian, not vegan
            'miniature marshmallows',            # gelatin -> not vegetarian
            'vegetable broth | worcestershire sauce',  # anchovies -> not vegetarian
            'basil pesto | water chestnuts',     # pesto -> not nut-free
        ]))
        self.assertEqual(flags['vegetarian'].tolist(),
                         [False, False, True, True, True, True, True, True, False, False, True])
        self.assertEqual(flags['gluten_free'].tolist()[2], False)
        self.assertEqual(flags['dairy_free'].tolist()[3:5], [True, False])
        self.assertEqual(flags['nut_free'].tolist()[3], False)
        self.assertEqual(flags['gluten_free'].tolist()[5:7], [True, False])
        self.assertEqual(flags['vegan'].tolist()[7], False)
        self.assertEqual(flags['nut_free'].tolist()[10], False)

        labelled = dietary_flags_from_text(pd.Series([
            'vegan cream cheese | butter beans | soya milk',
            'chicken-flavored vegetarian seasoning | oyster mushrooms',
            'amaranth flour | bean thread noodles | gluten-free all-purpose baking flour',
        ]))
        self.assertTrue(labelled['vegan'][0] and labelled['dairy_free'][0])
        self.assertTrue(labelled['vegetarian'][1])
        self.assertTrue(labelled['gluten_free'][2])

        dev_audit = dietary_flags_from_text(pd.Series([
            'jumbo eggs | bangers', 'red sea bass | ginger',
            'potatoes | condensed cream of celery soup', 'poultry seasoning | rice',
            "campbell's cheddar cheese soup | clams",
            'tortillas | hummus', 'corn tortillas | salsa | tortilla chips',
        ]))
        self.assertEqual(dev_audit['vegetarian'].tolist(),
                         [False, False, True, True, False, True, True])
        self.assertEqual(dev_audit['gluten_free'].tolist(),
                         [True, True, False, True, False, False, True])

    def test_dietary_rules_v3_only_reject_more(self):
        # ch.76 (audit M3)
        from recommendation import dietary as d
        expected = {
            'dairy_free': (
                ['gruyere', 'provolone', 'monterey jack', 'velveeta', 'gouda', 'romano', 'half & half',
                 'creme fraiche', 'eggnog', 'white chocolate chips', 'basil pesto', 'crepes'],
                ['romano beans', 'creme de menthe', 'coconut milk', 'soy eggnog', 'unsweetened chocolate',
                 'waffle cones', 'malted barley syrup', 'peanut butter', 'vegan pesto']),
            'gluten_free': (
                ['pita', 'baguette', 'ciabatta', 'naan', 'angel food cake', 'ladyfingers', 'fusilli', 'angel hair',
                 'tamari', 'matzoh', 'french-fried onions', 'imitation crabmeat', 'gravy', 'wraps', 'pancakes'],
                ['rice cakes', 'compressed yeast cakes', 'pancake syrup', 'cupcake liners', 'corn tortillas',
                 'gluten-free tamari', 'plastic wrap', 'crispy lettuce wraps', 'licorice root',
                 'pumpkin pie spice', 'glutinous rice flour', 'pizza sauce', 'rice chex', 'masa dough']),
            'vegetarian': (
                ['andouille', 'mortadella', 'wieners', 'pate', 'gravy', 'caesar salad dressing', 'nam pla',
                 'basa fillets', 'red curry paste', 'gummy worms', 'worchestershire sauce', "frog's legs"],
                ['pigeon peas', 'black turtle beans', 'vegetable marrow', 'baby marrows', 'buffalo mozzarella',
                 'canned chilies', 'canned chili peppers', 'fat-free vegetarian chili', 'gravy master',
                 'goat cheese', 'dove dark chocolate miniatures']),
            'vegan': (['eggnog', 'mayo', 'miracle whip', 'ladyfingers', 'cake', 'cookies', 'aioli'],
                      ['soy eggnog', 'vegan mayonnaise', 'english muffin', 'cake flour', 'cookie cutter']),
            'nut_free': (['pignolis', 'amaretto', 'satay sauce', 'trail mix', 'baklava', 'heath candy bars'],
                         ['black turtle beans', 'coconut macaroons', 'water chestnuts', 'molasses', 'corn kernels']),
        }
        for flag, (rejected, accepted) in expected.items():
            items = rejected + accepted
            verdict = d.dietary_flags_from_text(pd.Series(items), d.RULES_V3)[flag].tolist()
            wrong = [i for i, (item, ok) in enumerate(zip(items, verdict)) if ok != (item in accepted)]
            self.assertEqual([items[i] for i in wrong], [], flag)
        # Every safe phrase of v3 keeps what v2 rejected rejected.
        probes = pd.Series([
            'oyster crackers', 'sweet corn cake mix', 'cheesecake', 'wheat rice cakes', 'fish cakes',
            'chicken gravy', 'beef bullion', 'marshmallow creme', 'malted milk', 'soy sauce', 'milk | soy whip',
        ])
        v2 = d.dietary_flags_from_text(probes, d.RULES_V2)
        v3 = d.dietary_flags_from_text(probes, d.RULES_V3)
        self.assertFalse((v3 & ~v2).to_numpy().any())
        self.assertIs(d.RULES, d.RULES_V3)

    def test_excluded_plurals_also_match_the_other_number(self):
        # ch.76 (audit M1)
        from recommendation.ingredient_exclusion import other_forms, request_mask
        self.assertEqual(other_forms('peanuts'), ['peanut'])
        self.assertEqual(other_forms('strawberries'), ['strawberrie', 'strawberry'])
        self.assertEqual(other_forms('strawberry'), ['strawberries'])
        self.assertEqual(other_forms('bay leaves'), ['bay leave', 'bay leaf', 'bay leafe'])
        self.assertEqual(other_forms('turkey'), [])
        for word in ('asparagus', 'hummus', 'watercress', 'egg', 'tofu', 's'):
            self.assertEqual(other_forms(word), [], word)

        def hit(term, value):
            return bool(request_mask(pd.Series([value]), term).iloc[0])

        for term, value in (
            ('peanuts', 'peanut butter'), ('eggs', 'egg | flour'), ('almonds', 'almond extract'),
            ('shrimps', 'shrimp'), ('tomatoes', 'tomato'), ('strawberries', 'strawberry jam'),
            ('cherry', 'cherries'), ('bay leaf', 'bay leaves'), ('hens', 'hen'), ('oats', 'oatmeal'),
            ('pine nuts', 'pine nut'),
        ):
            self.assertTrue(hit(term, value), (term, value))
        self.assertFalse(hit('eggs', 'eggplant'))      # reviewed word list of "egg"
        self.assertFalse(hit('hens', 'kitchen | chicken'))  # short forms start a word
        self.assertFalse(hit('oats', 'floating island'))

    def test_group_words_exclude_the_foods_of_the_group(self):
        # ch.76 (audit M2)
        from recommendation.ingredient_exclusion import (
            GROUPS, STEPS_MARK, excluded_mask, group_of, request_mask)
        self.assertEqual(group_of('tree-nuts'), 'tree nuts')
        self.assertEqual(group_of('dairy products'), 'dairy')
        for word in ('milk', 'egg', 'wheat', 'peanut', 'salmon', 'fish sauce'):
            self.assertIsNone(group_of(word), word)

        def hit(term, value):
            return bool(request_mask(pd.Series([value]), term).iloc[0])

        steps = 'rice' + STEPS_MARK
        for term, value in (
            ('dairy', 'milk | butter'), ('dairy', 'gruyere'), ('dairy', 'tofu and cheese bake'),
            ('dairy', 'use vegan or regular butter'), ('dairy', steps + 'stir in the butter'),
            ('seafood', 'shrimp'), ('seafood', 'cod'), ('shellfish', 'crab'), ('fish', 'salmon fillet'),
            ('gluten', 'all-purpose flour'), ('gluten', steps + 'dust with flour'),
            ('nuts', 'cashews'), ('nut', 'almond extract'), ('nuts', 'peanut oil'), ('nuts', 'coconut'),
            ('tree nuts', 'pecans'), ('soy', 'tofu'), ('soy', 'soymilk'),
            ('meat', 'beef broth'), ('poultry', 'turkey breast'),
        ):
            self.assertTrue(hit(term, value), (term, value))
        for term, value in (
            ('dairy', 'coconut milk | peanut butter'), ('dairy', 'soy milk'),
            ('seafood', 'oyster mushrooms'), ('shellfish', 'salmon'), ('fish', 'shrimp'),
            ('gluten', 'rice flour | corn tortillas'), ('gluten', steps + 'roll and toast the rice'),
            ('nuts', 'nutmeg | water'), ('tree nuts', 'peanut butter'),
            ('meat', 'vegetable broth'), ('meat', steps + 'roast, then mince'), ('milk', 'cheese | butter'),
        ):
            self.assertFalse(hit(term, value), (term, value))
        # Nothing the typed word excluded before is let through.
        texts = pd.Series(['non-dairy topping', 'gluten-free flour', 'shellfish', 'soymilk', 'coconut',
                           'fish sauce', 'meatless balls', 'egg', 'plain rice'])
        for name, (aliases, *_rest) in GROUPS.items():
            for alias in aliases:
                self.assertFalse((excluded_mask(texts, alias) & ~request_mask(texts, alias)).any(), alias)

    def test_engine_uses_group_words_and_keeps_steps_apart(self):
        from recommendation.ingredient_exclusion import BASIC_GROUPS
        engine = self._word_engine()
        kept = lambda term: {i['id'] for i in engine.profile_recommendations(
            {'limit': 50, 'excludedIngredients': [term]})}
        self.assertTrue({9, 10, 12, 13}.isdisjoint(kept('dairy')))  # butter, cheese, (butter)milk
        self.assertIn(14, kept('dairy'))                            # peanut butter, bread
        self.assertTrue({11, 14}.isdisjoint(kept('nuts')))
        fresh = self._word_engine()
        fresh.prepare_groups()
        self.assertEqual(set(fresh._group_masks), set(BASIC_GROUPS))
        self.assertEqual(
            set(fresh._filtered_frame({'excludedIngredients': ['seafood', 'dairy']})['id']),
            set(engine._filtered_frame({'excludedIngredients': ['seafood', 'dairy']})['id']))
        # Kaggle recipes: recovered lines go before the steps.
        cache = build_cache()
        frame = extended_frame()
        merge_extended_catalogue(cache, (frame, cache['tfidf_vectorizer'].transform(frame['content_features'])))
        engine = RecommendationEngine(cache)
        ids = set(engine._filtered_frame({'excludedIngredients': ['meat']})['id'])
        self.assertNotIn(101, ids)  # "bacon bits" only in its steps
        self.assertIn(102, ids)

    def test_hybrid_uses_favourite_cuisines_and_ingredients(self):
        # ch.76 (audit M4)
        from recipe_app.config import CONFIG
        from recommendation.taste_rerank import rerank_by_taste, taste_match
        self.assertEqual(taste_match(['Italian'], ['tomato'], ['italian'], ['basil'], 2.0, 1.0), 2 / 3)
        self.assertEqual(taste_match(['italian'], [], [], [], 2.0, 1.0), 0.0)
        # ch.83: one of several favourite cuisines is a full match.
        self.assertEqual(taste_match(['korean'], [], ['thai', 'korean'], [], 2.0, 1.0), 1.0)
        items = [{'id': 1, 'score': 1.0}, {'id': 2, 'score': 0.9}, {'id': 3, 'score': 0.8}]
        taste = {3: 1.0}.get
        order = lambda w: [i['id'] for i in rerank_by_taste(items, lambda r: taste(r, 0.0), w)]
        self.assertEqual(order(0.0), [1, 2, 3])
        self.assertEqual(order(0.5), [3, 1, 2])
        self.assertEqual(rerank_by_taste([], taste, 0.5), [])
        with self.assertRaises(ValueError):
            rerank_by_taste(items, taste, 1.5)

        base = {'userId': 'new-user', 'seedRecipeIds': [3], 'limit': 8}
        saved = {key: CONFIG[key] for key in ('hybrid_strategy', 'hybrid_taste_weight')}

        def ids(**extra):
            return [i['id'] for i in self.engine.hybrid_recommendations(dict(base, **extra))]

        try:
            for strategy in ('blend_rrf', 'svd_tfidf'):
                CONFIG['hybrid_strategy'] = strategy
                CONFIG['hybrid_taste_weight'] = 0.0
                plain = ids()
                self.assertEqual(ids(favoriteIngredients=['peanut']), plain, strategy)
                CONFIG['hybrid_taste_weight'] = 0.9
                self.assertEqual(ids(), plain, strategy)  # no preference: same order
                liked = ids(favoriteIngredients=['peanut'])
                self.assertIn('peanut', self.engine.get_recipe(liked[0])['ingredients'], strategy)
                self.assertNotEqual(liked, plain, strategy)
                # With a calorie target too, and excluded ingredients still win.
                both = ids(favoriteIngredients=['peanut'], targetCaloriesPerMeal=500,
                           excludedIngredients=['peanuts'])
                self.assertFalse(any('peanut' in self.engine.get_recipe(i)['ingredients'] for i in both))
        finally:
            CONFIG.update(saved)

    def test_cuisine_tags_are_compared_whole(self):
        # ch.83
        from recommendation.cuisines import CUISINE_TAGS, cuisines_of
        self.assertEqual(cuisines_of(['Greek']), {'greek', 'mediterranean'})
        self.assertEqual(cuisines_of(['Southwest Asia (middle East)']), {'middle-eastern'})
        self.assertEqual(cuisines_of(['Southwestern U.S.']), {'american'})
        self.assertEqual(cuisines_of(['south-american', 'Central American', 'north-american',
                                      'chinese-new-year']), set())
        self.assertEqual(cuisines_of(None), set())
        self.assertEqual(len(CUISINE_TAGS), 14)

    def test_round_robin_and_reserved_places(self):
        # ch.83
        from recommendation.cuisines import reserve_places, round_robin
        key = lambda item: (item,)
        self.assertEqual(round_robin([[1, 2, 3], [1, 4], []], 4, key), [1, 4, 2, 3])
        self.assertEqual(round_robin([[1], [1]], 5, key), [1])
        self.assertEqual(round_robin([], 5, key), [])
        self.assertEqual(reserve_places([1, 2, 3, 4], [8, 2], 4, key), [1, 8, 3, 2])
        self.assertEqual(reserve_places([1], [8, 9], 4, key), [1, 8, 9])
        self.assertEqual(reserve_places([1, 2], [], 1, key), [1])

    def _cuisine_engine(self):
        cache = build_cache()
        tags = cache['recipes_df']['tags'].tolist()
        for recipe_id in (1, 2, 4, 5, 7, 8, 10, 11):
            tags[recipe_id - 1] = tags[recipe_id - 1] + ['italian']
        for recipe_id in (25, 29):
            tags[recipe_id - 1] = tags[recipe_id - 1] + ['Vietnamese']
        cache['recipes_df']['tags'] = tags
        return RecommendationEngine(cache)

    def test_profile_balances_cuisines_and_adds_candidates(self):
        # ch.83
        engine = self._cuisine_engine()
        base = {'cuisines': ['italian', 'vietnamese'], 'targetCaloriesPerMeal': 250}
        of = lambda items: [i['cuisines'] for i in items]
        balanced = engine.profile_recommendations(dict(base, limit=4, balanceCuisines=True))
        self.assertEqual(sum('vietnamese' in c for c in of(balanced)), 2)
        self.assertEqual(sum('italian' in c for c in of(balanced)), 2)
        # Short on matches: the usual ranking fills the list, without repeats.
        filled = engine.profile_recommendations(dict(base, limit=15, balanceCuisines=True))
        self.assertEqual(len({i['id'] for i in filled}), 15)

        # The usual part has no cuisine bonus then, so other dishes stay available.
        plain = engine.profile_recommendations(dict(base, limit=2, cuisines=[]))
        more = engine.profile_recommendations(dict(base, limit=2, perCuisineLimit=2))
        self.assertEqual([i['id'] for i in more[:2]], [i['id'] for i in plain])
        self.assertEqual({i['id'] for i in more if 'vietnamese' in i['cuisines']}, {25, 29})
        # The filters still apply to the added candidates (25 has peanuts).
        safe = engine.profile_recommendations(dict(
            base, limit=2, perCuisineLimit=5, excludedIngredients=['peanut']))
        self.assertEqual([i['id'] for i in safe if 'vietnamese' in i['cuisines']], [29])
        for bad in ({'balanceCuisines': 1}, {'perCuisineLimit': 0}):
            with self.assertRaises(EngineInputError):
                engine.profile_recommendations(dict(base, limit=2, **bad))

    def test_hybrid_reserves_places_for_cuisines(self):
        # ch.83
        from recipe_app.config import CONFIG
        engine = self._cuisine_engine()
        base = {'userId': 'new-user', 'seedRecipeIds': [3], 'limit': 4}
        saved = {key: CONFIG[key] for key in ('hybrid_strategy', 'hybrid_cuisine_share')}
        count = lambda items: sum('vietnamese' in i['cuisines'] for i in items)
        try:
            for strategy in ('blend_rrf', 'svd_tfidf'):
                CONFIG['hybrid_strategy'] = strategy
                CONFIG['hybrid_cuisine_share'] = 0.5
                for extra in ({}, {'targetCaloriesPerMeal': 300}):
                    items = engine.hybrid_recommendations(dict(base, cuisines=['vietnamese'], **extra))
                    self.assertEqual(len({i['id'] for i in items}), 4, strategy)
                    self.assertEqual(count(items), 2, strategy)
                both = engine.hybrid_recommendations(dict(base, cuisines=['italian', 'vietnamese']))
                self.assertGreaterEqual(count(both), 1, strategy)
                # Excluded ingredients and rated recipes never come back as reserved picks.
                for extra in ({'excludedIngredients': ['peanut']}, {'ratedRecipeIds': [25]}):
                    items = engine.hybrid_recommendations(
                        dict(base, cuisines=['vietnamese'], **extra))
                    self.assertNotIn(25, [i['id'] for i in items], strategy)
                plain = engine.hybrid_recommendations(dict(base))
                CONFIG['hybrid_cuisine_share'] = 0.0
                self.assertEqual([i['id'] for i in engine.hybrid_recommendations(dict(base))],
                                 [i['id'] for i in plain], strategy)
        finally:
            CONFIG.update(saved)

    def test_clustering_k_selection_finds_separated_blobs(self):
        import numpy as np
        from scipy.sparse import csr_matrix
        from recommendation import clustering as cl
        rng = np.random.default_rng(0)
        centers = np.array([[0, 0], [10, 0], [0, 10]], dtype=float)
        points = np.vstack([c + rng.normal(0, 0.5, size=(60, 2)) for c in centers])
        rows = cl.evaluate_k(csr_matrix(points.astype('float32')), range(2, 7))
        self.assertEqual(cl.best_silhouette_k(rows), 3)
        self.assertEqual(cl.elbow_k(rows), 3)
        best = next(r for r in rows if r['k'] == 3)
        self.assertGreater(best['silhouette_mean'], 0.7)

    def test_prisma_only_url_params_are_stripped_for_psycopg(self):
        from recipe_app.config import libpq_database_url
        self.assertEqual(
            libpq_database_url('postgresql://u:p@localhost:5432/Food?schema=auth'),
            'postgresql://u:p@localhost:5432/Food',
        )
        self.assertEqual(
            libpq_database_url(
                'postgresql://u:p@h/db?schema=app&sslmode=require&connection_limit=5'
            ),
            'postgresql://u:p@h/db?sslmode=require',
        )
        self.assertEqual(libpq_database_url('postgresql://h/db'), 'postgresql://h/db')

    def test_categories_are_derived_from_plural_tags(self):
        from recommendation.categories import derive_category
        self.assertEqual(self.engine.get_recipe(3)['category'], 'soup')
        self.assertEqual(self.engine.get_recipe(1)['category'], 'breakfast')
        self.assertEqual(derive_category(['desserts', 'dinner-party']), 'dessert')
        self.assertEqual(derive_category(['side-dishes', 'lunch']), 'side_dish')
        self.assertEqual(derive_category(['main-dish', 'lunch']), 'main_dish')
        self.assertEqual(derive_category(None), 'other')

    def test_meal_role_rules(self):
        from recommendation.categories import derive_category, is_component_name
        # Components are recognised by the head noun of the first name segment.
        self.assertEqual(derive_category(['main-dish'], 'new york style pizza crust'), 'condiment')
        # "with" makes it a dish name; its real tags (brunch + desserts) make it a dessert.
        self.assertEqual(
            derive_category(['sauces', 'desserts', 'brunch'], 'up those antioxidants with blueberry sauce'),
            'dessert',
        )
        self.assertTrue(is_component_name('faux fredo pasta sauce  so easy'))
        self.assertFalse(is_component_name('steak with country sauce'))
        self.assertFalse(is_component_name('meat crust pizza'))
        self.assertFalse(is_component_name('baked scrambled tofu w  cheese sauce'))
        self.assertTrue(is_component_name('saudi kabsa spice mix'))
        self.assertFalse(is_component_name('cajun snack mix'))
        # Breakfast/brunch recipes that are also tagged as desserts are desserts.
        self.assertEqual(derive_category(['breakfast', 'desserts'], 'amish apple crisp'), 'dessert')
        self.assertEqual(derive_category(['breakfast'], 'caramel french toast'), 'breakfast')
        # v3: breakfast-tagged drinks are beverages.
        self.assertEqual(derive_category(['breakfast', 'smoothies'], 'kiwi smoothie'), 'beverage')

    def test_dietary_flags_are_screened_by_ingredients(self):
        from service.engine import dietary_flags_from_ingredients
        flags = dietary_flags_from_ingredients(pd.Series([
            'potatoes | kielbasa | onion',
            'rice | black beans | nutmeg',
            'spaghetti | parmesan cheese',
            'eggs | eggplant',
        ]))
        self.assertEqual(flags['vegetarian'].tolist(), [False, True, True, True])
        self.assertEqual(flags['vegan'].tolist(), [False, True, False, False])
        self.assertEqual(flags['nut_free'].tolist(), [True, True, True, True])
        self.assertEqual(flags['gluten_free'].tolist(), [True, True, False, True])
        self.assertEqual(flags['dairy_free'].tolist(), [True, True, False, True])

    def test_similar_recipes_and_lookup(self):
        items = self.engine.similar_recipes({'recipeIds': [3], 'limit': 3})
        self.assertEqual(len(items), 3)
        self.assertTrue(all('chicken' in item['name'] for item in items))
        self.assertEqual(self.engine.get_recipe(3)['steps'], ['cook'])
        self.assertIsNone(self.engine.get_recipe(999))
        self.assertTrue(self.engine.search('veggie', 5))

    def test_steps_stored_as_csv_text_are_parsed(self):
        # data_cache.pkl keeps 'steps' as the CSV string, unlike ingredients/tags.
        cache = build_cache()
        cache['recipes_df']['steps'] = "['boil water', 'add rice, then stir']"
        engine = RecommendationEngine(cache)
        self.assertEqual(engine.get_recipe(1)['steps'], ['boil water', 'add rice, then stir'])

    def test_search_pages_cover_every_match_once(self):
        first = self.engine.search_page('veggie', 8, 0)
        self.assertEqual(first['total'], 20)  # ids 1..30 that are not multiples of 3
        ids = []
        for offset in range(0, first['total'], 8):
            ids += [item['id'] for item in self.engine.search_page('veggie', 8, offset)['items']]
        self.assertEqual(len(ids), 20)
        self.assertEqual(len(set(ids)), 20)
        self.assertEqual(self.engine.search_page('veggie', 8, 40)['items'], [])
        with self.assertRaises(EngineInputError):
            self.engine.search_page('veggie', 8, -1)

    def test_hidden_recipes_are_left_out_before_paging(self):
        # ch.131: recipes hidden by admins never come back from a search,
        # a search by ingredients or the similar list; pages stay full.
        everything = self.engine.search_page('veggie', 50, 0)
        hidden = [item['id'] for item in everything['items'][:2]]
        answer = self.engine.search_recipes({'q': 'veggie', 'limit': 8, 'offset': 0, 'excludeRecipeIds': hidden})
        self.assertEqual(answer['total'], everything['total'] - 2)
        self.assertEqual(len(answer['items']), 8)
        self.assertFalse({item['id'] for item in answer['items']} & set(hidden))
        with self.assertRaises(EngineInputError):
            self.engine.search_recipes({'q': 'veggie', 'limit': '8'})

        pantry = self.engine.recipes_by_ingredients({'ingredients': ['chicken'], 'limit': 50})
        gone = [pantry['items'][0]['id']]
        fewer = self.engine.recipes_by_ingredients({'ingredients': ['chicken'], 'limit': 50, 'excludeRecipeIds': gone})
        self.assertEqual(fewer['total'], pantry['total'] - 1)
        self.assertNotIn(gone[0], [item['id'] for item in fewer['items']])

        similar = self.engine.similar_recipes({'recipeIds': [3], 'limit': 3})
        skipped = similar[0]['id']
        again = self.engine.similar_recipes({'recipeIds': [3], 'limit': 3, 'excludeRecipeIds': [skipped]})
        self.assertEqual(len(again), 3)
        self.assertNotIn(skipped, [item['id'] for item in again])

    def _word_engine(self):
        cache = build_cache()
        recipes = cache['recipes_df']
        names = {
            1: 'pho bo', 2: 'photo cake', 3: 'honey ham', 4: 'graham crackers',
            5: 'chicken noodle soup', 6: 'soup with chicken', 7: 'chickens on rice',
            8: "mom's berries tart", 9: 'eggs benedict', 10: 'eggplant parmesan',
        }
        ingredients = {
            9: ['eggs', 'butter'], 10: ['eggplant', 'cheese'],
            11: ['walnuts', 'flour'], 12: ['nutmeg', 'milk'],
            13: ['buttermilk', 'flour'], 14: ['peanut butter', 'bread'],
            15: ['soymilk', 'oats'], 16: ['cornstarch', 'water'],
            17: ['peppercorns', 'beef'], 18: ['olive oil', 'basil'],
            19: ['eggnog', 'rum'], 20: ['nutmeg', 'eggs'],
        }
        for rid, name in names.items():
            recipes.loc[recipes['id'] == rid, 'name'] = name
        for rid, items in ingredients.items():
            recipes.at[recipes.index[recipes['id'] == rid][0], 'ingredients'] = items
        cache['n_ratings_map'] = pd.Series(
            [100 if rid == 6 else 0 for rid in recipes['id']], index=recipes['id'])
        return RecommendationEngine(cache)

    def test_search_matches_whole_words_in_any_order(self):
        engine = self._word_engine()
        ids = lambda q: [i['id'] for i in engine.search_page(q, 50, 0)['items']]
        self.assertEqual(ids('pho'), [1])            # not "photo"
        self.assertEqual(ids('ham'), [3])            # not "graham"
        self.assertEqual(ids('berry'), [8])          # singular finds "berries"
        self.assertEqual(ids('eggs'), [9])           # not "eggplant"
        self.assertEqual(ids('egg'), [9])
        # Both words, any order. Names holding the phrase ("chicken soup 12")
        # come first although 6 is the most rated; then 6, then 5.
        soup = ids('chicken soup')
        self.assertEqual(soup[-2:], [6, 5])
        self.assertTrue(all('chicken soup' in engine.get_recipe(i)['name'] for i in soup[:-2]))
        self.assertIn(7, ids('chicken'))             # plural of the name word
        self.assertEqual(ids("mom's tart"), [8])     # the lone "s" is ignored
        self.assertEqual(engine.search_page('!!', 5, 0), {'items': [], 'total': 0})

    def test_excluded_ingredients_skip_only_reviewed_words(self):
        engine = self._word_engine()
        kept = lambda term: {i['id'] for i in engine.profile_recommendations(
            {'limit': 50, 'excludedIngredients': [term]})}
        egg = kept('egg')
        self.assertTrue({9, 19, 20}.isdisjoint(egg))  # eggs, eggnog
        self.assertIn(10, egg)                       # eggplant is not an egg
        nut = kept('nut')
        self.assertTrue({11, 14}.isdisjoint(nut))    # walnuts, peanut butter
        self.assertIn(12, nut)                       # nutmeg is not
        self.assertIn(1, nut)                        # rice, beans
        self.assertTrue({12, 13, 15}.isdisjoint(kept('milk')))  # buttermilk, soymilk
        self.assertNotIn(15, kept('soy'))            # soymilk (word ending would miss it)
        corn = kept('corn')
        self.assertNotIn(16, corn)                   # cornstarch
        self.assertIn(17, corn)                      # peppercorns are not corn
        self.assertNotIn(18, kept('oil'))
        self.assertNotIn(14, kept('peanut butter'))
        # Cached masks: same answer again, and combined with other filters.
        self.assertEqual(kept('nut'), nut)
        both = {i['id'] for i in engine.profile_recommendations({
            'limit': 50, 'excludedIngredients': ['nut', 'egg'], 'excludeRecipeIds': [10]})}
        self.assertTrue({9, 10, 11, 14, 19, 20}.isdisjoint(both))
        self.assertIn(12, both)
        self.assertLessEqual(len(engine._exclusion_cache), 64)

    def test_only_recipe_ids_checks_dishes_against_every_filter(self):
        ask = lambda **more: {i['id'] for i in self.engine.profile_recommendations(
            {'limit': 5, 'onlyRecipeIds': [3, 5, 7, 999], **more})}
        self.assertEqual(ask(), {3, 5, 7})
        self.assertEqual(ask(dietary=['vegetarian']), {5, 7})
        self.assertEqual(ask(excludedIngredients=['peanut']), {3, 7})
        self.assertEqual(ask(maxCookMinutes=14), {3})
        self.assertEqual(ask(onlyRecipeIds=[]), set())   # not "no limit"
        with self.assertRaises(EngineInputError):
            ask(onlyRecipeIds=['3'])

    def test_recipes_by_ingredients_at_hand(self):
        answer = self.engine.recipes_by_ingredients({'ingredients': ['Rice', 'beans', 'unicorn'], 'limit': 50})
        self.assertEqual(answer['unknown'], ['unicorn'])
        self.assertEqual(answer['withAll'], 0)
        self.assertEqual(answer['total'], 20)
        first = answer['items'][0]
        self.assertEqual((first['matchedTerms'], first['atHand'], first['toBuy']), (2, ['beans', 'rice'], []))
        last = answer['items'][-1]
        self.assertEqual((last['matchedTerms'], last['toBuy']), (1, ['peanut']))
        # Salt is never missing; the most rated of equal recipes comes first.
        soups = self.engine.recipes_by_ingredients({'ingredients': ['chicken'], 'limit': 3})
        self.assertEqual((soups['total'], soups['withAll']), (10, 10))
        self.assertEqual(soups['items'][0]['toBuy'], [])
        self.assertEqual([i['id'] % 7 for i in soups['items']], [6, 6, 5])
        second = self.engine.recipes_by_ingredients({'ingredients': ['chicken'], 'limit': 3, 'offset': 3})
        self.assertTrue({i['id'] for i in soups['items']}.isdisjoint({i['id'] for i in second['items']}))
        for bad in ({}, {'ingredients': []}, {'ingredients': ['x'] * 16}, {'ingredients': ['rice'], 'offset': -1}):
            with self.assertRaises(EngineInputError):
                self.engine.recipes_by_ingredients(bad)

    def test_a_food_is_not_what_is_made_from_it(self):
        from recommendation.pantry import term_matches
        for term, name in (('egg', 'eggs'), ('eggs', 'egg'), ('chicken', 'boneless chicken breasts'),
                           ('lemon', 'lemon juice'), ('tomato sauce', 'tomato sauce'), ('milk', 'skim milk'),
                           ('peanut butter', 'creamy peanut butter'), ('coconut milk', 'coconut milk'),
                           ('butter', 'unsalted butter'), ('soy sauce', 'low sodium soy sauce')):
            self.assertTrue(term_matches(term, name), (term, name))
        for term, name in (('egg', 'eggplant'), ('egg', 'egg noodles'), ('tomato', 'tomato paste'),
                           ('chicken', 'chicken broth'), ('milk', 'coconut milk'), ('butter', 'peanut butter'),
                           ('cream', 'cream cheese'), ('garlic', 'garlic powder'), ('rice', 'rice vinegar'),
                           ('milk', 'buttermilk'), ('tomato', 'potato'), ('tomato', 'tomato juice')):
            self.assertFalse(term_matches(term, name), (term, name))

    def test_exclusion_lists_never_skip_the_ingredient_itself(self):
        from recommendation.ingredient_exclusion import _COMPILED
        real = {
            'egg': ['egg', 'eggs', 'eggnog', 'eggwhites'],
            'nut': ['nut', 'nuts', 'walnut', 'peanuts', 'coconut', 'nutella'],
            'ham': ['ham', 'hams', 'hambone', 'hamhock'],
            'pea': ['pea', 'peas', 'chickpeas', 'snowpeas'],
            'corn': ['corn', 'cornstarch', 'cornmeal', 'popcorn'],
            'oil': ['oil', 'oils', 'oiled', 'oliveoil', 'hotoil', 'aioli'],
            'wheat': ['wheat', 'buckwheat', 'wholewheat', 'wheatgerm'],
        }
        for term, words in real.items():
            for word in words:
                self.assertIsNone(_COMPILED[term].fullmatch(word), (term, word))

    def test_word_match_helpers(self):
        from recommendation.word_match import query_words, word_forms
        self.assertEqual(query_words("Mom's  Chicken-Soup chicken 7 up"),
                         ['mom', 'chicken', 'soup', '7', 'up'])
        self.assertEqual(word_forms('berries'), ['berries', 'berrie', 'berri', 'berry'])
        self.assertEqual(word_forms('glass'), ['glass'])

    def test_batch_lookup_keeps_order_and_skips_unknown(self):
        items = self.engine.recipes_by_ids({'recipeIds': [3, 999, 1, 3]})
        self.assertEqual([item['id'] for item in items], [3, 1])
        self.assertIn('name', items[0])
        for payload in ({}, {'recipeIds': []}, {'recipeIds': [0]}, {'recipeIds': ['1']},
                        {'recipeIds': [True]}, {'recipeIds': list(range(1, 202))}):
            with self.assertRaises(EngineInputError):
                self.engine.recipes_by_ids(payload)

    def test_a_swap_can_combine_two_full_exclusion_lists(self):
        # Plan (30) + current profile (30); the last term must still be applied.
        unused = ['zz{:02d}'.format(i) for i in range(59)]
        payload = {'limit': 50, 'excludedIngredients': unused + ['peanut']}
        ids = {item['id'] for item in self.engine.profile_recommendations(payload)}
        expected = {item['id'] for item in self.engine.profile_recommendations(
            {'limit': 50, 'excludedIngredients': ['peanut']})}
        everything = {item['id'] for item in self.engine.profile_recommendations({'limit': 50})}
        self.assertEqual(ids, expected)
        self.assertLess(ids, everything)
        with self.assertRaises(EngineInputError):
            self.engine.profile_recommendations(
                {'limit': 50, 'excludedIngredients': unused + ['peanut', 'egg']})
        # Other lists keep the limit of 30.
        with self.assertRaises(EngineInputError):
            self.engine.profile_recommendations({'favoriteIngredients': unused[:31]})

    def test_parallel_requests_share_one_scan_of_a_term(self):
        from concurrent.futures import ThreadPoolExecutor
        from unittest import mock
        from service import engine as engine_module

        real, calls = engine_module.request_mask, []

        def slow(text, term, basic):
            calls.append(term)
            time.sleep(0.1)
            return real(text, term, basic)

        with mock.patch.object(engine_module, 'request_mask', slow), \
                ThreadPoolExecutor(4) as pool:
            masks = list(pool.map(self.engine._excluded, ['zzshared'] * 4))
        self.assertEqual(calls, ['zzshared'])
        self.assertTrue(all(mask is masks[0] for mask in masks))
        self.assertEqual(self.engine._exclusion_scans, {})

        # A failed scan is not kept and does not block the next request.
        with mock.patch.object(engine_module, 'request_mask', side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.engine._excluded('zzfails')
        self.assertFalse(self.engine._excluded('zzfails').any())

    def test_invalid_payloads_are_rejected(self):
        for payload in (
            {'limit': 0}, {'dietary': ['keto']}, {'categories': ['brunch']},
            {'targetCaloriesPerMeal': -1}, {'maxCookMinutes': True},
            {'targetMacroShares': [0.3, 0.3, 0.4]},
            {'targetMacroShares': {'protein': 0.5, 'fat': 0.5, 'carbohydrate': 0.5}},
        ):
            with self.assertRaises(EngineInputError):
                self.engine.profile_recommendations(payload)

    def test_macro_fit_prefers_recipes_close_to_target_split(self):
        from recommendation.recommendations import macro_fit
        frame = pd.DataFrame({
            # 50 g protein, 0 fat, 0 carb -> 100 % protein; balanced 25/25/50.
            'protein_pdv': [100, 50], 'total_fat_pdv': [0, 0.25 * 400 / 9 / 65 * 100],
            'carbohydrates_pdv': [0, 0.5 * 400 / 4 / 300 * 100],
        })
        fit = macro_fit(frame, {'protein': 0.25, 'fat': 0.25, 'carbohydrate': 0.5})
        self.assertAlmostEqual(fit.iloc[1], 1.0, places=6)
        self.assertAlmostEqual(fit.iloc[0], 0.25, places=6)  # L1 distance 1.5 -> 1 - 0.75


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        holder = cls.holder = EngineHolder(build_cache)
        holder.set_engine(RecommendationEngine(build_cache()))
        cls.server = MlServer(
            ('127.0.0.1', 0), make_handler(holder, token='secret-token')
        )
        cls.base = 'http://127.0.0.1:{}'.format(cls.server.server_address[1])
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def request(self, path, body=None, token='secret-token'):
        data = json.dumps(body).encode() if body is not None else None
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['X-Service-Token'] = token
        request = Request(self.base + path, data=data, headers=headers)
        try:
            with urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read())
        except HTTPError as error:
            return error.code, json.loads(error.read())

    def test_health_is_public_and_reports_ready(self):
        status, body = self.request('/health', token=None)
        self.assertEqual(status, 200)
        self.assertEqual(body['recipes'], 30)

    def test_token_is_required(self):
        status, _ = self.request('/recipes/1', token='wrong')
        self.assertEqual(status, 401)

    def test_profile_endpoint_and_validation(self):
        status, body = self.request('/recommendations/profile', {'limit': 3})
        self.assertEqual(status, 200)
        self.assertEqual(len(body['items']), 3)
        status, _ = self.request('/recommendations/profile', {'limit': 'x'})
        self.assertEqual(status, 400)

    def test_recipe_not_found(self):
        status, body = self.request('/recipes/4242')
        self.assertEqual((status, body['error']), (404, 'recipe_not_found'))

    def test_unexpected_get_errors_return_json(self):
        # ch.76 (audit M6): the connection used to close without a response.
        engine = self.holder.get()[0]
        engine.get_recipe = lambda recipe_id: (_ for _ in ()).throw(sqlite3.OperationalError('disk I/O error'))
        try:
            with self.assertLogs('ml_service', level='ERROR'):
                status, body = self.request('/recipes/1')
            self.assertEqual((status, body), (500, {'error': 'internal_error'}))
        finally:
            del engine.get_recipe
        self.assertEqual(self.request('/recipes/1')[0], 200)
        self.assertEqual(self.request('/recipes/x')[0], 400)
        self.assertEqual(self.request('/recipes?q=veggie&limit=2')[0], 200)
        self.assertEqual(self.request('/nothing')[0], 404)

    def test_posts_log_how_long_they_took(self):
        with self.assertLogs('ml_service', level='INFO') as logs:
            status, _ = self.request('/recommendations/profile', {'limit': 3})
        self.assertEqual(status, 200)
        self.assertTrue(any(
            'POST /recommendations/profile: HTTP 200 in ' in line and '(3 items)' in line
            for line in logs.output
        ), logs.output)

    def test_a_client_that_stopped_waiting_gives_one_warning(self):
        # The Backend gives up after 15 s; the answer used to end in a traceback.
        engine = self.holder.get()[0]
        started, answered = threading.Event(), threading.Event()

        def slow(payload):
            started.set()
            time.sleep(0.5)
            answered.set()
            return []

        engine.profile_recommendations = slow
        try:
            with self.assertLogs('ml_service', level='WARNING') as logs:
                connection = socket.create_connection(self.server.server_address, timeout=5)
                body = b'{"limit": 3}'
                connection.sendall(
                    b'POST /recommendations/profile HTTP/1.1\r\nHost: x\r\n'
                    b'X-Service-Token: secret-token\r\nContent-Type: application/json\r\n'
                    + b'Content-Length: %d\r\n\r\n' % len(body) + body
                )
                self.assertTrue(started.wait(5))
                # Close with a reset, as a client that aborts its request does.
                connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
                connection.close()
                self.assertTrue(answered.wait(5))
                deadline = time.time() + 5
                while time.time() < deadline and not any('closed the connection' in line for line in logs.output):
                    time.sleep(0.05)
            self.assertTrue(any(
                'POST /recommendations/profile: the client closed the connection after' in line
                for line in logs.output
            ), logs.output)
        finally:
            del engine.profile_recommendations
        self.assertEqual(self.request('/recommendations/profile', {'limit': 3})[0], 200)

    def test_connections_that_arrive_together_are_not_refused(self):
        # ch.84: nothing accepts here, so only the waiting queue decides.
        server = MlServer(('127.0.0.1', 0), make_handler(EngineHolder(lambda: None)))
        self.addCleanup(server.server_close)
        for _ in range(40):
            connection = socket.create_connection(server.server_address, timeout=5)
            self.addCleanup(connection.close)

    def test_loading_and_failed_are_told_apart(self):
        # ch.76 (audit M5): the Backend reads this status.
        def failing():
            raise MemoryError

        for loader, expected in ((None, 'loading'), (failing, 'failed')):
            holder = EngineHolder(loader)
            if loader:
                with self.assertLogs('ml_service', level='ERROR'):
                    holder._load()
            server = MlServer(('127.0.0.1', 0), make_handler(holder))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                with self.assertRaises(HTTPError) as caught:
                    urlopen('http://127.0.0.1:{}/recipes/1'.format(server.server_address[1]), timeout=5)
                self.assertEqual(caught.exception.code, 503)
                self.assertEqual(json.loads(caught.exception.read())['status'], expected)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == '__main__':
    unittest.main()
