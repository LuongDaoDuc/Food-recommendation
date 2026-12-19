"""Recommendation engine used by the ML HTTP service.

The engine wraps the artifacts produced by the offline pipeline
(``recipes_processed.csv``, ``cf_interactions.csv`` and
``recommendation_models.joblib``) and exposes request-level operations:
recipe lookup/search, profile-based (cold-start) ranking, hybrid ranking for
users with history (by default a reciprocal-rank-fusion blend of Item-CF,
TF-IDF and popularity; the original SVD + TF-IDF ranking stays selectable via
``CONFIG['hybrid_strategy']``) and content similarity. It contains no HTTP code so it
can be unit tested with a small in-memory data cache.
"""

import math
import threading
from collections import OrderedDict

import numpy as np
import pandas as pd
from sklearn.metrics.pairwise import cosine_similarity

from recipe_app.config import (
    CONFIG, EXCLUDE_INCOMPLETE_ON_EXCLUSION, RECOVERED_INGREDIENTS_ENABLED,
)
from recommendation.calorie_rerank import rerank_by_calories
from recommendation.categories import derive_category
from recommendation.cuisines import cuisines_of, reserve_places, round_robin
from recommendation.data_loader import SOURCE_KAGGLE, _parse_recipe_list
from recommendation.dedup import normalized_name
from recommendation.dietary import DIETARY_FLAGS, dietary_flags_from_text
from recommendation.pantry import LazyPantry, PantryIndex
from recommendation.item_cf import ItemCF, reciprocal_rank_fusion
from recommendation.ingredient_exclusion import (
    BASIC_GROUPS, NAME_MARK, STEPS_MARK, basic_mask, request_mask,
)
from recommendation.recipe_extras import (
    MICRONUTRIENT_COLUMNS, RecipeExtras, has_alternatives, names_not_in_lines,
)
from recommendation.taste_rerank import rerank_by_taste, taste_match
from recommendation.word_match import (
    contains_word_mask, phrase_regex, query_words, substring_prefilter,
    word_regex,
)
from recommendation.recommendations import (
    content_based_recommendation, hybrid_recommendations,
    recommend_for_new_user,
)

CATEGORIES = (
    'breakfast', 'appetizer', 'main_dish', 'side_dish', 'dessert',
    'beverage', 'salad', 'soup', 'bread', 'condiment', 'other',
)
NUTRITION_FIELDS = (
    'total_fat_pdv', 'sugar_pdv', 'sodium_pdv', 'protein_pdv',
    'saturated_fat_pdv', 'carbohydrates_pdv',
)
_RANKING_COLUMNS = (
    'id', 'name', 'minutes', 'ingredients', 'tags', 'category', 'calories',
    'protein_pdv', 'total_fat_pdv', 'carbohydrates_pdv',
    *DIETARY_FLAGS,
)
# Enrichment column -> API key (per serving, as published by Food.com).
GRAM_FIELDS = (
    ('calories_kcal', 'calories'),
    ('protein_g', 'proteinG'),
    ('fat_g', 'fatG'),
    ('saturated_fat_g', 'saturatedFatG'),
    ('carbohydrate_g', 'carbohydrateG'),
    ('fiber_g', 'fiberG'),
    ('sugar_g', 'sugarG'),
    ('sodium_mg', 'sodiumMg'),
    ('cholesterol_mg', 'cholesterolMg'),
)
# Kaggle "Food.com - Recipes and Reviews" export (recipe_enrichment.csv).
NUTRITION_SOURCE = 'foodcom_grams'
# Which Food.com scrape a recipe comes from: RAW_recipes.csv (tags, ratings,
# used to train the models) or the Kaggle export only (extended catalogue:
# category from a classifier, no dietary flags, ratingsCount = ReviewCount).
CATALOGUE_RAW = 'foodcom_raw'
CATALOGUE_KAGGLE = 'foodcom_kaggle'
MAX_RESULTS = 200
# ch.129: dishes within a potassium limit rarely meet the other targets too,
# so a meal plan may ask for a longer list of them.
MAX_LOW_POTASSIUM_RESULTS = 1000
# ch.110: micronutrient-rich candidates are chosen among this many times their
# number of best-fitting trusted recipes; amounts are compared at the slot's
# calories, with servings kept to 0.5-2 as in the planner.
MICRONUTRIENT_RICH_POOL = 4
MICRONUTRIENT_RICH_SCALE = (0.5, 2.0)
MICRONUTRIENT_KEYS = tuple(key for _, key in MICRONUTRIENT_COLUMNS)
MAX_SEARCH_OFFSET = 10000
MAX_PANTRY_TERMS = 15
# A meal swap sends the plan's excluded ingredients plus the ones now in the
# profile; the Backend stores at most 30 in each (chapter 77).
MAX_EXCLUDED_INGREDIENTS = 60
# Excluded-ingredient masks kept (chapter 50), enough for two full requests.
EXCLUSION_CACHE_SIZE = 2 * MAX_EXCLUDED_INGREDIENTS

# Ingredient-level dietary screening lives in recommendation/dietary.py and is
# shared with the preprocessing pipeline (the tag-based fuzzy flags let e.g.
# a "vegetarian" recipe contain sausage). Flags are recomputed on load so
# older artifacts are screened with the current rules.


def dietary_flags_from_ingredients(search_text):
    """Return a DataFrame of ingredient-screened dietary flags."""
    return dietary_flags_from_text(search_text)


class EngineInputError(ValueError):
    """Raised when a request payload is invalid."""


def _clean_number(value):
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _as_bool(value):
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    number = _clean_number(value)
    return bool(number) if number is not None else False


def _as_list(value):
    return list(value) if isinstance(value, (list, tuple)) else []


def _positive_int(payload, key, default, maximum):
    value = payload.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise EngineInputError('{} must be an integer.'.format(key))
    if not 1 <= value <= maximum:
        raise EngineInputError(
            '{} must be between 1 and {}.'.format(key, maximum)
        )
    return value


