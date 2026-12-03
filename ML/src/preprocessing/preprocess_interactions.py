# preprocess_interactions.py
import pandas as pd
import os
import logging
from pathlib import Path

# Logging setup
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s"
)
logger = logging.getLogger(__name__)

ML_DIR = Path(__file__).resolve().parents[2]
RAW_DATA_DIR = ML_DIR / "data" / "datasets"
PROCESSED_DATA_DIR = ML_DIR / "data" / "processed"
INTERACTION_CSV_PATH = os.path.join(RAW_DATA_DIR, "RAW_interactions.csv")
PREPROCESSED_INTERACTIONS_SAVE_PATH = os.path.join(PROCESSED_DATA_DIR, "preprocessed_interactions_basic.csv")
# Note: Your recipe_preprocessing.ipynb creates a more refined "cf_interactions.csv".
# This script provides a more basic preprocessing as per your original notebook.
# Decide if you need this script or if recipe_preprocessing.py covers all interaction needs.

def preprocess_basic_interactions(interaction_csv_path, save_path):
    """
    Performs basic preprocessing of interaction data:
    - Loads data
    - Handles missing values for reviews (by dropping rows, as in original notebook)
    - Converts data types
    - Saves the processed data.
    """
    logger.info(f"Starting basic interaction preprocessing from: {interaction_csv_path}")

    try:
        interactions_df = pd.read_csv(interaction_csv_path)
        logger.info(f"Loaded {len(interactions_df)} raw interactions.")
    except FileNotFoundError:
        logger.error(f"Raw interactions file not found at {interaction_csv_path}")
        return

    # Handle Missing Values
    # The original notebook dropped rows if any value was missing.
    # 'review' column was the main source of NaNs.
    # If 'rating' is present, dropping the row due to a missing 'review' (if review text isn't used)
    # might be an unnecessary loss of interaction data.
    # However, to stick to the original notebook's logic:
    missing_before = interactions_df.isnull().sum()
    logger.debug(f"Missing values before dropping:\n{missing_before}")

    # The original notebook output showed 'review' had 169 NaNs and these rows were dropped.
    interactions_df_cleaned = interactions_df.dropna()
    logger.info(f"Dropped {len(interactions_df) - len(interactions_df_cleaned)} rows due to any missing values.")

    if interactions_df_cleaned.empty:
        logger.warning("DataFrame is empty after dropping NaNs. No data to process.")
        return

    # Data Transformation (ensure appropriate types)
    try:
        interactions_df_cleaned['user_id'] = interactions_df_cleaned['user_id'].astype(int)
        interactions_df_cleaned['recipe_id'] = interactions_df_cleaned['recipe_id'].astype(int)
        interactions_df_cleaned['rating'] = interactions_df_cleaned['rating'].astype(float) # Or int if appropriate
        # 'date' column could be converted to datetime if needed for time-based analysis
        # interactions_df_cleaned['date'] = pd.to_datetime(interactions_df_cleaned['date'])
    except Exception as e:
        logger.error(f"Error during data type conversion: {e}", exc_info=True)
        return

    logger.info("First few rows of the basic preprocessed interaction data:")
    logger.info("\n" + interactions_df_cleaned.head().to_string())
    logger.info(f"Shape of preprocessed data: {interactions_df_cleaned.shape}")

    # Save the Preprocessed Data
    try:
        os.makedirs(PROCESSED_DATA_DIR, exist_ok=True)
        interactions_df_cleaned.to_csv(save_path, index=False)
        logger.info(f"Basic preprocessed interaction data saved to {save_path}")
    except IOError as e:
        logger.error(f"Error saving preprocessed data to {save_path}: {e}", exc_info=True)

def main():
    logger.info("--- Running Basic Interaction Preprocessing Script ---")
    preprocess_basic_interactions(INTERACTION_CSV_PATH, PREPROCESSED_INTERACTIONS_SAVE_PATH)
    logger.info("--- Basic Interaction Preprocessing Script Finished ---")

if __name__ == "__main__":
    main()
    # TODO (Testing):
    # - Test if the file loads correctly.
    # - Test if NaNs are handled as expected.
    # - Test if data types are converted correctly.
    # - Test if the output file is saved in the correct location and format.