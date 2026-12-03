# Quick Start Guide

## 1. Initial Setup

```bash
# Clone the repository
git clone https://github.com/yourusername/DSProject1.git
cd DSProject1

# Run setup script
python setup.py
```

## 2. Prepare Your Data

Place your datasets in `ML/data/datasets/`:
- `RAW_recipes.csv` - Recipe data
- `RAW_interactions.csv` - User interaction data

### Data Format Requirements

**RAW_recipes.csv** should contain:
- `id`: Recipe ID
- `name`: Recipe name  
- `ingredients`: Ingredients list (string format)
- `tags`: Recipe tags
- `nutrition`: Nutrition array
- `minutes`: Cook time
- `description`: Recipe description

**RAW_interactions.csv** should contain:
- `user_id`: User ID
- `recipe_id`: Recipe ID
- `rating`: Rating (1-5)
- `date`: Interaction date

## 3. Process Data and Train Models

```bash
python ML/src/preprocessing/preprocess_recipes_and_build_initial_models.py
```

## 4. Configure and Verify the Database

The app keeps using the root `recommendations.db` when no PostgreSQL settings
are configured. Install the PostgreSQL driver with the requirements, then copy
`Migrate_Data\.env.example` to `.env` and set staging-only credentials.
Existing process environment variables take precedence over `.env`.

```powershell
Copy-Item Migrate_Data\.env.example .env
```

Before enabling PostgreSQL for the app, create an isolated, empty staging
database and take a separate SQLite backup. Do not use the production database
as the migration target:

```powershell
python Migrate_Data\backup_sqlite.py `
  --source-path recommendations.db `
  --backup-path D:\SecureBackup\recommendations.pre-migration.db

$env:PGPASSFILE = 'D:\SecureSecrets\staging.pgpass'
$env:PG_DSN = 'host=<staging-host> port=5432 dbname=<staging-db> user=<staging-user> sslmode=require'
psql "$env:PG_DSN" -v ON_ERROR_STOP=1 `
  -f Migrate_Data\001_init_postgres_schema.sql

python Migrate_Data\migrate_sqlite_to_postgres.py `
  --sqlite-path D:\SecureBackup\recommendations.pre-migration.db `
  --pg-dsn "$env:PG_DSN" --dry-run
python Migrate_Data\migrate_sqlite_to_postgres.py `
  --sqlite-path D:\SecureBackup\recommendations.pre-migration.db `
  --pg-dsn "$env:PG_DSN"
python Migrate_Data\migrate_sqlite_to_postgres.py `
  --sqlite-path D:\SecureBackup\recommendations.pre-migration.db `
  --pg-dsn "$env:PG_DSN" --verify-only
```

Only after verification succeeds, set `DB_ENGINE=postgresql` and the matching
`DATABASE_URL` or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`,
and `DB_SSLMODE` values, then test the app against staging. The root
`recommendations.db` remains in place and is not changed by the migration
tools. PostgreSQL sequence changes made by `setval` are not transactional; if a
failure occurs after sequence synchronization, inspect/resynchronize sequence
values before retrying.
`PG_DSN` is only used by `psql` and the migration CLI; it does not configure the
application.

See `Migrate_Data/migration_runbook.md` for the detailed staging procedure.

## 5. Run the Recommendation System

```bash
python data/Scripts/recommender_app.py
```

At startup:
- Choose **Health-guided weekly plan** to enter health metrics, select 3-8
  meals per day, and set dietary and cuisine preferences. Recipes are ranked
  toward the calculated per-meal calorie target, then saved as a seven-day
  suggestion plan in `user_weekly_meal_plans`.
- Choose **Health calculator only** to calculate and save BMI, estimated body
  fat, BMR, TDEE, and target calories without loading recipe data.
- Choose **Recipe recommendations** to use the original new/existing-user flow.

Health results are stored in `user_health_plans`, and dietary preferences
remain in `user_profiles`, in the configured database. The weekly plan uses
available recipe calories and dietary filters; macro/micronutrient limits
cannot be enforced with the current dataset. Dietary tags are not an
allergen-safety guarantee; review ingredient lists.

## 6. Test the System

```bash
python -m unittest test_health_meal_planning
python ML/tests/test_recommendations.py
python project_health_check.py
```

## Need Sample Data?

If you don't have your own datasets, you can use public recipe datasets from:
- [Food.com Kaggle Dataset](https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions)
- [Recipe1M Dataset](http://pic2recipe.csail.mit.edu/)

Make sure to format the data according to the requirements above.