def _string_list(payload, key, max_items=30, max_length=60):
    value = payload.get(key, [])
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > max_items:
        raise EngineInputError(
            '{} must be a list of at most {} strings.'.format(key, max_items)
        )
    result = []
    for item in value:
        if not isinstance(item, str) or not 0 < len(item.strip()) <= max_length:
            raise EngineInputError(
                '{} items must be non-empty strings of at most {} '
                'characters.'.format(key, max_length)
            )
        result.append(item.strip().lower())
    return result


# ch.131: ids a request may leave out: up to 1,000 recipes hidden by admins
# plus 2,000 of the person's own (blocked, rated 1-2 stars, earlier plans).
MAX_EXCLUDED_IDS = 3000


def _id_list(payload, key, max_items=500):
    value = payload.get(key, [])
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > max_items:
        raise EngineInputError(
            '{} must be a list of at most {} recipe IDs.'.format(key, max_items)
        )
    if any(isinstance(item, bool) or not isinstance(item, int) for item in value):
        raise EngineInputError('{} must contain integer recipe IDs.'.format(key))
    return list(dict.fromkeys(value))


class RecommendationEngine:
    """Serve recommendations from a loaded data cache."""

    def __init__(self, data_cache):
        self.data_cache = data_cache
        self.extras = data_cache.get('recipe_extras') or RecipeExtras()
        recipes_df = data_cache['recipes_df']
        # Kaggle-only recipes (extended catalogue) have no RAW tags: their
        # category comes from kaggle_category_model, and their ingredient list
        # is incomplete, so they never satisfy a dietary flag.
        is_kaggle = (
            (recipes_df['source'] == SOURCE_KAGGLE).to_numpy()
            if 'source' in recipes_df.columns
            else np.zeros(len(recipes_df), dtype=bool)
        )
        self.extended_count = int(is_kaggle.sum())
        if 'tags' in recipes_df.columns:
            # Re-derive categories with the current tag + name rules so
            # existing artifacts need not be reprocessed.
            names = (
                recipes_df['name'] if 'name' in recipes_df.columns
                else pd.Series([None] * len(recipes_df), index=recipes_df.index)
            )
            current = (
                recipes_df['category'] if 'category' in recipes_df.columns
                else pd.Series([None] * len(recipes_df), index=recipes_df.index)
            )
            recipes_df['category'] = [
                category if kaggle else derive_category(tags, name)
                for tags, name, category, kaggle in zip(
                    recipes_df['tags'], names, current, is_kaggle
                )
            ]
        self.recipes_df = recipes_df
        self.n_ratings_map = data_cache['n_ratings_map']
        self.details = recipes_df.set_index('id', drop=False)
        available = [c for c in _RANKING_COLUMNS if c in recipes_df.columns]
        # A narrow frame keeps per-request copies in the ranking code cheap.
        self.ranking_df = recipes_df[available].copy()
        self.ranking_df['_search_text'] = (
            self.ranking_df['ingredients'].apply(
                lambda items: ' | '.join(str(i).lower() for i in items)
                if isinstance(items, list) else ''
            )
        )
        self.ranking_df['_name_lower'] = (
            self.ranking_df['name'].fillna('').astype(str).str.lower()
        )
        self.ranking_df['_cuisines'] = (
            self.ranking_df['tags'].map(cuisines_of) if 'tags' in self.ranking_df.columns
            else [cuisines_of(None)] * len(self.ranking_df)
        )
        self._exclusion_cache = OrderedDict()
        self._exclusion_lock = threading.Lock()
        self._exclusion_scans = {}  # term -> lock of its running scan (ch.77)
        self._group_masks = {}  # basic food groups (ch.76), never evicted
        self._group_locks = {name: threading.Lock() for name in BASIC_GROUPS}
        # Kaggle recipes whose RecipeIngredientParts lost lines (ch.53): the
        # lost names are unknown, so a request that excludes ingredients
        # leaves them out (positional over ranking_df).
        lines = (
            pd.to_numeric(recipes_df['missing_ingredient_lines'], errors='coerce')
            .fillna(0).astype(int).to_numpy()
            if 'missing_ingredient_lines' in recipes_df.columns
            else np.zeros(len(recipes_df), dtype=int)
        )
        self._incomplete = lines > 0
        self.pantry = LazyPantry(lambda: PantryIndex(
            self.ranking_df['ingredients'],
            self.ranking_df['id'].map(self.n_ratings_map).fillna(0).to_numpy(), lines))
        self.incomplete_count = int(self._incomplete.sum())
        self.exclude_incomplete = EXCLUDE_INCOMPLETE_ON_EXCLUSION
        flags = dietary_flags_from_ingredients(
            self.ranking_df.loc[~is_kaggle, '_search_text'])
        if is_kaggle.any():
            flags = flags.reindex(self.ranking_df.index, fill_value=False)
            # Excluded ingredients are also looked for in the name and the
            # steps, which often mention what the ingredient list lacks.
            steps = recipes_df.loc[is_kaggle, 'steps'] if 'steps' in recipes_df.columns else ''
            self.ranking_df.loc[is_kaggle, '_search_text'] = (
                self.ranking_df.loc[is_kaggle, '_search_text'] + NAME_MARK
                + self.ranking_df.loc[is_kaggle, '_name_lower'] + STEPS_MARK
                + pd.Series(steps, index=self.ranking_df.index[is_kaggle]).fillna('').astype(str).str.lower()
            )
        self._use_recovered_lines()
        for flag in DIETARY_FLAGS:
            self.ranking_df[flag] = flags[flag].to_numpy()
        # self.details is already a new frame (set_index), so the flags can be
        # written without touching recipes_df.
        for flag in DIETARY_FLAGS:
            self.details[flag] = flags[flag].to_numpy()

        enrichment = data_cache.get('enrichment_df')
        self.enrichment = (
            enrichment if enrichment is not None and len(enrichment) else None
        )

        interactions = data_cache.get('interactions_df')
        seed_exp, user_exp, target_exp = CONFIG['blend']['item_cf_exponents']
        self.item_cf = (
            ItemCF(interactions, seed_exponent=seed_exp, user_exponent=user_exp,
                   target_exponent=target_exp)
            if interactions is not None and len(interactions) else None
        )
        n_blend = CONFIG['blend_candidates_per_source']
        self.popular_ids = [
            int(recipe_id) for recipe_id in
            self.n_ratings_map.sort_values(ascending=False).index[:n_blend + 2000]
        ]

    def _use_recovered_lines(self):
        """Search incomplete Kaggle recipes by their full ingredient lines (ch.73).

        Runs after the dietary flags are set: these recipes still have none.
        The lines are added to the names, title and steps that are searched
        already, so nothing that was excluded before is let through by them.
        """
        self._recovered = np.zeros(len(self.ranking_df), dtype=bool)
        recovered = self.extras.recovered_lines() if RECOVERED_INGREDIENTS_ENABLED else {}
        if recovered:
            lines = self.ranking_df['id'].map(recovered)
            self._recovered = self._incomplete & lines.notna().to_numpy()
            rows = self._recovered
            # Before the steps: group words search the two parts differently.
            parts = [value.partition(STEPS_MARK)
                     for value in self.ranking_df.loc[rows, '_search_text']]
            self.ranking_df.loc[rows, '_search_text'] = [
                head + ' | ' + line + mark + steps
                for (head, mark, steps), line in zip(parts, lines[rows])
            ]
        self._incomplete = self._incomplete & ~self._recovered
        self.recovered_count = int(self._recovered.sum())
        self.incomplete_count = int(self._incomplete.sum())
        self._recovered_ids = set(self.ranking_df.loc[self._recovered, 'id'].tolist())

    # ------------------------------------------------------------------
    # Metadata and lookup
    # ------------------------------------------------------------------
    def status(self):
        svd_model = self.data_cache.get('svd_model')
        tfidf_matrix = self.data_cache.get('tfidf_matrix')
        return {
            'status': 'ready',
            'recipes': int(len(self.recipes_df)),
            'extendedRecipes': self.extended_count,
            'extendedDuplicatesDropped': int(self.data_cache.get('extended_duplicates_dropped', 0)),
            'extendedIncompleteIngredients': self.incomplete_count,
            'extendedRecoveredIngredients': self.recovered_count,
            'ingredientLines': self.extras.has_lines,
            'photoFallbacks': self.extras.has_photos,
            'micronutrientEstimates': self.extras.has_micronutrients,
            'excludeIncompleteOnExclusion': bool(self.exclude_incomplete),
            'interactions': int(len(self.data_cache.get('interactions_df', []))),
            'users': int(len(self.data_cache.get('user_item_map', {}))),
            'hybridStrategy': CONFIG['hybrid_strategy'],
            'models': {
                'svd': type(svd_model).__name__ if svd_model else None,
                'itemCfItems': self.item_cf.n_items if self.item_cf else None,
            'blendProfile': CONFIG['blend_profile'],
                'tfidf_features': (
                    int(tfidf_matrix.shape[1]) if tfidf_matrix is not None
                    else None
                ),
            },
        }

    def recipe_summary(self, recipe_id, score=None):
        if recipe_id not in self.details.index:
            return None
        row = self.details.loc[recipe_id]
        if isinstance(row, pd.DataFrame):
            row = row.iloc[0]
        summary = {
            'id': int(recipe_id),
            'name': str(row.get('name') or ''),
            'minutes': _clean_number(row.get('minutes')),
            'category': (
                str(row.get('category')) if pd.notna(row.get('category'))
                else None
            ),
            'calories': _clean_number(row.get('calories')),
            'nutritionPdv': {
                field: _clean_number(row.get(field))
                for field in NUTRITION_FIELDS if field in row.index
            },
            'dietary': {
                flag: _as_bool(row.get(flag))
                for flag in DIETARY_FLAGS if flag in row.index
            },
            'ingredients': [str(i) for i in _as_list(row.get('ingredients'))],
            'tags': [str(t) for t in _as_list(row.get('tags'))][:15],
            # From all tags, not only the 15 above (ch.83).
            'cuisines': sorted(cuisines_of(_as_list(row.get('tags')))),
            'ratingsCount': int(self.n_ratings_map.get(recipe_id, 0)),
            'catalogue': (
                CATALOGUE_KAGGLE if row.get('source') == SOURCE_KAGGLE
                else CATALOGUE_RAW
            ),
            # Ingredient lines the Kaggle list lost (ch.53); 0 for RAW recipes and
            # for recipes whose full lines are known (ch.73).
            'missingIngredientLines': (
                0 if recipe_id in self._recovered_ids
                else int(_clean_number(row.get('missing_ingredient_lines')) or 0)
            ),
        }
        summary.update(self._enrichment(recipe_id))
        # A stand-in photo is never sent as imageUrl: clients must label it.
        summary['illustration'] = (
            None if summary['imageUrl'] else self.extras.photo(recipe_id)
        )
        if score is not None:
            summary['score'] = round(float(score), 4)
        return summary

    def _enrichment_row(self, recipe_id):
        if self.enrichment is None or recipe_id not in self.enrichment.index:
            return None
        row = self.enrichment.loc[recipe_id]
        return row.iloc[0] if isinstance(row, pd.DataFrame) else row

    def _enrichment(self, recipe_id):
        """Per-serving grams, servings and image; all None without the table."""
        row = self._enrichment_row(recipe_id)
        if row is None:
            return {'nutrition': None, 'servings': None, 'imageUrl': None}
        nutrition = {
            key: _clean_number(row.get(column)) for column, key in GRAM_FIELDS
        }
        if any(nutrition[k] is None for k in ('calories', 'proteinG', 'fatG', 'carbohydrateG')):
            nutrition = None
        else:
            nutrition['source'] = NUTRITION_SOURCE
        servings = _clean_number(row.get('servings'))
        image = row.get('image_url')
        return {
            'nutrition': nutrition,
            'servings': int(round(servings)) if servings else None,
            'imageUrl': image if isinstance(image, str) and image.startswith('https://') else None,
        }

    def get_recipe(self, recipe_id):
        summary = self.recipe_summary(recipe_id)
        if summary is None:
            return None
        row = self.details.loc[recipe_id]
        if isinstance(row, pd.DataFrame):
            row = row.iloc[0]
        description = row.get('description')
        summary['description'] = (
            str(description) if isinstance(description, str) else ''
        )
        # The cache keeps 'steps' as the CSV text "['...', ...]"; it is parsed
        # here, per request, instead of for all recipes at load time.
        steps, _invalid = _parse_recipe_list(row.get('steps'))
        summary['steps'] = [str(s) for s in steps]
        extra = self._enrichment_row(recipe_id)
        yield_text = extra.get('yield_text') if extra is not None else None
        summary['yieldText'] = yield_text if isinstance(yield_text, str) else None
        lines = self.extras.lines(recipe_id)
        choices = lines is not None and has_alternatives(lines)
        summary['ingredientLines'] = lines
        # With a choice ('a or b') the source may have dropped another option,
        # so names that no line has are listed too (ch.72).
        summary['ingredientLinesMayOmitChoices'] = choices
        summary['otherIngredientNames'] = (
            names_not_in_lines(summary['ingredients'], lines) if choices else []
        )
        # ch.101: USDA FoodData Central estimate, only for recipes whose estimate
        # matched the nutrients Food.com publishes; clients must label it as estimated.
        summary['estimatedMicronutrients'] = self.extras.micronutrients(recipe_id)
        return summary

    def recipes_by_ids(self, payload):
        """Summaries for up to 200 recipe IDs, in request order; unknown IDs are skipped."""
        ids = payload.get('recipeIds')
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 200
                or not all(isinstance(i, int) and not isinstance(i, bool) and i > 0 for i in ids)):
            raise EngineInputError('recipeIds must be 1 to 200 positive integers.')
        with_micros = payload.get('includeMicronutrients', False)
        if not isinstance(with_micros, bool):
            raise EngineInputError('includeMicronutrients must be a boolean.')
        items = []
        for recipe_id in dict.fromkeys(ids):
            summary = self.recipe_summary(recipe_id)
            if summary is not None:
                items.append(summary)
        if with_micros:
            # ch.102: the dishes of a stored meal plan, for its "x of y dishes" count.
            found = self.extras.micronutrients_many(item['id'] for item in items)
            for item in items:
                item['estimatedMicronutrients'] = found.get(item['id'])
        return items

    def search(self, query, limit):
        return self.search_page(query, limit, 0)['items']

    def search_recipes(self, payload):
        """POST /recipes/search: search_page with ids to leave out (ch.131, recipes hidden by admins)."""
        limit = payload.get('limit', 20)
        offset = payload.get('offset', 0)
        for key, value in (('limit', limit), ('offset', offset)):
            if isinstance(value, bool) or not isinstance(value, int):
                raise EngineInputError('{} must be an integer.'.format(key))
        return self.search_page(
            payload.get('q'), limit, offset,
            exclude_ids=_id_list(payload, 'excludeRecipeIds', MAX_EXCLUDED_IDS),
        )

    def search_page(self, query, limit, offset=0, exclude_ids=()):
        """One page of name matches plus the total count.

        Every query word must be a whole word of the name, in any order
        (recommendation/word_match.py). Names holding the words as one
        phrase come first, then the most-rated. ``exclude_ids`` are left out
        before paging, so pages stay full and the total is right (ch.131).
        """
        if not isinstance(query, str) or not 2 <= len(query.strip()) <= 80:
            raise EngineInputError('q must contain 2 to 80 characters.')
        if not 1 <= limit <= 50:
            raise EngineInputError('limit must be between 1 and 50.')
        if not 0 <= offset <= MAX_SEARCH_OFFSET:
            raise EngineInputError(
                'offset must be between 0 and {}.'.format(MAX_SEARCH_OFFSET)
            )
        words = query_words(query)
        if not words:
            return {'items': [], 'total': 0}
        names = self.ranking_df['_name_lower']
        for word in words:
            names = names[contains_word_mask(
                names, word_regex(word), substring_prefilter(word)
            )]
            if names.empty:
                break
        if len(words) > 1 and not names.empty:
            phrase = names.str.contains(phrase_regex(words), regex=True).to_numpy()
        else:
            phrase = np.ones(len(names), dtype=bool)
        matches = self.ranking_df.loc[names.index, 'id']
        if len(exclude_ids):
            keep = ~matches.isin(set(exclude_ids)).to_numpy()
            matches = matches[keep]
            phrase = phrase[keep]
        popularity = matches.map(self.n_ratings_map).fillna(0).to_numpy()
        # lexsort is stable; the last key is the primary one.
        ordered = matches.iloc[np.lexsort((-popularity, ~phrase))]
        page = ordered.iloc[offset:offset + limit]
        return {
            'items': [self.recipe_summary(rid) for rid in page],
            'total': int(len(ordered)),
        }

    def recipes_by_ingredients(self, payload):
        """Recipes that use the given ingredients, those needing the least else first (ch.126)."""
        terms = list(dict.fromkeys(_string_list(payload, 'ingredients', MAX_PANTRY_TERMS)))
        if not terms:
            raise EngineInputError('ingredients must hold at least one name.')
        limit = _positive_int(payload, 'limit', 20, 50)
        offset = payload.get('offset', 0)
        if isinstance(offset, bool) or not isinstance(offset, int) or not 0 <= offset <= MAX_SEARCH_OFFSET:
            raise EngineInputError('offset must be between 0 and {}.'.format(MAX_SEARCH_OFFSET))
        exclude_ids = set(_id_list(payload, 'excludeRecipeIds', MAX_EXCLUDED_IDS))
        index = self.pantry.get()
        rows, matched, per_term = index.rank(terms)
        if exclude_ids:
            # ch.131: recipes hidden by admins; left out before paging.
            ids = self.ranking_df['id'].to_numpy()
            rows = np.asarray(rows)
            rows = rows[~np.isin(ids[rows.astype(int)], list(exclude_ids))]
        items = []
        for row in rows[offset:offset + limit]:
            item = self.recipe_summary(self.ranking_df['id'].iat[int(row)])
            at_hand, to_buy = index.split(int(row), per_term)
            item.update(matchedTerms=int(matched[row]), atHand=at_hand, toBuy=to_buy,
                        unlistedIngredients=int(index.lost[row]))
            items.append(item)
        return {
            'items': items,
            'total': int(len(rows)),
            'withAll': int((matched[rows] == len(terms)).sum()),
            'unknown': [term for term, names in zip(terms, per_term) if not names],
        }

    # ------------------------------------------------------------------
    # Ranking
    # ------------------------------------------------------------------
    def _filtered_frame(self, payload):
        frame = self.ranking_df
        # Substring match minus a reviewed list of words that are not the
        # ingredient ("eggplant", "nutmeg", "minutes"), plus singular/plural
        # forms and the foods of a group word ("seafood"); see
        # recommendation/ingredient_exclusion.py. The per-term masks are
        # positional over ranking_df, so they are combined before any other
        # filter and applied once.
        keep = None
        for ingredient in _string_list(
                payload, 'excludedIngredients', MAX_EXCLUDED_INGREDIENTS):
            mask = self._excluded(ingredient)
            keep = ~mask if keep is None else keep & ~mask
        if keep is not None:
            if self.exclude_incomplete:
                # An incomplete list cannot show that the ingredient is absent.
                keep = keep & ~self._incomplete
            frame = frame[keep]

        # ch.125: check or rank given recipes only (a dish the person picks for
        # a plan, the dishes of an old plan); every filter still applies.
        if payload.get('onlyRecipeIds') is not None:
            frame = frame[frame['id'].isin(_id_list(payload, 'onlyRecipeIds'))]

        exclude_ids = set(_id_list(payload, 'excludeRecipeIds', MAX_EXCLUDED_IDS))
        if exclude_ids:
            frame = frame[~frame['id'].isin(exclude_ids)]

        categories = _string_list(payload, 'categories', len(CATEGORIES))
        unknown = sorted(set(categories) - set(CATEGORIES))
        if unknown:
            raise EngineInputError(
                'Unknown categories: {}.'.format(', '.join(unknown))
            )
        if categories and 'category' in frame.columns:
            frame = frame[frame['category'].isin(categories)]

        max_calories = payload.get('maxCaloriesPerRecipe')
        if max_calories is not None:
            number = _clean_number(max_calories)
            if number is None or number <= 0 or isinstance(max_calories, bool):
                raise EngineInputError('maxCaloriesPerRecipe must be positive.')
            frame = frame[pd.to_numeric(frame['calories'], errors='coerce') <= number]

        # ch.129: a doctor's limit of potassium. Only recipes with a trusted
        # estimate pass, so the total of a day can be given.
        density = payload.get('maxPotassiumMgPer1000Kcal')
        if density is not None:
            number = None if isinstance(density, bool) else _clean_number(density)
            if number is None or number <= 0:
                raise EngineInputError('maxPotassiumMgPer1000Kcal must be positive.')
            amounts = frame['id'].map(self.extras.potassium_amounts())
            calories = pd.to_numeric(frame['calories'], errors='coerce')
            frame = frame[(calories > 0) & (pd.to_numeric(amounts, errors='coerce') * 1000 <= number * calories)]

        # ch.129: few of those dishes have the fibre a day needs (published grams
        # only), so a meal plan asks for them on their own.
        density = payload.get('minFiberGPer1000Kcal')
        if density is not None:
            number = None if isinstance(density, bool) else _clean_number(density)
            if number is None or number <= 0:
                raise EngineInputError('minFiberGPer1000Kcal must be positive.')
            if self.enrichment is None:
                return frame.iloc[0:0]
            table = self.enrichment[~self.enrichment.index.duplicated()]
            fiber = pd.to_numeric(frame['id'].map(table['fiber_g']), errors='coerce')
            calories = pd.to_numeric(frame['calories'], errors='coerce')
            frame = frame[(calories > 0) & (fiber * 1000 >= number * calories)]
        return frame

    def _excluded(self, ingredient):
        """Positional numpy mask over ranking_df: recipes containing ``ingredient``.

        A scan of the full catalogue takes 0.2-0.8 s, and a user's terms
        repeat on every request, so the last EXCLUSION_CACHE_SIZE terms are
        kept (about 0.5 MB each). A meal plan asks for every meal at once with
        the same terms, so requests share the running scan of a term
        (chapter 77).
        """
        with self._exclusion_lock:
            mask = self._cached_exclusion(ingredient)
            if mask is not None:
                return mask
            scan = self._exclusion_scans.setdefault(ingredient, threading.Lock())
        with scan:
            with self._exclusion_lock:
                mask = self._cached_exclusion(ingredient)
            if mask is not None:
                return mask
            mask = request_mask(
                self.ranking_df['_search_text'], ingredient, self._basic_mask).to_numpy()
            with self._exclusion_lock:
                self._exclusion_cache[ingredient] = mask
                while len(self._exclusion_cache) > EXCLUSION_CACHE_SIZE:
                    self._exclusion_cache.popitem(last=False)
                self._exclusion_scans.pop(ingredient, None)
        return mask

    def _cached_exclusion(self, ingredient):
        """Cached mask, marked as just used; call with ``_exclusion_lock`` held."""
        mask = self._exclusion_cache.get(ingredient)
        if mask is not None:
            self._exclusion_cache.move_to_end(ingredient)
        return mask

    def _basic_mask(self, text, name):
        """``basic_mask`` over the catalogue, computed once per group.

        The first use scans the catalogue (4-11 s a group), so the service
        calls ``prepare_groups`` in the background once it is ready. The lock
        makes a request wait for a running scan of the same group only.
        """
        with self._group_locks[name]:
            mask = self._group_masks.get(name)
            if mask is None:
                mask = self._group_masks[name] = basic_mask(text, name)
            return mask

    def prepare_groups(self):
        """Compute every food-group mask ahead of the first request."""
        for name in BASIC_GROUPS:
            self._basic_mask(self.ranking_df['_search_text'], name)

    def _profile(self, payload):
        dietary = _string_list(payload, 'dietary', len(DIETARY_FLAGS))
        unknown = sorted(set(dietary) - set(DIETARY_FLAGS))
        if unknown:
            raise EngineInputError(
                'Unknown dietary flags: {}.'.format(', '.join(unknown))
            )
        max_cook_time = payload.get('maxCookMinutes')
        if max_cook_time is not None and (
            isinstance(max_cook_time, bool)
            or not isinstance(max_cook_time, int)
            or not 1 <= max_cook_time <= 1440
        ):
            raise EngineInputError('maxCookMinutes must be from 1 to 1440.')
        return {
            'username': 'api',
            'dietary_preferences': {flag: True for flag in dietary},
            'preferred_cuisines': _string_list(payload, 'cuisines'),
            'favorite_ingredients': _string_list(payload, 'favoriteIngredients'),
            'max_cook_time': max_cook_time,
        }

    def profile_recommendations(self, payload):
        limit = _positive_int(
            payload, 'limit', 10,
            MAX_RESULTS if payload.get('maxPotassiumMgPer1000Kcal') is None else MAX_LOW_POTASSIUM_RESULTS)
        profile = self._profile(payload)
        target = payload.get('targetCaloriesPerMeal')
        if target is not None:
            target = _clean_number(target)
            if target is None or target <= 0:
                raise EngineInputError('targetCaloriesPerMeal must be positive.')
        strict = payload.get('strict', True)
        if not isinstance(strict, bool):
            raise EngineInputError('strict must be a boolean.')
        macro_shares = payload.get('targetMacroShares')
        if macro_shares is not None:
            if not isinstance(macro_shares, dict):
                raise EngineInputError('targetMacroShares must be an object.')
            cleaned = {}
            for key in ('protein', 'fat', 'carbohydrate'):
                value = macro_shares.get(key)
                number = None if isinstance(value, bool) else _clean_number(value)
                if number is None or not 0 <= number <= 1:
                    raise EngineInputError(
                        'targetMacroShares.{} must be a fraction from 0 to 1.'.format(key)
                    )
                cleaned[key] = number
            if abs(sum(cleaned.values()) - 1) > 0.05:
                raise EngineInputError('targetMacroShares must sum to about 1.')
            macro_shares = cleaned

        balance = payload.get('balanceCuisines', False)
        if not isinstance(balance, bool):
            raise EngineInputError('balanceCuisines must be a boolean.')
        per_cuisine = payload.get('perCuisineLimit')
        if per_cuisine is not None:
            per_cuisine = _positive_int(payload, 'perCuisineLimit', 1, MAX_RESULTS)
        # ch.102: meal plan candidates carry the trusted USDA estimate, so the
        # planner can prefer recipes rich in what a day still lacks.
        with_micros = payload.get('includeMicronutrients', False)
        if not isinstance(with_micros, bool):
            raise EngineInputError('includeMicronutrients must be a boolean.')
        rich = self._micronutrient_rich_request(payload.get('micronutrientRich'))

        frame = self._filtered_frame(payload)
        if frame.empty:
            return []

        # With separate lists per cuisine, the usual list leaves out the cuisine
        # bonus: a meal plan needs other dishes when the cuisine cannot meet
        # its targets (ch.83; held-out 2 showed a list full of one cuisine).
        usual = dict(profile, preferred_cuisines=[]) if per_cuisine else profile

        def rank(rows, count, who=profile):
            return recommend_for_new_user(
                who, rows, self.n_ratings_map, count,
                target_calories_per_meal=target,
                strict_dietary_filters=strict,
                target_macro_shares=macro_shares,
            )

        try:
            ranked = rank(frame, limit, usual)
            cuisines = list(dict.fromkeys(profile['preferred_cuisines']))
            if cuisines and (per_cuisine or balance):
                # Each cuisine is ranked on its own, so one with few recipes is
                # not crowded out; every filter above still applies (ch.83).
                lists = [
                    [] if rows.empty else rank(rows, limit if balance else per_cuisine)
                    for rows in (
                        frame[frame['_cuisines'].map(lambda found: cuisine in found).astype(bool)]
                        for cuisine in cuisines
                    )
                ]
                if balance:
                    picked = round_robin(lists, limit, self._unique_key)
                    ranked = self._fill(picked, ranked, limit)
                else:
                    ranked = self._fill(ranked, round_robin(
                        lists, per_cuisine * len(cuisines), self._unique_key), None)
            rich_ids = set()
            if rich is not None:
                # ch.110: extra trusted recipes rich in the person's vitamins and
                # minerals, after the usual list (which is not changed); each is
                # marked micronutrientRich so the planner can keep them apart.
                before = {int(item['id']) for item in ranked}
                ranked = self._fill(ranked, self._micronutrient_rich(
                    frame, lambda rows, count: rank(rows, count, usual), target, *rich), None)
                rich_ids = {int(item['id']) for item in ranked} - before
        except ValueError as error:
            raise EngineInputError(str(error)) from None
        results = self._enrich(ranked)
        for item in results:
            if int(item['id']) in rich_ids:
                item['micronutrientRich'] = True
        if with_micros:
            found = self.extras.micronutrients_many(item['id'] for item in results)
            for item in results:
                item['estimatedMicronutrients'] = found.get(item['id'])
        return results

    @staticmethod
    def _micronutrient_rich_request(value):
        """(limit, {nutrient: daily need}) from payload.micronutrientRich, or None."""
        if value is None:
            return None
        if not isinstance(value, dict):
            raise EngineInputError('micronutrientRich must be an object.')
        limit = _positive_int(value, 'limit', 1, MAX_RESULTS)
        needs = value.get('needs')
        if not isinstance(needs, dict) or not needs:
            raise EngineInputError('micronutrientRich.needs must be a non-empty object.')
        cleaned = {}
        for key, amount in needs.items():
            number = None if isinstance(amount, bool) else _clean_number(amount)
            if key not in MICRONUTRIENT_KEYS or number is None or number <= 0:
                raise EngineInputError('micronutrientRich.needs.{} is not a known nutrient with a positive '
                                       'amount.'.format(str(key)[:40]))
            cleaned[key] = number
        return limit, cleaned

    def _micronutrient_rich(self, frame, rank, target, limit, needs):
        """Up to ``limit`` trusted recipes of ``frame`` richest in ``needs``.

        The best-fitting trusted recipes (the usual ranking: calories, macros,
        taste) are scored by the mean over the nutrients of min(1, amount / daily
        need), the amount taken at the slot's calories (0.5-2 servings).
        """
        trusted = self.extras.trusted_ids()
        if not trusted:
            return []
        rows = frame[frame['id'].isin(trusted)]
        if rows.empty:
            return []
        pool = rank(rows, min(MAX_RESULTS, limit * MICRONUTRIENT_RICH_POOL))
        found = self.extras.micronutrients_many(item['id'] for item in pool)
        low, high = MICRONUTRIENT_RICH_SCALE

        def richness(item):
            estimate = found.get(int(item['id']))
            calories = self._calories_of(int(item['id']))
            if estimate is None:
                return -1.0
            scale = 1.0 if not target or not calories else min(high, max(low, target / calories))
            amounts = estimate['perServing']
            return sum(min(1.0, (amounts.get(key) or 0) * scale / need) for key, need in needs.items()) / len(needs)

        return sorted(pool, key=richness, reverse=True)[:limit]

    def _unique_key(self, item):
        """Recipe id and normalized name: neither may appear twice in a list."""
        name = item.get('name')
        if name is None and item['id'] in self.details.index:
            name = self.details.at[item['id'], 'name']
            if isinstance(name, pd.Series):
                name = name.iloc[0]
        key = normalized_name(name)
        return (int(item['id']), key) if key else (int(item['id']),)

    def _fill(self, first, more, limit):
        """``first``, then the items of ``more`` that repeat none, up to ``limit``."""
        return round_robin([list(first) + list(more)],
                           len(first) + len(more) if limit is None else limit,
                           self._unique_key)

    def hybrid_recommendations(self, payload):
        limit = _positive_int(payload, 'limit', 10, MAX_RESULTS)
        user_id = payload.get('userId')
        if not isinstance(user_id, str) or not 0 < len(user_id) <= 64:
            raise EngineInputError('userId must be a non-empty string.')
        seeds = _id_list(payload, 'seedRecipeIds', 20)
        if not seeds:
            raise EngineInputError('seedRecipeIds must not be empty.')
        rated = set(_id_list(payload, 'ratedRecipeIds', 2000))
        target = payload.get('targetCaloriesPerMeal')
        if target is not None:
            target = None if isinstance(target, bool) else _clean_number(target)
            if target is None or target <= 0:
                raise EngineInputError('targetCaloriesPerMeal must be positive.')
        allowed = self._filtered_frame(payload)
        profile = self._profile(payload)
        allowed = self._apply_profile_filters(allowed, profile)
        allowed_ids = set(allowed['id'].tolist())

        if CONFIG['hybrid_strategy'] == 'blend_rrf':
            exclude = (
                set(seeds) | rated
                | set(self.data_cache['user_item_map'].get(user_id, set()))
            )
            ranked = self._blend_candidates(seeds, exclude, allowed_ids)
        else:
            user_item_map = dict(self.data_cache['user_item_map'])
            user_item_map[user_id] = set(user_item_map.get(user_id, set())) | rated
            request_cache = dict(self.data_cache, user_item_map=user_item_map)
            ranked = hybrid_recommendations(
                user_id, seeds, request_cache, max(limit * 4, 40)
            )
            if target is not None or self._has_taste(profile):
                # SVD + TF-IDF scores lie in a narrow 1-5 range, so the re-ranking
                # weights, tuned on RRF scores, would outweigh them. Give each
                # position its RRF score instead (the order stays the same).
                k = CONFIG['blend']['rrf_k']
                ranked = [
                    dict(item, score=1.0 / (k + position))
                    for position, item in enumerate(ranked, start=1)
                    if int(item['id']) in allowed_ids
                ]
        if target is not None:
            # ch.59, ch.71: closer to the per-meal calorie target ranks higher
            # in both strategies (weight chosen offline for blend_rrf).
            ranked = rerank_by_calories(
                ranked, self._calories_of, target, CONFIG['hybrid_calorie_weight'])
        if self._has_taste(profile):
            ranked = rerank_by_taste(
                ranked, lambda recipe_id: self._taste_of(recipe_id, profile),
                CONFIG['hybrid_taste_weight'])
        usable = [item for item in ranked
                  if int(item['id']) in allowed_ids and int(item['id']) not in seeds]
        reserved = self._cuisine_picks(
            seeds, rated | set(self.data_cache['user_item_map'].get(user_id, set())),
            allowed, profile, target, int(limit * CONFIG['hybrid_cuisine_share']))
        if reserved:
            usable = reserve_places(usable, reserved, limit, self._unique_key)
        names = set()
        results = self._unique_names(usable, limit, names)

        if len(results) < limit:
            # Top up with cold-start ranking so dietary filters never leave
            # the response short when similar candidates are filtered out.
            seen = {int(item['id']) for item in results} | set(seeds) | rated
            top_up = self.profile_recommendations(dict(
                payload, limit=min(MAX_RESULTS, limit * 2),
                # ch.131: keep the caller's ids (hidden recipes, 1-2 star ones) as well.
                excludeRecipeIds=sorted(
                    seen | set(_id_list(payload, 'excludeRecipeIds', MAX_EXCLUDED_IDS)))[:MAX_EXCLUDED_IDS],
                includeMicronutrients=False,
            ))
            results.extend(self._unique_names(
                (item for item in top_up if item['id'] not in seen),
                limit - len(results), names,
            ))
            return [self._as_api(item) for item in results]
        return self._enrich(results)

    def similar_recipes(self, payload):
        limit = _positive_int(payload, 'limit', 10, 50)
        seeds = _id_list(payload, 'recipeIds', 20)
        if not seeds:
            raise EngineInputError('recipeIds must not be empty.')
        exclude_ids = set(_id_list(payload, 'excludeRecipeIds', MAX_EXCLUDED_IDS))
        scores = content_based_recommendation(
            seeds, self.recipes_df, self.data_cache['tfidf_matrix'],
            limit * 3 + len(exclude_ids),
        )
        ranked = [
            {'id': recipe_id, 'score': score}
            for recipe_id, score in scores.items()
            if recipe_id in self.details.index and recipe_id not in exclude_ids
        ]
        return [
            self.recipe_summary(item['id'], item['score'])
            for item in self._unique_names(ranked, limit, set())
        ]

    # ------------------------------------------------------------------
    def _unique_names(self, items, limit, names):
        """Up to ``limit`` items, at most one per normalized recipe name (ch.51).

        ``names`` holds the keys already used and is updated in place, so a
        list built in several passes stays unique.
        """
        kept = []
        if limit <= 0:
            return kept
        for item in items:
            name = item.get('name')
            if name is None and item['id'] in self.details.index:
                name = self.details.at[item['id'], 'name']
            key = normalized_name(name)
            if key and key in names:
                continue
            if key:
                names.add(key)
            kept.append(item)
            if len(kept) >= limit:
                break
        return kept

    def _blend_candidates(self, seeds, exclude, allowed_ids):
        """Fuse Item-CF, TF-IDF and popularity lists by reciprocal rank fusion.

        Each source contributes its top ``blend_candidates_per_source``
        unseen recipes; the fused order is then restricted to recipes that
        pass the request filters.
        """
        n = CONFIG['blend_candidates_per_source']
        blend = CONFIG['blend']
        w_cf, w_content, w_pop = blend['weights']
        item_cf = (
            list(self.item_cf.recommend(seeds, n, exclude=exclude))
            if self.item_cf and w_cf else []
        )
        content = [
            int(recipe_id) for recipe_id in content_based_recommendation(
                seeds, self.recipes_df, self.data_cache['tfidf_matrix'],
                n + len(exclude),
            )
            if recipe_id not in exclude
        ][:n] if w_content else []
        popular = (
            [rid for rid in self.popular_ids if rid not in exclude][:n]
            if w_pop else []
        )
        fused = reciprocal_rank_fusion(
            [item_cf, content, popular], k=blend['rrf_k'],
            weights=[w_cf, w_content, w_pop],
        )
        return [
            {'id': int(recipe_id), 'score': score}
            for recipe_id, score in fused.items()
            if int(recipe_id) in allowed_ids
        ]

    def _cuisine_picks(self, seeds, exclude, allowed, profile, target, count):
        """``count`` personal picks of the favourite cuisines, taken in turn (ch.83).

        The usual candidates rarely hold a small cuisine, so re-ranking them
        cannot show it. Each cuisine is ranked on its own by the same sources
        and weights (Item-CF, TF-IDF), among the recipes of ``allowed`` only:
        diet, excluded ingredients, time and category still filter.
        """
        cuisines = list(dict.fromkeys(profile['preferred_cuisines']))
        if count <= 0 or not cuisines or '_cuisines' not in allowed.columns:
            return []
        wanted = set(cuisines)
        rows = allowed[allowed['_cuisines'].map(
            lambda found: not wanted.isdisjoint(found)).astype(bool)]
        rows = rows[~rows['id'].isin(set(seeds) | set(exclude))]
        if rows.empty:
            return []
        n = CONFIG['blend_candidates_per_source']
        blend = CONFIG['blend']
        w_cf, w_content, _ = blend['weights']
        ids = rows['id'].to_numpy()
        cf_scores = (
            self.item_cf.recommend(seeds, self.item_cf.n_items, exclude=exclude)
            if self.item_cf and w_cf else {}
        )
        similarity = self._similarity_to(seeds, rows)
        lists = []
        for cuisine in cuisines:
            here = np.flatnonzero(
                rows['_cuisines'].map(lambda found: cuisine in found).to_numpy(dtype=bool))
            members = {int(recipe_id) for recipe_id in ids[here]}
            cf = [r for r in cf_scores if r in members][:n]
            content = [
                int(recipe_id) for recipe_id in
                ids[here[np.argsort(-similarity[here], kind='stable')[:n]]]
            ]
            fused = reciprocal_rank_fusion(
                [cf, content], k=blend['rrf_k'], weights=[w_cf, w_content])
            ranked = [{'id': r, 'score': score} for r, score in fused.items()]
            if target is not None:
                ranked = rerank_by_calories(
                    ranked, self._calories_of, target, CONFIG['hybrid_calorie_weight'])
            lists.append(ranked)
        return round_robin(lists, count, self._unique_key)

    def _similarity_to(self, seeds, rows):
        """Highest TF-IDF similarity of each row to a seed (as content_based_recommendation)."""
        matrix = self.data_cache['tfidf_matrix']
        seed_rows = np.flatnonzero(self.ranking_df['id'].isin(seeds).to_numpy())
        if not len(seed_rows):
            return np.zeros(len(rows))
        positions = self.ranking_df.index.get_indexer(rows.index)
        return cosine_similarity(matrix[seed_rows], matrix[positions]).max(axis=0)

    def _calories_of(self, recipe_id):
        """Calories per serving of a catalogue recipe, or None."""
        if recipe_id not in self.details.index:
            return None
        value = self.details.at[recipe_id, 'calories']
        if isinstance(value, pd.Series):  # duplicate ids: first row, as recipe_summary
            value = value.iloc[0]
        return _clean_number(value)

    @staticmethod
    def _has_taste(profile):
        return bool(
            CONFIG['hybrid_taste_weight'] > 0
            and (profile['preferred_cuisines'] or profile['favorite_ingredients'])
        )

    def _taste_of(self, recipe_id, profile):
        """Share (0-1) of the favourite cuisines/ingredients a recipe matches."""
        if recipe_id not in self.details.index:
            return 0.0
        row = self.details.loc[recipe_id]
        if isinstance(row, pd.DataFrame):
            row = row.iloc[0]
        return taste_match(
            _as_list(row.get('tags')), _as_list(row.get('ingredients')),
            profile['preferred_cuisines'], profile['favorite_ingredients'],
            CONFIG['new_user_cuisine_score'], CONFIG['new_user_ingredient_score'],
        )

    def _apply_profile_filters(self, frame, profile):
        for flag in profile['dietary_preferences']:
            if flag in frame.columns:
                frame = frame[frame[flag].apply(_as_bool)]
        if profile['max_cook_time'] is not None and 'minutes' in frame.columns:
            frame = frame[frame['minutes'] <= profile['max_cook_time']]
        return frame

    def _as_api(self, item):
        if 'nutritionPdv' in item:
            return item
        return self.recipe_summary(item['id'], item.get('score'))

    def _enrich(self, ranked):
        results = []
        for item in ranked:
            summary = self.recipe_summary(item['id'], item.get('score'))
            if summary is not None:
                results.append(summary)
        return results
