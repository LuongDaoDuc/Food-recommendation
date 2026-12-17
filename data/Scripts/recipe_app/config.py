import logging
import os

from dotenv import load_dotenv


BASE_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), '..', '..', '..')
)
load_dotenv(os.path.join(BASE_DIR, '.env'), override=False)


CONFIG = {
    'top_n_recommendations': 5,
    'content_based_candidates': 100,
    'hybrid_max_candidates': 500,
    'hybrid_alpha': 0.7,
    # Candidate list sizes fused by reciprocal rank fusion in the ML service
    # (Item-CF + TF-IDF + popularity); see recommendation/item_cf.py.
    'blend_candidates_per_source': 100,
    # 'blend_rrf' (Item-CF + TF-IDF + popularity, chosen from the offline
    # evaluation) or 'svd_tfidf' (the original 0.7 * SVD + 0.3 * content).
    'hybrid_strategy': 'blend_rrf',
    # Blend parameters (ch.57, ML/src/evaluation/retrieval_tuning.py: highest
    # validation NDCG@10, then the user's coverage choice). Item-CF exponents (a, u, b) of item_cf.py, RRF
    # weights (Item-CF, TF-IDF, popularity) and RRF k. ML_BLEND_PROFILE=ch19
    # restores the earlier cosine Item-CF with equal weights, k=60.
    'blend_profile': os.environ.get('ML_BLEND_PROFILE', 'ch57'),
    # ch.59: weight w of the calorie term when the hybrid list is re-ranked for
    # a per-meal calorie target (recommendation/calorie_rerank.py). Chosen by
    # the user from the validation trade-off (ML/src/evaluation/
    # hybrid_calorie_tuning.py -> hybrid_calorie_dev_ch59.json): w = 0.7 put
    # 76 % of the top-10 within +-20 % of the target (21 % at w = 0) for
    # HitRate@10 4.9 % instead of 6.65 %. 0 keeps the hybrid order.
    'hybrid_calorie_weight': float(os.environ.get('ML_HYBRID_CALORIE_WEIGHT', '0.7')),
    # ch.76: weight w of favourite cuisines/ingredients when the hybrid list is
    # re-ranked (recommendation/taste_rerank.py). 0.05 is the only weight that met
    # the rule fixed before the run (hybrid_taste_tuning.py ->
    # hybrid_taste_dev_ch76.json); 0 restores the earlier order.
    'hybrid_taste_weight': float(os.environ.get('ML_HYBRID_TASTE_WEIGHT', '0.05')),
    # ch.83: share of the hybrid list reserved for the favourite cuisines, one
    # cuisine after the other (the user chose 5 of 10). 0 switches it off.
    'hybrid_cuisine_share': float(os.environ.get('ML_HYBRID_CUISINE_SHARE', '0.5')),
    # SVD hyper-parameters selected by ML/src/evaluation/tune_svd.py (lowest
    # validation RMSE on a split of the training data). Before tuning:
    # n_factors=100, n_epochs=20, lr_all=0.005, reg_all=0.02.
    'svd_params': {'n_factors': 10, 'n_epochs': 20, 'lr_all': 0.005,
                   'reg_all': 0.1, 'random_state': 42},
    'default_cf_score': 2.5,
    'new_user_cuisine_score': 2.0,
    'new_user_ingredient_score': 1.0,
    'new_user_popularity_bonus_factor': 0.1,
    # Weight of the macro-split fit (0-1) when a meal plan sends target macro
    # shares (calorie fit weighs up to 2.0). Compared on the 8 development
    # profiles (Report chapter 27); the env var only reproduces that comparison.
    # Days meeting every target on the dev profiles (/56): off 46, weight 1: 53,
    # 2: 55, 4: 56 -> 4.0.
    'new_user_macro_fit_weight': float(os.environ.get('ML_MACRO_FIT_WEIGHT', '4.0')),
    'existing_user_num_seed_recipes': 3,
    'use_cache': True,
    'db_name': 'recommendations.db',
}

