# preprocess_recipes_and_build_initial_models.py
import pandas as pd
import numpy as np
import ast
import re
import matplotlib.pyplot as plt
import seaborn as sns
import os
import json # For handling dietary map if it were external
from sklearn.preprocessing import StandardScaler
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.cluster import MiniBatchKMeans
from sklearn.metrics import silhouette_score
from sklearn.metrics.pairwise import cosine_similarity
from scipy.sparse import hstack, csr_matrix, coo_matrix
from collections import Counter, defaultdict
import nltk
from nltk.stem import WordNetLemmatizer
from nltk.corpus import stopwords
from rapidfuzz import process, fuzz
from joblib import dump, Parallel, delayed # Keep Parallel if you resolve read-only issues
import warnings
from tqdm import tqdm
tqdm.pandas()  # Enable pandas integration for progress_apply
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'data' / 'Scripts'))
from recommendation.categories import derive_category  # noqa: E402
from recommendation import clustering as cluster_lib  # noqa: E402
from recommendation import dietary as dietary_lib  # noqa: E402
from recipe_app.config import CONFIG as APP_CONFIG  # noqa: E402  (shared SVD params)

# Surprise and Implicit are for Collaborative Filtering
import surprise
from surprise import SVD, Dataset, Reader
from surprise.model_selection import train_test_split as surprise_train_test_split
# import implicit # If you intend to use implicit ALS

# Logging setup
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s"
)
logger = logging.getLogger(__name__)

ML_DIR = Path(__file__).resolve().parents[2]
RAW_DATA_DIR = ML_DIR / "data" / "datasets"
PROCESSED_DATA_DIR = ML_DIR / "data" / "processed"
MODELS_DIR = ML_DIR / "models"
REPORTS_DIR = ML_DIR / "reports"

RAW_RECIPES_PATH = os.path.join(RAW_DATA_DIR, "RAW_recipes.csv")
RAW_INTERACTIONS_PATH = os.path.join(RAW_DATA_DIR, "RAW_interactions.csv")

PROCESSED_RECIPES_SAVE_PATH = os.path.join(PROCESSED_DATA_DIR, "recipes_processed.csv")
PROCESSED_INTERACTIONS_SAVE_PATH = os.path.join(PROCESSED_DATA_DIR, "interactions_processed.csv")
CF_INTERACTIONS_SAVE_PATH = os.path.join(PROCESSED_DATA_DIR, "cf_interactions.csv") # Crucial for CF models
CLUSTERING_MODEL_SAVE_PATH = os.path.join(MODELS_DIR, "clustering_model.joblib")
RECOMMENDATION_MODELS_SAVE_PATH = os.path.join(MODELS_DIR, "recommendation_models.joblib") # SVD, TF-IDF

# Suppress warnings
warnings.filterwarnings('ignore', category=FutureWarning)
warnings.filterwarnings('ignore', module='rapidfuzz')

# Download NLTK resources if not already present
try:
    nltk.data.find('corpora/stopwords')
except LookupError:
    nltk.download('stopwords', quiet=True)

try:
    nltk.data.find('corpora/wordnet')
except LookupError:
    nltk.download('wordnet', quiet=True)

try:
    nltk.data.find('corpora/omw-1.4')
except LookupError:
    nltk.download('omw-1.4', quiet=True)

try:
    nltk.data.find('tokenizers/punkt')
except LookupError:
    nltk.download('punkt', quiet=True)

# Initialize text processing tools
lemmatizer = WordNetLemmatizer()
stop_words = set(stopwords.words('english'))

COMMON_INGREDIENTS_TO_FILTER = {'salt', 'pepper', 'butter', 'water', 'oil', 'garlic', 'onion'}


def safe_literal_eval(x):
    """Safely evaluate string representation of lists/dicts."""
    try:
        return ast.literal_eval(x) if isinstance(x, str) else x
    except (ValueError, SyntaxError):
        return [] # Return empty list for ingredients/tags, or appropriate default

