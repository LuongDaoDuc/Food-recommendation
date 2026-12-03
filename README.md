# Recipe Recommendation System

A comprehensive machine learning-based recipe recommendation system that provides personalized recipe suggestions using collaborative filtering, content-based filtering, and hybrid approaches.

## Dataset

This project uses the **Food.com Recipe and Interaction Dataset**, which contains:
- **180,000+ recipes** with ingredients, nutritional information, and user ratings
- **700,000+ user interactions** and reviews

### Dataset Attribution
- **Source**: Food.com (originally Recipe1M dataset)
- **Kaggle Dataset**: [Food.com Recipes and Interactions](https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions)
- **Original Paper**: "Recipe1M+: A Dataset for Learning Cross-Modal Embeddings for Cooking Recipes and Food Images"
- **Citation**: If you use this dataset, please cite the original work

### Dataset Files Required
- `RAW_recipes.csv`: Recipe information including ingredients, tags, nutrition facts, and cooking time
- `RAW_interactions.csv`: User-recipe interactions with ratings and reviews

**Note**: Dataset files are large and are not tracked in Git. Place downloaded files in `ML/data/datasets/`.

## Features

- **Hybrid Recommendation Engine**: Combines collaborative filtering (SVD) and content-based filtering (TF-IDF)
- **User Profile Management**: Supports dietary preferences, cuisine choices, and cooking time constraints
- **Interactive CLI Interface**: Easy-to-use command-line interface for new and existing users
- **Smart Categorization**: Automatic recipe categorization with clustering for uncategorized recipes
- **Rating System**: Users can rate recipes to improve future recommendations
- **Data Pipeline**: Complete preprocessing and model training pipeline

## Project Structure

```
recipe-recommendation-system/
├── ML/
│   ├── src/
│   │   ├── preprocessing/                 # Dataset preprocessing and initial training
│   │   ├── models/                        # Model retraining
│   │   └── recommendation/                # Data loading and recommendation engine
│   ├── data/
│   │   ├── datasets/                      # Raw Food.com CSV files
│   │   └── processed/                     # Processed CSV files and cache
│   ├── notebooks/                         # Analysis and development notebooks
│   ├── models/                            # Trained joblib artifacts
│   ├── reports/                           # ML-generated plots
│   ├── tests/
│   ├── requirements.txt
│   └── README.md
├── Backend/                               # NestJS M3.1 foundation
├── frontend/                              # Reserved; not implemented
├── data/Scripts/
│   ├── recommender_app.py                 # CLI compatibility entry point
│   └── recipe_app/                        # CLI, health, database, shared config
├── Migrate_Data/                          # PostgreSQL schema, tools, config example, and runbook
├── Report/                                # Technical report and report-generation assets
├── health_calculator.py                   # BMI, body-fat, and calorie calculations
├── setup.py                             # Project setup script
├── QUICKSTART.md                         # Quick start guide
├── test_health_meal_planning.py          # Health-guided meal-plan tests
├── project_health_check.py              # System validation
├── LICENSE                               # MIT License
└── README.md                            # This file
```

### Key Files Description
- **recommender_app.py**: Stable CLI entry point; recommendation code lives in `ML/src/recommendation/`
- **recipe_app/main.py**: Routes between health-only, health-guided weekly planning, and recipe recommendations
- **recipe_app/health_workflow.py**: Connects calculator results to calorie-aware recipe ranking and plan persistence
- **ML/src/recommendation/recommendations.py**: Content-based, hybrid, and profile-based recommendation algorithms
- **recipe_app/database.py**: Shared PostgreSQL/SQLite connection and persistence helpers
- **health_calculator.py**: Health calculations used by the health-guided meal workflow
- **ML/src/preprocessing/preprocess_recipes_and_build_initial_models.py**: Complete data pipeline from raw data to trained models
- **setup.py**: Automated setup script for dependencies and NLTK data
- **QUICKSTART.md**: Step-by-step getting started guide

### Refactoring and Dependency Order

The package follows a one-way dependency flow to avoid circular imports:
the recommendation engine and data loader are in `ML/src/recommendation/`.
The shared `recipe_app` package retains CLI routing, health workflow, database,
UI, and configuration. The compatibility entry point adds both source roots
and re-exports the existing API. Keep application/database concerns outside
the ML engine when adding the future Backend.

## Getting Started (Quick Setup)

### Prerequisites
- Python 3.8 or higher
- At least 4GB RAM (8GB recommended for preprocessing)
- 2GB free disk space
- Internet connection for downloading dependencies and dataset

### Installation Steps

1. **Clone the repository**:
   ```bash
   git clone https://github.com/yourusername/recipe-recommendation-system.git
   cd recipe-recommendation-system
   ```

