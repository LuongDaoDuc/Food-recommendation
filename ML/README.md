# Machine Learning

This folder contains the existing recipe preprocessing, model training,
recommendation engine, datasets, trained model artifacts, notebooks, and ML
tests. The Backend and Frontend are separate future components and are not
implemented here.

## Layout

- `src/preprocessing/`: raw data preprocessing and initial training pipeline
- `src/models/`: retraining from collected interactions
- `src/recommendation/`: data loading, content-based and hybrid ranking
- `data/datasets/`: raw Food.com CSV files
- `data/processed/`: generated CSV files and recommendation cache
- `models/`: trained model artifacts
- `notebooks/`: analysis and experimental workflows
- `tests/`: recommendation tests

## Data and models

Not in Git. To download the datasets and rebuild every processed file and
model, follow [`DATA_AND_MODELS.md`](DATA_AND_MODELS.md).

## Run from the project root

```powershell
python ML\src\preprocessing\preprocess_recipes_and_build_initial_models.py
python ML\src\models\retrain_models.py
python ML\tests\test_recommendations.py
python data\Scripts\recommender_app.py
```

Install the current project dependencies with `pip install -r ML/requirements.txt`.
The CLI, health workflow, shared configuration, and database helpers remain in
`data/Scripts/recipe_app/`; `health_calculator.py` remains at the project root.