def load_raw_data():
    """Loads raw recipe and interaction data."""
    logger.info("🔄 Loading raw datasets...")
    try:
        recipes_df = pd.read_csv(
            RAW_RECIPES_PATH,
            dtype={'id': 'int32', 'minutes': 'float32', 'n_steps': 'float32'} # Use float for potential NaNs then convert
        )        # Convert to nullable integers after loading, but handle large values and float issues
        # First handle outliers and inf values, then convert to integer
        # Cap minutes at reasonable maximum (24 hours = 1440 minutes)
        recipes_df['minutes'] = recipes_df['minutes'].replace([np.inf, -np.inf], np.nan)
        recipes_df['minutes'] = recipes_df['minutes'].clip(upper=1440)  # Cap at 24 hours
        recipes_df['minutes'] = recipes_df['minutes'].astype('float64').round().astype('Int32')
        
        recipes_df['n_steps'] = recipes_df['n_steps'].replace([np.inf, -np.inf], np.nan)
        recipes_df['n_steps'] = recipes_df['n_steps'].clip(upper=100)  # Cap at reasonable maximum
        recipes_df['n_steps'] = recipes_df['n_steps'].astype('float64').round().astype('Int16')

        interactions_df = pd.read_csv(
            RAW_INTERACTIONS_PATH,
            dtype={'user_id': 'int32', 'recipe_id': 'int32', 'rating': 'int8'}
        )
        logger.info("Raw datasets loaded successfully.")
        return recipes_df, interactions_df
    except FileNotFoundError as e:
        logger.error(f"Raw data file not found: {e}", exc_info=True)
        raise
    except Exception as e:
        logger.error(f"Error loading raw data: {e}", exc_info=True)
        raise

def preprocess_recipes_df(recipes_df):
    """Preprocesses the raw recipes DataFrame."""
    logger.info("⚙️ Preprocessing recipe data...")
    recipes_df_processed = recipes_df.copy()

    # Fill missing values for name and description
    recipes_df_processed['name'] = recipes_df_processed['name'].fillna("Unnamed Recipe")
    recipes_df_processed['description'] = recipes_df_processed['description'].fillna("")

    # Fill missing 'minutes' with median, then convert to int
    if recipes_df_processed['minutes'].isnull().any():
        median_minutes = recipes_df_processed['minutes'].median()
        recipes_df_processed['minutes'] = recipes_df_processed['minutes'].fillna(median_minutes)
    recipes_df_processed['minutes'] = recipes_df_processed['minutes'].astype('int32') # Or Int16 if values are small

    # Convert string representations of lists to actual lists
    list_cols = ['tags', 'nutrition', 'steps', 'ingredients']
    for col in list_cols:
        if col in recipes_df_processed.columns:
            recipes_df_processed[col] = recipes_df_processed[col].apply(safe_literal_eval)
        else:
            logger.warning(f"Column '{col}' not found in recipes_df for list conversion.")

    # Dietary flags are screened from INGREDIENTS with the shared rules in
    # recommendation/dietary.py. The former fuzzy TAG matching (DIETARY_MAP,
    # WRatio >= 85) marked e.g. recipes tagged "vegetables" as vegetarian
    # even when they contained meat.
    logger.info("🥗 Screening dietary flags from ingredients...")
    dietary_flags = dietary_lib.dietary_flags_from_text(
        dietary_lib.search_text_from_ingredients(recipes_df_processed['ingredients'])
    )
    for restriction in dietary_lib.DIETARY_FLAGS:
        recipes_df_processed[restriction] = dietary_flags[restriction].to_numpy()
    recipes_df_processed['non_vegetarian'] = ~recipes_df_processed['vegetarian']

    logger.info("📊 Extracting nutritional info...")
    if 'nutrition' in recipes_df_processed.columns:
        nutr_labels = ['calories', 'total_fat_pdv', 'sugar_pdv', 'sodium_pdv',
                       'protein_pdv', 'saturated_fat_pdv', 'carbohydrates_pdv']
        # Renaming for clarity if these are percentages of daily value (pdv)
        # If they are absolute values, rename accordingly e.g. 'total_fat_g'

        for i, label in enumerate(nutr_labels):
            # Original notebook used nutrition list indices. Ensure this matches your data.
            # Example: nutrition[0] is calories, nutrition[1] is total_fat, etc.
            recipes_df_processed[label] = recipes_df_processed['nutrition'].apply(
                lambda x: float(x[i]) if isinstance(x, list) and len(x) > i else np.nan
            ).astype('float32') # Use float32 for memory
    else:
        logger.warning("'nutrition' column not found. Skipping nutrition extraction.")

    # Recipe Text Features for Content-Based Filtering and TF-IDF
    logger.info("📝 Preparing text features for content-based filtering...")
    recipes_df_processed['ingredients_text'] = recipes_df_processed['ingredients'].apply(
        lambda x: ' '.join([str(i).lower() for i in x]) if isinstance(x, list) else ''
    )
    recipes_df_processed['tags_text'] = recipes_df_processed['tags'].apply(
        lambda x: ' '.join([str(t).lower() for t in x]) if isinstance(x, list) else ''
    )
    recipes_df_processed['content_features'] = ( # This is crucial for TF-IDF
        recipes_df_processed['name'].fillna('') + ' ' +
        recipes_df_processed['description'].fillna('') + ' ' +
        recipes_df_processed['ingredients_text'] + ' ' +
        recipes_df_processed['tags_text']
    )
    return recipes_df_processed

