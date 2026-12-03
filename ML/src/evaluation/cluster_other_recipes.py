"""Step 3: re-run clustering of "other" recipes so k, elbow and silhouette agree.

1. Saved model (before): re-featurize the recipes that the ORIGINAL tag map put
   in "other" with the saved vectorizers/scaler, predict with the saved
   KMeans, and measure its silhouette (never recorded before).
2. New run: recipes that the CORRECTED tag map puts in "other"; k = 2..10;
   inertia + silhouette (3 fixed samples) for every k; choose k by silhouette.
3. Fit the chosen k, save ML/models/clustering_model.joblib (old file is backed
   up), and describe each cluster (size, medians, frequent ingredients and
   most over-represented tags).

Writes Report/report_assets/clustering_other.json. Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\cluster_other_recipes.py
"""

import ast
import json
import shutil
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd
from joblib import dump, load

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation import clustering as cl  # noqa: E402
from recommendation.categories import derive_category  # noqa: E402

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
MODEL = PROJECT_ROOT / 'ML' / 'models' / 'clustering_model.joblib'
BACKUP = PROJECT_ROOT / 'ML' / 'models' / 'backup_before_reclustering' / 'clustering_model.joblib'
OUTPUT = PROJECT_ROOT / 'Report' / 'report_assets' / 'clustering_other.json'
GENERIC_TAGS = {'time-to-make', 'course', 'preparation', 'main-ingredient', 'cuisine',
                'occasion', 'dietary', 'equipment', 'number-of-servings'}


def parse_list(value):
    try:
        parsed = ast.literal_eval(value) if isinstance(value, str) else value
    except (ValueError, SyntaxError):
        return []
    return parsed if isinstance(parsed, list) else []


def describe_clusters(frame, labels):
    tag_lists = frame['tags'].tolist()
    overall_tags = Counter(t for tags in tag_lists for t in set(tags))
    n_total = len(frame)
    clusters = []
    for label in sorted(set(labels)):
        mask = labels == label
        part = frame[mask]
        size = int(mask.sum())
        ingredients = Counter(
            i for items in part['ingredients'] for i in set(map(str, items))
            if i.lower() not in cl.COMMON_INGREDIENTS_TO_FILTER
        )
        tags = Counter(t for tags in part['tags'] for t in set(tags))
        lift = sorted(
            ((t, c / size, (c / size) / (overall_tags[t] / n_total)) for t, c in tags.items()
             if t not in GENERIC_TAGS and c / size >= 0.2),
            key=lambda item: -item[2],
        )[:6]
        clusters.append({
            'cluster': int(label),
            'size': size,
            'share': size / n_total,
            'median_calories': float(part['calories'].median()),
            'median_minutes': float(part['minutes'].median()),
            'median_sugar_pdv': float(part['sugar_pdv'].median()),
            'median_protein_pdv': float(part['protein_pdv'].median()),
            'top_ingredients': [[i, c / size] for i, c in ingredients.most_common(8)],
            'top_tags_by_lift': [[t, share, ratio] for t, share, ratio in lift],
        })
    return clusters


def main():
    started = time.time()
    columns = ['id', 'tags', 'ingredients', 'category', *cl.NUMERIC_FEATURES]
    frame = pd.read_csv(RECIPES, usecols=columns)
    frame['tags'] = frame['tags'].apply(parse_list)
    frame['ingredients'] = frame['ingredients'].apply(parse_list)
    frame['corrected_category'] = frame['tags'].apply(derive_category)

    # 1. Saved model, on the population it was trained for (original map).
    # The backup holds the pre-step-3 model; on re-runs MODEL is already new.
    old_model = load(BACKUP if BACKUP.exists() else MODEL)
    old_other = frame[frame['category'] == 'other'].reset_index(drop=True)
    old_matrix = cl.transform_features(old_other, old_model)
    old_labels = old_model['kmeans_other_recipes'].predict(old_matrix)
    old_sil, old_sil_std = cl.silhouette_stats(old_matrix, old_labels)
    before = {
        'population': 'original tag map',
        'recipes': int(len(old_other)),
        'k': int(old_model['optimal_k_cluster']),
        'inertia_saved': float(old_model['kmeans_other_recipes'].inertia_),
        'silhouette_mean': old_sil,
        'silhouette_std': old_sil_std,
        'cluster_sizes': [int(c) for c in np.bincount(old_labels)],
    }
    print('before', json.dumps(before), flush=True)

    # 2. New run on the corrected "other" population.
    other = frame[frame['corrected_category'] == 'other'].reset_index(drop=True)
    matrix, components = cl.fit_features(other)
    rows = cl.evaluate_k(matrix)
    for row in rows:
        print(row, flush=True)
    k_silhouette = cl.best_silhouette_k(rows)
    k_elbow = cl.elbow_k(rows)
    full_rows = cl.evaluate_k_full_kmeans(matrix)
    for row in full_rows:
        print('full KMeans', row, flush=True)

    # 3. Final model.
    kmeans = cl.make_kmeans(k_silhouette)
    labels = kmeans.fit_predict(matrix)
    final_sil, final_sil_std = cl.silhouette_stats(matrix, labels)
    BACKUP.parent.mkdir(parents=True, exist_ok=True)
    if not BACKUP.exists():
        shutil.copy2(MODEL, BACKUP)
    metadata = {
        'population': 'corrected tag map (recommendation.categories.derive_category)',
        'recipes': int(len(other)),
        'selection_rule': 'highest mean silhouette',
        'k_silhouette': k_silhouette,
        'k_elbow': k_elbow,
        'silhouette_mean': final_sil,
        'silhouette_std': final_sil_std,
        'silhouette_sample': cl.SILHOUETTE_SAMPLE,
        'silhouette_seeds': list(cl.SILHOUETTE_SEEDS),
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
    }
    dump({
        'kmeans_other_recipes': kmeans,
        **components,
        'optimal_k_cluster': k_silhouette,
        'metadata': metadata,
    }, MODEL)

    output = {
        'generated_utc': metadata['generated_utc'],
        'seed': cl.SEED,
        'features': {
            'weights': cl.WEIGHTS,
            'numeric': cl.NUMERIC_FEATURES,
            'removed_ingredients': sorted(cl.COMMON_INGREDIENTS_TO_FILTER),
            'matrix_shape': [int(matrix.shape[0]), int(matrix.shape[1])],
        },
        'before': before,
        'k_search': rows,
        'k_silhouette': k_silhouette,
        'k_elbow': k_elbow,
        'robustness_full_kmeans': {
            'rows': full_rows,
            'k_silhouette': cl.best_silhouette_k(full_rows),
            'k_elbow': cl.elbow_k(full_rows),
        },
        'final': {
            'k': k_silhouette,
            'inertia': float(kmeans.inertia_),
            'silhouette_mean': final_sil,
            'silhouette_std': final_sil_std,
            'clusters': describe_clusters(other, labels),
        },
        'model_file': str(MODEL.relative_to(PROJECT_ROOT)),
        'backup_file': str(BACKUP.relative_to(PROJECT_ROOT)),
        'runtime_seconds': round(time.time() - started, 1),
    }
    OUTPUT.write_text(json.dumps(output, indent=2), encoding='utf-8')
    print('Saved', OUTPUT, 'k_silhouette', k_silhouette, 'k_elbow', k_elbow)


if __name__ == '__main__':
    main()