2. **Create and activate virtual environment** (recommended):
   ```bash
   # Create virtual environment
   python -m venv venv
   
   # Activate (Windows)
   venv\Scripts\activate
   
   # Activate (macOS/Linux)
   source venv/bin/activate
   ```

3. **Install dependencies**:
   ```bash
   pip install -r ML/requirements.txt
   ```
   
4. **Download NLTK data** (required for text processing):
   ```bash
   python -c "import nltk; nltk.download('stopwords'); nltk.download('wordnet'); nltk.download('punkt')"
   ```

### Data Setup

> **Full guide:** [`ML/DATA_AND_MODELS.md`](ML/DATA_AND_MODELS.md) lists all four
> datasets the current app uses and every step that rebuilds the processed
> files and models. The steps below cover only the first stage.

1. **Download the Food.com Dataset**:
   - Visit [Food.com Recipes and Interactions on Kaggle](https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions)
   - Download the dataset (requires free Kaggle account)
   - Extract the files

2. **Place data files** in `ML/data/datasets/`:
   ```
   ML/data/datasets/
   ├── RAW_recipes.csv     (~500MB)
   └── RAW_interactions.csv (~300MB)
   ```

3. **Run preprocessing** to prepare the data and build initial models:
   ```bash
   python ML/src/preprocessing/preprocess_recipes_and_build_initial_models.py
   ```
   
   This step will:
   - Clean and process the recipe data
   - Extract features for content-based filtering
   - Filter and prepare interaction data for collaborative filtering
   - Train initial SVD and TF-IDF models
   - Create recipe clusters and categories
   - Generate processed files in `ML/data/processed/` and models in `ML/models/`

**⚠️ Important**: The preprocessing step may take 10-30 minutes depending on your system, as it processes 180K+ recipes and 700K+ interactions.

## Usage

### Running the Recommendation System

```bash
python data/Scripts/recommender_app.py
```

### Features Available:

1. **Health-Guided Weekly Plan**: Use health-calculated calorie targets and dietary preferences to rank seven days of recipes, with 3-8 meals per day
2. **Health Calculator Only**: Calculate BMI, estimated body fat, BMR, TDEE, and a calorie target; save results to the configured database
3. **Recipe Recommendations**: Preserve the existing new-user and existing-user recommendation workflows
4. **Rating System**: Rate recommended recipes to improve future suggestions

At startup, select **Health-guided weekly plan**, **Health calculator only**, or
**Recipe recommendations**. Health data and weekly plans are saved in the
`user_health_plans` and `user_weekly_meal_plans` tables in the configured
database. The root `recommendations.db` remains the local SQLite fallback;
PostgreSQL is selected through environment configuration.
Weekly recipe ranking uses the available calorie data; macro/micronutrient
targets and WHO compliance are not enforced by the current dataset. Dietary
tags are not an allergen-safety guarantee; review ingredient lists.

## PostgreSQL Configuration and Safe Migration

The shared database layer supports PostgreSQL and a local SQLite fallback.
Without PostgreSQL settings, `DB_ENGINE=auto` keeps using
`recommendations.db`; setting a PostgreSQL `DATABASE_URL` or the required
`DB_HOST`, `DB_NAME`, and `DB_USER` values selects PostgreSQL. To require
PostgreSQL explicitly, set `DB_ENGINE=postgresql`. Copy
`Migrate_Data\.env.example` to `.env` for local configuration; existing process
environment variables take precedence. Never commit `.env` or store production
credentials in the repository.

Before switching the application to PostgreSQL, test the migration on an
isolated staging database:

1. Stop application writers and create a new backup outside the project tree:
   ```powershell
   python Migrate_Data\backup_sqlite.py `
     --source-path recommendations.db `
     --backup-path D:\SecureBackup\recommendations.pre-migration.db
   ```
2. Create an empty staging database, set `$env:PG_DSN` to its DSN, and apply
   `Migrate_Data/001_init_postgres_schema.sql`.
3. Run `Migrate_Data/migrate_sqlite_to_postgres.py` first with `--dry-run`,
   then without it to migrate the backup, and finally with `--verify-only`.
   See [`Migrate_Data/migration_runbook.md`](Migrate_Data/migration_runbook.md)
   for the complete commands and expected row counts.
4. Only after verification succeeds, set the application PostgreSQL
   environment variables and `DB_ENGINE=postgresql`, then test against staging
   before any production change.

`PG_DSN` is only for `psql` and the migration CLI; it does not configure the
application. The app reads its own `DB_ENGINE` and `DATABASE_URL` or `DB_*`
settings.

