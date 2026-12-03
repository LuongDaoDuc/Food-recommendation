"""Build the extended catalogue: Kaggle Food.com recipes absent from RAW_recipes.

Output (ML/data/processed/):
  recipes_extended.csv        one row per new recipe, catalogue + enrichment columns
  recipes_extended_tfidf.npz  TF-IDF rows from the SAME fitted vectorizer as the
                              catalogue (recommendation_models.joblib), in CSV order
Stats JSON: counts of every rule below.

Rules (ours, not from the source):
  * kept: id not in recipes_processed.csv, >= 1 ingredient, Calories > 0,
    all six macro values present and >= 0;
  * name: HTML-unescaped Kaggle name for display; the legacy lower-case form is
    used for the component rule and the TF-IDF text;
  * minutes: Kaggle TotalTime (ISO-8601); None when missing;
  * nutrition %DV computed from grams with the Food.com/FDA-1993 references
    (recommendation/kaggle_catalogue.PDV_REFERENCE), not rounded;
  * category: kaggle_category_model.joblib + its validation threshold
    (below -> "other") + the component-name rule (-> "condiment");
  * popularity (n_ratings): Kaggle ReviewCount, missing -> 0;
  * dietary flags: NOT stored; the engine treats every flag as False for these
    recipes (decision 2026-11-26, see kaggle_dietary_check_ch49.json);
  * servings <= 0 or > 100 -> missing (as build_recipe_enrichment.py).

Usage (repo root):
  venv\\Scripts\\python -I ML/src/preprocessing/build_extended_catalogue.py \
      ML/data/datasets/recipes.csv ML/data/processed/recipes_processed.csv \
      ML/models/kaggle_category_model.joblib ML/models/recommendation_models.joblib \
      ML/data/processed <stats.json>
Then (ch.51) list the Kaggle copies of RAW recipes, which the loader drops:
  venv\\Scripts\\python -I ML/src/preprocessing/find_extended_duplicates.py ML/data/processed <stats.json>
"""
from __future__ import annotations

import hashlib
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from joblib import load
from scipy import sparse

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from recommendation.categories import is_component_name  # noqa: E402
from recommendation.kaggle_catalogue import (  # noqa: E402
    PDV_REFERENCE, category_features, content_text, display_name, iso_minutes, legacy_name, r_list,
)

GRAMS = {
    'Calories': 'calories_kcal', 'FatContent': 'fat_g', 'SaturatedFatContent': 'saturated_fat_g',
    'CholesterolContent': 'cholesterol_mg', 'SodiumContent': 'sodium_mg',
    'CarbohydrateContent': 'carbohydrate_g', 'FiberContent': 'fiber_g',
    'SugarContent': 'sugar_g', 'ProteinContent': 'protein_g',
}
REQUIRED_GRAMS = ['fat_g', 'saturated_fat_g', 'sodium_mg', 'protein_g', 'carbohydrate_g', 'sugar_g']
BOILERPLATE = 'make and share this'
MAX_SERVINGS = 100