def preprocess_interactions_df(interactions_df, recipes_df):
    """Preprocesses interaction data for collaborative filtering."""
    logger.info("⚙️ Preprocessing interaction data for CF...")
    interactions_cf_df = interactions_df.copy()

    # Remove duplicates (keep the most recent rating)
    interactions_cf_df = interactions_cf_df.sort_values('date').drop_duplicates(
        subset=['user_id', 'recipe_id'], keep='last'
    )
    # Filter out interactions with 0 ratings (if 0 means 'review only' and not a valid rating)
    interactions_cf_df = interactions_cf_df[interactions_cf_df['rating'] > 0]
    interactions_cf_df['date'] = pd.to_datetime(interactions_cf_df['date'])

    # Filter out interactions for recipes not in the (potentially filtered) recipes_df
    valid_recipe_ids = set(recipes_df['id'].unique())
    interactions_cf_df = interactions_cf_df[interactions_cf_df['recipe_id'].isin(valid_recipe_ids)]

    # User/Recipe Activity Filtering (important for CF model quality and performance)
    min_ratings_user = 5  # Users with at least 5 ratings
    min_ratings_recipe = 3 # Recipes with at least 3 ratings

    while True:
        user_counts = interactions_cf_df['user_id'].value_counts()
        recipe_counts = interactions_cf_df['recipe_id'].value_counts()
        active_users = user_counts[user_counts >= min_ratings_user].index
        popular_recipes = recipe_counts[recipe_counts >= min_ratings_recipe].index

        initial_len = len(interactions_cf_df)
        interactions_cf_df = interactions_cf_df[
            interactions_cf_df['user_id'].isin(active_users) &
            interactions_cf_df['recipe_id'].isin(popular_recipes)
        ]
        if len(interactions_cf_df) == initial_len: # No more filtering needed
            break
    logger.info(f"Filtered interactions for CF: {len(interactions_cf_df)} from {len(interactions_df)} original raw.")

    # Ensure user_id is string for Surprise model compatibility
    interactions_cf_df['user_id'] = interactions_cf_df['user_id'].astype(str)

    return interactions_df, interactions_cf_df # Return original and CF-specific

