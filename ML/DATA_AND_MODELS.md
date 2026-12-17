# Downloading the data and rebuilding the models

The repository contains the code only. The datasets (about 2 GB), the files
built from them (about 2.5 GB) and the trained models are not in Git, because
of their size and because some of the source data is not openly licensed.
Every step below runs on your own machine. The steps use the same scripts that
built the files in the project; their own docstrings give the full rules.

Commands are for Windows PowerShell and run from the **repository root**.

## 0. Requirements

- Python 3.14 (the version the project was built with), in a virtual
  environment at `venv\`.
- About 6 GB of free disk space and at least 8 GB of RAM. The ML service
  alone uses about 3 GB once loaded.
- A free Kaggle account to download the datasets.

```powershell
python -m venv venv
venv\Scripts\python -m pip install -r ML\requirements.txt
```

NLTK data (stopwords, wordnet, punkt) is downloaded automatically by the first
preprocessing script.

Several scripts write a statistics JSON file. Make a folder for those files
(it is ignored by Git):

```powershell
New-Item -ItemType Directory -Force ML\reports\build
```

## 1. Download the datasets

Put the four files below in `ML\data\datasets\`, with these exact names.

| File | Kaggle dataset | Used for |
|---|---|---|
| `RAW_recipes.csv` | [Food.com Recipes and Interactions](https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions) (shuyangli94) | main recipe catalogue |
| `RAW_interactions.csv` | same dataset as above | ratings for collaborative filtering (SVD) |
| `recipes.csv` | "Food.com - Recipes and Reviews" ([kaggle.com/datasets/irkaal/foodcom-recipes-and-reviews](https://www.kaggle.com/datasets/irkaal/foodcom-recipes-and-reviews)) | nutrition in grams, servings, photos, and about 287,000 extra recipes |
| `recipes_w_search_terms.csv` | [Food.com Recipes with Search Terms and Tags](https://www.kaggle.com/datasets/shuyangli94/foodcom-recipes-with-search-terms-and-tags) (shuyangli94) | ingredient lines with amounts |

To check that you have the same files the project used, compare their SHA-256
hashes. Only these two were recorded:

```powershell
Get-FileHash ML\data\datasets\recipes.csv -Algorithm SHA256
#   7D564E2FABB9D50D101C4605BDDEC2612B5E10225778AB015AB68490452788C2
Get-FileHash ML\data\datasets\recipes_w_search_terms.csv -Algorithm SHA256
#   1A26BCBCF6983EC108FB9B75FF2390ABD32C070162D8D9AFD28C94AC400C99DC
```

**Licences.** Read each dataset's licence on Kaggle before use. The search-terms
dataset says "Data files © Original Authors", which is not an open licence:
do not publish these CSV files or the files built from them (step 2), and do
not commit them to a public repository. The `.gitignore` already keeps them out.

## 2. Build the processed data and the models

Run the steps in this order: each one reads the output of the earlier ones.
The times are rough, on an 8 GB laptop.

### 2.1 Main catalogue, interactions, SVD and TF-IDF (10–30 min)

```powershell
venv\Scripts\python ML\src\preprocessing\preprocess_recipes_and_build_initial_models.py
```

Reads `RAW_recipes.csv` and `RAW_interactions.csv`. Writes:

- `ML\data\processed\recipes_processed.csv`, `interactions_processed.csv`, `cf_interactions.csv`
- `ML\models\recommendation_models.joblib` (SVD + TF-IDF vectorizer)
- `ML\models\clustering_model.joblib` (K-Means; only used by the evaluation scripts)

The SVD hyper-parameters come from `svd_params` in
`data\Scripts\recipe_app\config.py` (chosen by `ML\src\evaluation\tune_svd.py`).

These three CSV files and `recommendation_models.joblib` are the **minimum**
the ML service needs (see section 3 to run with only these).

### 2.2 Nutrition in grams, servings and photo URLs

```powershell
venv\Scripts\python -I ML\src\preprocessing\build_recipe_enrichment.py `
    ML\data\datasets\recipes.csv ML\data\processed\recipes_processed.csv `
    ML\data\processed\recipe_enrichment.csv ML\reports\build\recipe_enrichment.json
```

### 2.3 Meal-category model for the extra Kaggle recipes

```powershell
venv\Scripts\python -I ML\src\models\train_kaggle_category_model.py `
    ML\data\datasets\recipes.csv ML\data\processed\recipes_processed.csv `
    ML\models\kaggle_category_model.joblib ML\reports\build\kaggle_category_model.json
```

### 2.4 Extended catalogue (Kaggle recipes not in RAW_recipes)

```powershell
venv\Scripts\python -I ML\src\preprocessing\build_extended_catalogue.py `
    ML\data\datasets\recipes.csv ML\data\processed\recipes_processed.csv `
    ML\models\kaggle_category_model.joblib ML\models\recommendation_models.joblib `
    ML\data\processed ML\reports\build\extended_catalogue.json
```

Writes `recipes_extended.csv` and `recipes_extended_tfidf.npz`. The TF-IDF rows
use the vectorizer from step 2.1, so redo this step whenever you redo 2.1.

### 2.5 Duplicates and recipes with missing ingredient names