def first_image(value):
    items = [u for u in r_list(value) if u.startswith('https://')]
    return items[0] if items else None


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    src, catalogue, cat_model_path, models_path, out_dir, stats_path = map(Path, sys.argv[1:7])
    t0 = time.time()
    old = pd.read_csv(catalogue, usecols=['id', 'name'])
    old_ids = set(old['id'].astype(int))
    old_names = set(old['name'].fillna('').str.strip())
    cat_model = load(cat_model_path)
    tfidf = load(models_path)['tfidf_vectorizer']

    dropped = Counter()
    frames = []
    for chunk in pd.read_csv(src, chunksize=25_000, low_memory=False):
        chunk['RecipeId'] = pd.to_numeric(chunk['RecipeId'], errors='coerce')
        chunk = chunk[chunk['RecipeId'].notna() & ~chunk['RecipeId'].isin(old_ids)].copy()
        chunk['RecipeId'] = chunk['RecipeId'].astype(int)
        grams = pd.DataFrame({name: pd.to_numeric(chunk[col], errors='coerce') for col, name in GRAMS.items()},
                             index=chunk.index)
        ingredients = chunk['RecipeIngredientParts'].map(r_list)
        keep = ingredients.map(len) > 0
        dropped['no_ingredients'] += int((~keep).sum())
        ok_cal = grams['calories_kcal'] > 0
        dropped['calories_missing_or_le0'] += int((keep & ~ok_cal).sum())
        keep &= ok_cal
        ok_macro = grams[REQUIRED_GRAMS].notna().all(axis=1) & (grams[REQUIRED_GRAMS] >= 0).all(axis=1)
        dropped['macro_missing_or_negative'] += int((keep & ~ok_macro).sum())
        keep &= ok_macro
        chunk, grams, ingredients = chunk[keep], grams[keep], ingredients[keep]
        if chunk.empty:
            continue

        keywords = chunk['Keywords'].map(r_list)
        lname = chunk['Name'].map(legacy_name)
        steps = chunk['RecipeInstructions'].map(r_list)
        desc = chunk['Description'].map(lambda v: display_name(v) if isinstance(v, str) else '')
        recipe_category = chunk['RecipeCategory'].map(lambda v: display_name(v) if isinstance(v, str) else None)
        tags = [
            ([c] if isinstance(c, str) and c else []) + list(k)
            for c, k in zip(recipe_category, keywords)
        ]
        feats = [category_features(n, c, k) for n, c, k in zip(chunk['Name'], chunk['RecipeCategory'], keywords)]
        proba = cat_model['model'].predict_proba(cat_model['vectorizer'].transform(feats))
        pred = np.array(cat_model['model'].classes_)[proba.argmax(axis=1)].astype(object)
        pred[proba.max(axis=1) < cat_model['threshold']] = 'other'
        pred[np.array([is_component_name(n) for n in lname])] = 'condiment'

        out = pd.DataFrame({
            'id': chunk['RecipeId'].to_numpy(),
            'name': chunk['Name'].map(display_name).to_numpy(),
            'minutes': chunk['TotalTime'].map(iso_minutes).to_numpy(),
            'tags': [repr(t) for t in tags],
            'ingredients': [repr(list(i)) for i in ingredients],
            'steps': [repr(list(s)) for s in steps],
            'description': desc.to_numpy(),
            'category': pred,
            'calories': grams['calories_kcal'].to_numpy(),
        })
        for pdv, (gram_col, ref) in PDV_REFERENCE.items():
            out[pdv] = (grams[gram_col] / ref * 100).to_numpy()
        out['n_ratings'] = pd.to_numeric(chunk['ReviewCount'], errors='coerce').fillna(0).astype(int).to_numpy()
        out['content_features'] = [
            content_text(n, d, i, t) for n, d, i, t in zip(lname, desc, ingredients, tags)
        ]
        for col in GRAMS.values():
            out[col] = grams[col].to_numpy()
        servings = pd.to_numeric(chunk['RecipeServings'], errors='coerce')
        dropped['servings_set_missing'] += int(((servings <= 0) | (servings > MAX_SERVINGS)).sum())
        out['servings'] = servings.where((servings > 0) & (servings <= MAX_SERVINGS)).to_numpy()
        out['yield_text'] = chunk['RecipeYield'].where(chunk['RecipeYield'].notna(), None).to_numpy()
        out['image_url'] = chunk['Images'].map(first_image).to_numpy()
        frames.append(out)

    df = pd.concat(frames, ignore_index=True).drop_duplicates('id').reset_index(drop=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    csv_path = out_dir / 'recipes_extended.csv'
    npz_path = out_dir / 'recipes_extended_tfidf.npz'
    df.to_csv(csv_path, index=False)
    matrix = tfidf.transform(df['content_features'])
    sparse.save_npz(npz_path, matrix.tocsr(), compressed=True)

    stats = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/preprocessing/build_extended_catalogue.py',
        'source': {'file': 'ML/data/datasets/recipes.csv', 'sha256': sha256(src)},
        'outputs': {
            p.name: {'bytes': p.stat().st_size, 'sha256': sha256(p)} for p in (csv_path, npz_path)
        },
        'kept_recipes': int(len(df)),
        'dropped': dict(dropped),
        'category_counts': df['category'].value_counts().to_dict(),
        'category_threshold': cat_model['threshold'],
        'n_ratings': {
            'zero': int((df['n_ratings'] == 0).sum()),
            'ge_1': int((df['n_ratings'] >= 1).sum()),
            'ge_10': int((df['n_ratings'] >= 10).sum()),
        },
        'minutes_missing': int(df['minutes'].isna().sum()),
        'description_boilerplate_share': round(float(
            df['description'].str.lower().str.startswith(BOILERPLATE).mean()), 4),
        'image_share': round(float(df['image_url'].notna().mean()), 4),
        'servings_share': round(float(df['servings'].notna().mean()), 4),
        'name_also_in_raw_catalogue_lower_exact': int(
            df['name'].map(legacy_name).isin(old_names).sum()),
        'tfidf': {'rows': int(matrix.shape[0]), 'features': int(matrix.shape[1]),
                  'nnz': int(matrix.nnz),
                  'empty_rows': int((np.diff(matrix.tocsr().indptr) == 0).sum())},
        'seconds': round(time.time() - t0, 1),
    }
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