def categorize_recipes(recipes_df):
    """Categorizes recipes based on tags, and clusters 'other' category."""
    logger.info("🗂️ Categorizing recipes...")
    recipes_categorized_df = recipes_df.copy()
    # Shared, plural-aware tag map (Food.com uses "desserts", "side-dishes",
    # "soups-stews", ...); first match in priority order wins.
    # Names identify components (sauces, crusts, ...) - see categories.py.
    recipes_categorized_df['category'] = [
        derive_category(tags, name)
        for tags, name in zip(
            recipes_categorized_df['tags'], recipes_categorized_df['name']
        )
    ]

    # --- Clustering for 'other' category ---
    logger.info("🔎 Processing and clustering 'other' category recipes...")
    other_recipes_idx = recipes_categorized_df[recipes_categorized_df['category'] == 'other'].index
    if not other_recipes_idx.empty:
        other_recipes_data = recipes_categorized_df.loc[other_recipes_idx].copy()

        # Features, k search and the selection rule live in
        # recommendation/clustering.py so this pipeline and
        # ML/src/evaluation/cluster_other_recipes.py give the same model.
        combined_features_cluster, cluster_components = cluster_lib.fit_features(other_recipes_data)
        optimal_k_cluster = 1
        if len(other_recipes_data) > 2 * max(cluster_lib.K_RANGE):
            k_rows = cluster_lib.evaluate_k(combined_features_cluster)
            optimal_k_cluster = cluster_lib.best_silhouette_k(k_rows)
            best_row = next(r for r in k_rows if r['k'] == optimal_k_cluster)
            logger.info(
                "Determined k = %s for 'other' recipes (mean silhouette %.3f; elbow k = %s)",
                optimal_k_cluster, best_row['silhouette_mean'], cluster_lib.elbow_k(k_rows),
            )
        else:
            logger.warning(f"Not enough 'other' recipes ({len(other_recipes_data)}) for meaningful clustering.")

        if optimal_k_cluster > 1:
            kmeans_cluster = cluster_lib.make_kmeans(optimal_k_cluster)
            other_recipes_data['cluster'] = kmeans_cluster.fit_predict(combined_features_cluster)
            recipes_categorized_df.loc[other_recipes_idx, 'cluster'] = other_recipes_data['cluster']

            # Save clustering model components
            dump({
                'kmeans_other_recipes': kmeans_cluster,
                **cluster_components,
                'optimal_k_cluster': optimal_k_cluster
            }, CLUSTERING_MODEL_SAVE_PATH)
            logger.info(f"Clustering model for 'other' recipes saved to {CLUSTERING_MODEL_SAVE_PATH}")

            # Visualize cluster distribution
            if REPORTS_DIR:
                os.makedirs(REPORTS_DIR, exist_ok=True)
                plt.figure(figsize=(10, 6))
                sns.countplot(data=other_recipes_data, x='cluster')
                plt.title('Distribution of "Other" Recipes Across Clusters')
                plt.xlabel('Cluster ID')
                plt.ylabel('Number of Recipes')
                plt.savefig(os.path.join(REPORTS_DIR, "other_recipes_cluster_distribution.png"))
                plt.close()
        else:
            logger.warning("Skipped clustering for 'other' category due to insufficient data or k=1.")
            recipes_categorized_df.loc[other_recipes_idx, 'cluster'] = 0 # Assign to a default cluster


    return recipes_categorized_df


def build_initial_tfidf_vectorizer(recipes_df):
    """Prepares and fits the main TF-IDF vectorizer for content-based recommendations."""
    logger.info("🍲 Preparing main TF-IDF vectorizer...")
    if 'content_features' not in recipes_df.columns or recipes_df['content_features'].empty:
        logger.error("Missing 'content_features' in recipes_df. Cannot build TF-IDF model.")
        raise ValueError("Missing 'content_features' for TF-IDF.")

    tfidf_vectorizer = TfidfVectorizer(
        max_features=5000, # As used in recommendation app
        stop_words='english',
        ngram_range=(1, 2), # As used in recommendation app
        dtype=np.float32
    )
    # Fit on a sample if dataset is very large, otherwise on all data
    sample_size_tfidf = 20000
    if len(recipes_df) > sample_size_tfidf:
        logger.info(f"Fitting TF-IDF on a sample of {sample_size_tfidf} recipes.")
        sample_indices = np.random.choice(len(recipes_df), size=sample_size_tfidf, replace=False)
        tfidf_vectorizer.fit(recipes_df.iloc[sample_indices]['content_features'])
    else:
        tfidf_vectorizer.fit(recipes_df['content_features'])
    logger.info("Main TF-IDF vectorizer built successfully.")
    return tfidf_vectorizer