BLEND_PROFILES = {
    'ch19': {'item_cf_exponents': (0.5, 0.0, 0.5),
             'weights': (1.0, 1.0, 1.0), 'rrf_k': 60},
    # Highest validation NDCG@10 (dev rule); very low coverage.
    'ch57_accuracy': {'item_cf_exponents': (0.0, 0.5, 0.0),
                      'weights': (1.0, 0.5, 0.0), 'rrf_k': 10},
    # Default: the user chose coverage over accuracy (b = 0.25 popularity
    # penalty, a = 0.25), same fusion weights.
    'ch57': {'item_cf_exponents': (0.25, 0.5, 0.25),
             'weights': (1.0, 0.5, 0.0), 'rrf_k': 10},
}
if CONFIG['blend_profile'] not in BLEND_PROFILES:
    raise ValueError('ML_BLEND_PROFILE must be one of {}'.format(sorted(BLEND_PROFILES)))
CONFIG['blend'] = BLEND_PROFILES[CONFIG['blend_profile']]

# Query parameters understood by Prisma but rejected by libpq/psycopg. The
# Backend shares this DATABASE_URL (e.g. "...?schema=auth"), so they are
# stripped here instead of in .env.
PRISMA_ONLY_URL_PARAMS = frozenset({
    'schema', 'connection_limit', 'pool_timeout', 'pgbouncer',
    'statement_cache_size', 'socket_timeout', 'sslaccept', 'sslidentity',
    'sslpassword',
})


def libpq_database_url(url):
    """Return ``url`` without Prisma-only query parameters."""
    from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

    parts = urlsplit(url)
    if not parts.query:
        return url
    kept = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key.lower() not in PRISMA_ONLY_URL_PARAMS
    ]
    return urlunsplit(parts._replace(query=urlencode(kept)))


_DATABASE_URL = os.environ.get('DATABASE_URL', '').strip().strip('"\'')
_DB_ENGINE = os.environ.get('DB_ENGINE', 'auto').strip().lower()
if _DB_ENGINE == 'postgres':
    _DB_ENGINE = 'postgresql'
if _DB_ENGINE not in {'auto', 'sqlite', 'postgresql'}:
    raise ValueError(
        "DB_ENGINE must be 'auto', 'sqlite', 'postgres', or 'postgresql'."
    )

if _DB_ENGINE == 'auto':
    has_postgres_settings = bool(_DATABASE_URL) or any(
        os.environ.get(name, '').strip()
        for name in ('DB_HOST', 'DB_NAME', 'DB_USER')
    )
    DB_ENGINE = 'postgresql' if has_postgres_settings else 'sqlite'
else:
    DB_ENGINE = _DB_ENGINE

POSTGRES_DSN = None
POSTGRES_CONNECT_KWARGS = None
if DB_ENGINE == 'postgresql':
    if _DATABASE_URL:
        if not _DATABASE_URL.startswith(('postgres://', 'postgresql://')):
            raise ValueError(
                "DATABASE_URL must use the postgres:// or postgresql:// scheme."
            )
        POSTGRES_DSN = libpq_database_url(_DATABASE_URL)
    else:
        required_settings = ('DB_HOST', 'DB_NAME', 'DB_USER')
        missing_settings = [
            name for name in required_settings
            if not os.environ.get(name, '').strip()
        ]
        if missing_settings:
            raise ValueError(
                "PostgreSQL is selected but these settings are missing: {}."
                .format(', '.join(missing_settings))
            )
        try:
            db_port = int(os.environ.get('DB_PORT', '5432'))
        except ValueError as error:
            raise ValueError("DB_PORT must be an integer.") from error
        if not 1 <= db_port <= 65535:
            raise ValueError("DB_PORT must be between 1 and 65535.")

        POSTGRES_CONNECT_KWARGS = {
            'host': os.environ['DB_HOST'].strip(),
            'port': db_port,
            'dbname': os.environ['DB_NAME'].strip(),
            'user': os.environ['DB_USER'].strip(),
            'password': os.environ.get('DB_PASSWORD', ''),
            'sslmode': (
                os.environ.get('DB_SSLMODE', 'prefer').strip() or 'prefer'
            ),
        }