The SQLite source database is never modified by these tools. PostgreSQL
sequence updates via `setval` are not rolled back with the data transaction:
after a migration failure, inspect and resynchronize sequence high-water marks
before retrying. An advanced sequence can cause an ID gap, but does not by
itself indicate lost rows.

### Sample Workflow:

1. **For New Users**:
   - Choose "New User" option
   - Create profile with dietary preferences (vegetarian, vegan, etc.)
   - Specify preferred cuisines and favorite ingredients
   - Set maximum cooking time
   - Receive personalized recommendations
   - Rate recipes to improve future suggestions

2. **For Existing Users**:
   - Choose "Existing User" option
   - Enter your User ID
   - Receive hybrid recommendations based on your history
   - Rate new recipes to update your profile

## Technical Details

### Machine Learning Models

1. **Collaborative Filtering**: 
   - **Algorithm**: SVD (Singular Value Decomposition) using scikit-surprise
   - **Purpose**: Predict user ratings based on similar users' preferences
   - **Features**: User-item interaction matrix with ratings 1-5

2. **Content-Based Filtering**: 
   - **Algorithm**: TF-IDF vectorization with cosine similarity
   - **Purpose**: Find recipes similar to those a user has liked
   - **Features**: Recipe text (name, description, ingredients, tags)

3. **Clustering**: 
   - **Algorithm**: K-Means clustering with optimal k selection
   - **Purpose**: Group similar recipes for better categorization
   - **Features**: Ingredient vectors, tag vectors, and nutritional data

4. **Hybrid Approach**: 
   - **Method**: Weighted combination of CF and content-based scores
   - **Weight**: 70% collaborative filtering + 30% content-based (configurable)
   - **Fallback**: Content-based and popularity-based for new users

### Key Technologies

- **Machine Learning**: scikit-learn, scikit-surprise
- **Data Processing**: pandas, numpy
- **Text Processing**: NLTK, TF-IDF vectorization
- **Similarity**: Cosine similarity, RapidFuzz for fuzzy matching
- **Database**: PostgreSQL for configured deployments, with SQLite fallback for local development
- **Visualization**: matplotlib, seaborn

## Data Processing Pipeline

1. **Recipe Preprocessing**:
   - Nutritional information extraction
   - Dietary restriction detection
   - Text feature preparation for content-based filtering
   - Recipe categorization and clustering

2. **Interaction Preprocessing**:
   - Data cleaning and deduplication
   - User/recipe activity filtering
   - Rating normalization

3. **Model Training**:
   - SVD model for collaborative filtering
   - TF-IDF vectorizer for content similarity
   - K-Means clustering for recipe grouping

## Testing and Validation

Run the test suite to verify everything is working:
```bash
python -m unittest test_health_meal_planning
python ML/tests/test_recommendations.py
python project_health_check.py
```

## Troubleshooting

### Common Issues

1. **"Dataset files not found"**
   - Ensure you've downloaded and placed `RAW_recipes.csv` and `RAW_interactions.csv` in `ML/data/datasets/`
   - Check file names match exactly (case-sensitive)

2. **"scikit-surprise import error"**
   ```bash
   pip install scikit-surprise
   ```

3. **NLTK data missing**
   ```bash
   python -c "import nltk; nltk.download('stopwords'); nltk.download('wordnet')"
   ```

4. **Memory issues during preprocessing**
   - Close other applications
   - Use a machine with at least 8GB RAM
   - Consider processing a subset of data first

5. **Long preprocessing time**
   - This is normal - the full dataset preprocessing takes 15-30 minutes
   - You can monitor progress through the console output

### Performance Tips
- Use SSD storage for faster data loading
- Ensure sufficient RAM (8GB recommended)
- Close unnecessary applications during preprocessing

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/new-feature`)
3. Commit your changes (`git commit -am 'Add new feature'`)
4. Push to the branch (`git push origin feature/new-feature`)
5. Create a Pull Request

## Future Improvements

- [ ] Web-based user interface
- [ ] Deep learning models for better recommendations
- [ ] Real-time recommendation updates
- [ ] Advanced user preference learning
- [ ] Recipe image analysis
- [ ] Social features (sharing, reviews)

## License

This project is licensed under the MIT License - see the LICENSE file for details.

## Acknowledgments

- **Food.com** and **Kaggle** for providing the comprehensive recipe and interaction dataset
- **scikit-surprise** library developers for excellent collaborative filtering tools
- **scikit-learn** community for robust machine learning algorithms
- **NLTK** team for natural language processing capabilities
- Original researchers of the Recipe1M+ dataset for inspiring this work

## Dataset License

Please ensure compliance with the Food.com dataset license terms available on Kaggle. This project is for educational and research purposes.

## Disclaimer

This recommendation system is built for educational purposes. The dataset used belongs to Food.com and is distributed through Kaggle under their respective licenses.