def build_initial_svd_model(cf_interactions_df):
    """Builds the initial SVD model using Surprise."""
    logger.info("🤝 Building initial SVD-based collaborative filtering model...")
    if cf_interactions_df.empty:
        logger.warning("No CF interaction data available. Skipping SVD model training.")
        return None

    reader = Reader(rating_scale=(1, 5))
    data = Dataset.load_from_df(cf_interactions_df[['user_id', 'recipe_id', 'rating']], reader)

    # Perform a train-test split for evaluation
    # This provides an initial RMSE. The model saved will be trained on the full set.
    trainset, testset = surprise_train_test_split(data, test_size=0.20, random_state=42)
    svd_model_eval = SVD(**APP_CONFIG['svd_params'])  # tuned by tune_svd.py
    logger.info("Fitting SVD model on training split for evaluation...")
    svd_model_eval.fit(trainset)
    predictions = svd_model_eval.test(testset)
    rmse = surprise.accuracy.rmse(predictions)
    logger.info(f"Initial SVD Model RMSE on test set: {rmse:.4f}")

    # Train final model on the full available CF dataset
    logger.info("Fitting SVD model on the full CF dataset for saving...")
    full_trainset = data.build_full_trainset()
    svd_model_final = SVD(**APP_CONFIG['svd_params'])
    svd_model_final.fit(full_trainset)
    logger.info("Initial SVD model built successfully.")
    return svd_model_final


def main():
    logger.info("--- Running Full Recipe Preprocessing and Initial Model Building Script ---")
    os.makedirs(PROCESSED_DATA_DIR, exist_ok=True)
    os.makedirs(MODELS_DIR, exist_ok=True)
    os.makedirs(REPORTS_DIR, exist_ok=True)

    # 1. Load Data
    recipes_df_raw, interactions_df_raw = load_raw_data()

    # 2. Preprocess Recipes
    recipes_df_processed = preprocess_recipes_df(recipes_df_raw)

    # 3. Preprocess Interactions (general and for CF)
    interactions_df_processed, cf_interactions_df = preprocess_interactions_df(interactions_df_raw, recipes_df_processed)

    # 4. Categorize Recipes (including clustering for 'other')
    recipes_df_final = categorize_recipes(recipes_df_processed)

    # 5. Build and Save Initial Recommendation Models
    # TF-IDF Vectorizer
    tfidf_vectorizer = build_initial_tfidf_vectorizer(recipes_df_final)
    # SVD Model
    svd_model = build_initial_svd_model(cf_interactions_df)

    if tfidf_vectorizer and svd_model:
        logger.info(f"💾 Saving initial recommendation models (SVD, TF-IDF) to {RECOMMENDATION_MODELS_SAVE_PATH}...")
        dump({
            'svd_model': svd_model,
            'tfidf_vectorizer': tfidf_vectorizer
        }, RECOMMENDATION_MODELS_SAVE_PATH)
        logger.info("Initial recommendation models saved.")
    else:
        logger.error("Could not build all necessary models. Skipping saving of recommendation_models.joblib.")


    # 6. Save Processed DataFrames
    logger.info(f"💾 Saving processed DataFrames to {PROCESSED_DATA_DIR}...")
    recipes_df_final.to_csv(PROCESSED_RECIPES_SAVE_PATH, index=False)
    interactions_df_processed.to_csv(PROCESSED_INTERACTIONS_SAVE_PATH, index=False) # General processed interactions
    cf_interactions_df.to_csv(CF_INTERACTIONS_SAVE_PATH, index=False) # Interactions for CF
    logger.info("Processed DataFrames saved.")

    logger.info("--- Full Recipe Preprocessing and Initial Model Building Script Finished ---")

if __name__ == "__main__":
    main()
    # TODO (Testing):
    # - Test each preprocessing function for expected output (e.g., column creation, NaN handling).
    # - Test category mapping and clustering logic.
    # - Test model building functions (TF-IDF, SVD) - ensure they run and models are created.
    # - Test file saving and loading.
    # - Consider adding asserts for dataframe shapes or specific values after key operations.