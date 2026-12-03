"""Do Kaggle-style TF-IDF vectors land near the same recipe's RAW vector?

New recipes only have Kaggle fields (Keywords instead of RAW tags, often a
boilerplate description), so their content vectors may not be comparable with
the catalogue's. On a random sample of overlap recipes (seed 20261126), the
Kaggle-style text (kaggle_catalogue.content_text, exactly as for new recipes)
is vectorised with the fitted vectorizer and compared with the RAW
'content_features' vectors of the whole catalogue:
  * cosine(Kaggle vector, RAW vector of the same recipe);
  * rank of the same recipe among all 231k RAW vectors (recall@1/@10/@100);
  * overlap of the top-20 RAW neighbours found from either vector (Jaccard),
    i.e. whether "similar recipes" for a new recipe resemble what the RAW
    version would get.

Usage: python -I ML/src/evaluation/kaggle_tfidf_check.py \
  ML/data/datasets/recipes.csv ML/data/processed/recipes_processed.csv \
  ML/models/recommendation_models.joblib <out.json>
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from joblib import load

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from recommendation.kaggle_catalogue import content_text, display_name, legacy_name, r_list  # noqa: E402

SEED = 20261126
SAMPLE = 2000
TOP = 20


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    src, catalogue, models_path, out = map(Path, sys.argv[1:5])
    vec = load(models_path)['tfidf_vectorizer']
    old = pd.read_csv(catalogue, usecols=['id', 'content_features'])
    old['id'] = old['id'].astype(int)
    raw = vec.transform(old['content_features'].fillna('')).tocsr()
    pos = pd.Series(np.arange(len(old)), index=old['id'])

    rng = np.random.default_rng(SEED)
    wanted = set(rng.choice(old['id'].to_numpy(), size=SAMPLE, replace=False).tolist())
    texts = {}
    for chunk in pd.read_csv(src, usecols=['RecipeId', 'Name', 'Description', 'RecipeCategory',
                                           'Keywords', 'RecipeIngredientParts'],
                             chunksize=50_000, low_memory=False):
        chunk = chunk[pd.to_numeric(chunk['RecipeId'], errors='coerce').isin(wanted)]
        for rid, name, desc, cat, kw, parts in zip(chunk['RecipeId'].astype(int), chunk['Name'],
                                                   chunk['Description'], chunk['RecipeCategory'],
                                                   chunk['Keywords'], chunk['RecipeIngredientParts']):
            tags = ([display_name(cat)] if isinstance(cat, str) else []) + r_list(kw)
            texts[rid] = content_text(legacy_name(name),
                                      display_name(desc) if isinstance(desc, str) else '',
                                      r_list(parts), tags)
    ids = sorted(texts)
    kag = vec.transform([texts[i] for i in ids]).tocsr()
    rows = pos[ids].to_numpy()

    same, ranks, jacc = [], [], []
    for k in range(0, len(ids), 50):
        sims_k = (kag[k:k + 50] @ raw.T).toarray()
        sims_r = (raw[rows[k:k + 50]] @ raw.T).toarray()
        for j in range(sims_k.shape[0]):
            target = rows[k + j]
            s = sims_k[j]
            same.append(float(s[target]))
            ranks.append(int((s > s[target]).sum()) + 1)
            s[target] = -1
            r = sims_r[j]
            r[target] = -1
            a = set(np.argpartition(-s, TOP)[:TOP].tolist())
            b = set(np.argpartition(-r, TOP)[:TOP].tolist())
            jacc.append(len(a & b) / len(a | b))
    ranks = np.array(ranks)
    result = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/kaggle_tfidf_check.py',
        'seed': SEED, 'sample': len(ids), 'catalogue': int(len(old)),
        'cosine_same_recipe': {q: round(float(np.quantile(same, float(q))), 4) for q in ('0.1', '0.5', '0.9')},
        'recall_at': {str(n): round(float((ranks <= n).mean()), 4) for n in (1, 10, 100)},
        'median_rank': float(np.median(ranks)),
        f'top{TOP}_neighbour_jaccard': {
            'mean': round(float(np.mean(jacc)), 4),
            'median': round(float(np.median(jacc)), 4),
        },
    }
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