ML_DIR = os.path.join(BASE_DIR, 'ML')
DATA_PROCESSED_DIR = os.path.join(ML_DIR, 'data', 'processed')
MODELS_DIR = os.path.join(ML_DIR, 'models')
CACHE_FILE = os.path.join(DATA_PROCESSED_DIR, 'data_cache.pkl')
RECIPES_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipes_processed.csv')
INTERACTIONS_FILE = os.path.join(DATA_PROCESSED_DIR, 'cf_interactions.csv')
MODELS_FILE = os.path.join(MODELS_DIR, 'recommendation_models.joblib')
# Optional per-recipe grams/servings/image table built from the Kaggle
# "Food.com - Recipes and Reviews" export (build_recipe_enrichment.py).
ENRICHMENT_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipe_enrichment.csv')
# Optional Kaggle-only recipes (not in RAW_recipes.csv, no interactions) and
# their TF-IDF rows (build_extended_catalogue.py). ML_EXTENDED_CATALOGUE=0
# disables them (e.g. to save memory or to reproduce older experiments).
EXTENDED_CATALOGUE_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipes_extended.csv')
EXTENDED_TFIDF_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipes_extended_tfidf.npz')
EXTENDED_CATALOGUE_ENABLED = os.environ.get('ML_EXTENDED_CATALOGUE', '1').strip() != '0'
# Kaggle recipes that are copies of a RAW recipe (find_extended_duplicates.py,
# ch.51); dropped when the extended catalogue is merged. ML_DEDUP_EXTENDED=0
# keeps them (to reproduce ch.49/50 experiments).
EXTENDED_DUPLICATES_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipes_extended_duplicates.csv')
EXTENDED_DEDUP_ENABLED = os.environ.get('ML_DEDUP_EXTENDED', '1').strip() != '0'
# Kaggle-only recipes whose ingredient list lost lines (find_incomplete_ingredients.py,
# ch.53). They are left out of requests with excludedIngredients unless
# ML_EXCLUDE_INCOMPLETE=0 (to reproduce ch.49-52 experiments).
EXTENDED_MISSING_LINES_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipes_extended_missing_lines.csv')
EXCLUDE_INCOMPLETE_ON_EXCLUSION = os.environ.get('ML_EXCLUDE_INCOMPLETE', '1').strip() != '0'
# Ingredient lines with amounts (build_ingredient_lines.py, ch.72) and stand-in
# photos (build_photo_fallbacks.py, ch.74). ML_INGREDIENT_LINES=0 hides the
# lines and also turns off their use below; ML_PHOTO_FALLBACKS=0 hides the photos.
INGREDIENT_LINES_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipe_ingredient_lines.sqlite')
INGREDIENT_LINES_ENABLED = os.environ.get('ML_INGREDIENT_LINES', '1').strip() != '0'
PHOTO_FALLBACKS_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipe_photo_fallbacks.sqlite')
PHOTO_FALLBACKS_ENABLED = os.environ.get('ML_PHOTO_FALLBACKS', '1').strip() != '0'
# Vitamins and minerals per serving estimated from the ingredient lines with USDA
# FoodData Central (build_micronutrient_estimates.py, ch.101). Only recipes whose
# estimate reproduces the 9 nutrients Food.com publishes (trusted = 1) are shown.
# ML_MICRONUTRIENTS=0 hides them.
MICRONUTRIENTS_FILE = os.path.join(DATA_PROCESSED_DIR, 'recipe_micronutrients.sqlite')
MICRONUTRIENTS_ENABLED = os.environ.get('ML_MICRONUTRIENTS', '1').strip() != '0'
# Photos of the kind of dish or of the recipe's category (Commons, Openverse) were hidden in
# ch.84 and are shown again from ch.90 (user: every recipe without a photo gets an
# illustration); 0 hides them (as in ch.84-89).
DISH_TYPE_PHOTOS_ENABLED = os.environ.get('ML_DISH_TYPE_PHOTOS', '1').strip() != '0'
# Kaggle recipes whose lost ingredient names are in those lines are searched
# by them instead of being left out of every exclusion (ch.73).
# ML_RECOVERED_INGREDIENTS=0 reproduces ch.53-72.
RECOVERED_INGREDIENTS_ENABLED = os.environ.get('ML_RECOVERED_INGREDIENTS', '1').strip() != '0'
_SQLITE_PATH = os.environ.get('DB_PATH', '').strip()
if _SQLITE_PATH:
    DB_FILE = os.path.abspath(
        _SQLITE_PATH if os.path.isabs(_SQLITE_PATH)
        else os.path.join(BASE_DIR, _SQLITE_PATH)
    )
else:
    DB_FILE = os.path.join(BASE_DIR, CONFIG['db_name'])

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s"
)
logger = logging.getLogger(__name__)