```powershell
venv\Scripts\python -I ML\src\preprocessing\find_extended_duplicates.py `
    ML\data\processed ML\reports\build\extended_duplicates.json

venv\Scripts\python -I ML\src\preprocessing\find_incomplete_ingredients.py `
    ML\data\datasets\recipes.csv ML\data\processed ML\reports\build\incomplete_ingredients.json
```

Writes `recipes_extended_duplicates.csv` (Kaggle copies of RAW recipes, dropped
on load) and `recipes_extended_missing_lines.csv` (recipes left out when a user
excludes ingredients, because their ingredient list is incomplete).

### 2.6 Ingredient lines with amounts

```powershell
venv\Scripts\python -I ML\src\preprocessing\build_ingredient_lines.py `
    ML\reports\build\ingredient_lines.json
```

Reads `recipes_w_search_terms.csv` and writes `recipe_ingredient_lines.sqlite`.

### 2.7 Stand-in photos

```powershell
venv\Scripts\python -I ML\src\preprocessing\build_photo_fallbacks.py `
    ML\reports\build\photo_fallbacks.json
```

Writes `recipe_photo_fallbacks.sqlite`. Two kinds of stand-in photo:

- `same_name`: the Food.com photo of another recipe with the same name. The
  copyright of Food.com photos is unclear.
- `dish_type`: openly licensed photos (Wikimedia Commons; from ch.90 also
  Openverse, mostly Flickr), already in `Frontend\public\dish-photos\` with
  their author and licence in `ML\src\preprocessing\dish_photos.json`: first
  the kind of dish named by the end of the recipe name, else (ch.90) the photo
  of the recipe's category, so every recipe without a photo gets one. Shown
  by default from ch.90 (`ML_DISH_TYPE_PHOTOS=0` hides them, as in ch.84-89).

The app labels both kinds as illustrations.

The statistics scripts are optional. The scripts in `ML\src\evaluation\`
(for example `tune_svd.py` and `cluster_other_recipes.py`) and
`apply_meal_categories.py` are not needed to run the app; they write to
`Report\report_assets\`, which is not in the repository, so create that folder
before running them.

## 3. Start the ML service and check it

```powershell
$env:OPENBLAS_NUM_THREADS = '1'
venv\Scripts\python ML\src\service\server.py
```

The service listens on `http://127.0.0.1:8001` (`ML_SERVICE_PORT` to change).
On the first start it builds `ML\data\processed\data_cache.pkl` (about 900 MB);
later starts read that file. Until loading finishes, `GET /health` returns 503.
On an 8 GB laptop it is ready about 80 seconds after start, and food-group
filters become ready about a minute later (the log says
"Food-group masks ready").

```powershell
Invoke-RestMethod http://127.0.0.1:8001/health
```

**Delete `data_cache.pkl` whenever you rebuild step 2.1**, or the service keeps
serving the old data.

To run with only the step 2.1 files, turn off the optional files:

```powershell
$env:ML_EXTENDED_CATALOGUE = '0'   # no recipes_extended.* (only RAW recipes)
$env:ML_INGREDIENT_LINES  = '0'    # no recipe_ingredient_lines.sqlite
$env:ML_PHOTO_FALLBACKS   = '0'    # no recipe_photo_fallbacks.sqlite
```

Without `recipe_enrichment.csv`, nutrition is converted from Food.com's %DV
values instead of read in grams.

### Tests

```powershell
venv\Scripts\python ML\tests\test_recommendations.py
venv\Scripts\python ML\tests\test_ml_service.py
```

## 4. Will my rebuilt models match the project's?

Not exactly. The steps above rebuild the files from the same data and the same
code, but:

- `ML\src\models\retrain_models.py` can retrain the SVD model with ratings
  stored by the app, which a fresh clone does not have;
- library versions (pandas, scikit-learn, scikit-surprise) can change results
  slightly.

So the numbers in the project report (Hit@10, the share of meal-plan days that
meet every target, and so on) describe the project's own files. Measure again
on your rebuilt files before quoting any number.

## Files at a glance

| File | Built by | Needed? |
|---|---|---|
| `processed/recipes_processed.csv` | 2.1 | required |
| `processed/cf_interactions.csv` | 2.1 | required |
| `models/recommendation_models.joblib` | 2.1 | required |
| `processed/interactions_processed.csv` | 2.1 | evaluation only |
| `models/clustering_model.joblib` | 2.1 | evaluation only |
| `processed/recipe_enrichment.csv` | 2.2 | optional (nutrition in grams, servings, photos) |
| `models/kaggle_category_model.joblib` | 2.3 | needed for 2.4 |
| `processed/recipes_extended.csv`, `recipes_extended_tfidf.npz` | 2.4 | optional (`ML_EXTENDED_CATALOGUE`) |
| `processed/recipes_extended_duplicates.csv` | 2.5 | used with the extended catalogue |
| `processed/recipes_extended_missing_lines.csv` | 2.5 | used with the extended catalogue |
| `processed/recipe_ingredient_lines.sqlite` | 2.6 | optional (`ML_INGREDIENT_LINES`) |
| `processed/recipe_photo_fallbacks.sqlite` | 2.7 | optional (`ML_PHOTO_FALLBACKS`) |
| `processed/data_cache.pkl` | ML service, first start | built automatically |
