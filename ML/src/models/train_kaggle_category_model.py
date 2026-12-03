"""Meal-category classifier for Kaggle Food.com recipes that have no RAW tags.

Labels: ``derive_category(tags, name)`` of the current rules (v3), computed
from the RAW_recipes tags and name of the 231k recipes present in both files.
Features: only fields every Kaggle recipe has (name words, RecipeCategory,
Keywords), taken from the Kaggle row even for overlap recipes, so training and
inference see the same inputs. The model therefore reproduces the rule
labels; it is not checked against hand labels here.

Split of the overlap (seed 20261126): 70 % train, 10 % validation (choice of
the confidence threshold), 20 % test (reported numbers, used once).
After the model: the deterministic component-name rule (is_component_name on
the legacy-style name) forces "condiment", exactly as for RAW recipes, and a
prediction below the threshold becomes "other" (never offered to a meal slot).

Also measured on the overlap: agreement of the ingredient-screened dietary
flags computed from Kaggle RecipeIngredientParts vs RAW ingredients.

Usage (repo root):
  venv\\Scripts\\python -I ML/src/models/train_kaggle_category_model.py \
      ML/data/datasets/recipes.csv ML/data/processed/recipes_processed.csv \
      ML/models/kaggle_category_model.joblib Report/report_assets/kaggle_category_model_ch49.json
"""
from __future__ import annotations

import ast
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from joblib import dump  # noqa: E402
from sklearn.feature_extraction.text import CountVectorizer  # noqa: E402
from sklearn.linear_model import LogisticRegression  # noqa: E402
from sklearn.metrics import accuracy_score, f1_score, precision_recall_fscore_support  # noqa: E402

from recommendation.categories import derive_category, is_component_name  # noqa: E402
from recommendation.dietary import DIETARY_FLAGS, dietary_flags_from_text  # noqa: E402
from recommendation.kaggle_catalogue import category_features, legacy_name, r_list  # noqa: E402

SEED = 20261126
SLOTS = {
    'breakfast': {'breakfast'},
    'lunch_dinner': {'main_dish', 'soup', 'salad'},
    'snack': {'appetizer', 'side_dish', 'salad', 'dessert'},
}
TARGET_SLOT_PRECISION = 0.95
THRESHOLDS = [round(x, 2) for x in np.arange(0.0, 0.96, 0.05)]


def apply_rules(names, proba, classes, threshold):
    best = proba.argmax(axis=1)
    pred = np.array(classes)[best].astype(object)
    pred[proba.max(axis=1) < threshold] = 'other'
    component = np.array([is_component_name(n) for n in names])
    pred[component] = 'condiment'
    return pred


def slot_metrics(y_true, y_pred):
    out = {}
    for slot, cats in SLOTS.items():
        t = np.isin(y_true, list(cats))
        p = np.isin(y_pred, list(cats))
        tp = int((t & p).sum())
        out[slot] = {
            'predicted': int(p.sum()), 'true': int(t.sum()),
            'precision': round(tp / max(int(p.sum()), 1), 4),
            'recall': round(tp / max(int(t.sum()), 1), 4),
        }
    return out


def report(y_true, y_pred, labels):
    p, r, f, s = precision_recall_fscore_support(y_true, y_pred, labels=labels, zero_division=0)
    return {
        'n': int(len(y_true)),
        'accuracy': round(float(accuracy_score(y_true, y_pred)), 4),
        'macro_f1': round(float(f1_score(y_true, y_pred, labels=labels, average='macro', zero_division=0)), 4),
        'per_class': {
            label: {'precision': round(float(p[i]), 4), 'recall': round(float(r[i]), 4),
                    'f1': round(float(f[i]), 4), 'support': int(s[i])}
            for i, label in enumerate(labels)
        },
        'slots': slot_metrics(y_true, y_pred),
    }


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    src, catalogue, model_out, json_out = map(Path, sys.argv[1:5])
    t0 = time.time()

    old = pd.read_csv(catalogue, usecols=['id', 'name', 'tags', 'ingredients'])
    old['id'] = old['id'].astype(int)
    old['label'] = [
        derive_category(ast.literal_eval(t) if isinstance(t, str) else [], n)
        for t, n in zip(old['tags'], old['name'])
    ]
    old = old.set_index('id')

    rows = []
    for chunk in pd.read_csv(
        src, usecols=['RecipeId', 'Name', 'RecipeCategory', 'Keywords', 'RecipeIngredientParts'],
        chunksize=50_000, low_memory=False,
    ):
        chunk = chunk[pd.to_numeric(chunk['RecipeId'], errors='coerce').isin(old.index)]
        for rid, name, cat, kw, parts in zip(
            chunk['RecipeId'].astype(int), chunk['Name'], chunk['RecipeCategory'],
            chunk['Keywords'], chunk['RecipeIngredientParts'],
        ):
            rows.append((rid, legacy_name(name), category_features(name, cat, r_list(kw)),
                         ' | '.join(p.lower() for p in r_list(parts))))
    df = pd.DataFrame(rows, columns=['id', 'lname', 'features', 'kaggle_ingredients'])
    df['label'] = df['id'].map(old['label'])
    df = df.drop_duplicates('id').reset_index(drop=True)

    rng = np.random.default_rng(SEED)
    order = rng.permutation(len(df))
    n_train, n_val = int(0.7 * len(df)), int(0.1 * len(df))
    split = np.empty(len(df), dtype=object)
    split[order[:n_train]] = 'train'
    split[order[n_train:n_train + n_val]] = 'val'
    split[order[n_train + n_val:]] = 'test'
    df['split'] = split

    vectorizer = CountVectorizer(binary=True, token_pattern=r'\S+', lowercase=False, min_df=3)
    train = df[df['split'] == 'train']
    X_train = vectorizer.fit_transform(train['features'])
    model = LogisticRegression(max_iter=2000, C=1.0)
    model.fit(X_train, train['label'])
    classes = list(model.classes_)
    labels = sorted(set(df['label']))

    def predict(part, threshold):
        proba = model.predict_proba(vectorizer.transform(part['features']))
        return apply_rules(part['lname'].tolist(), proba, classes, threshold)

    val = df[df['split'] == 'val']
    sweep = []
    for th in THRESHOLDS:
        m = slot_metrics(val['label'].to_numpy(), predict(val, th))
        sweep.append({'threshold': th, 'slots': m,
                      'min_precision': min(v['precision'] for v in m.values())})
    ok = [s for s in sweep if s['min_precision'] >= TARGET_SLOT_PRECISION]
    chosen = ok[0]['threshold'] if ok else max(sweep, key=lambda s: s['min_precision'])['threshold']

    test = df[df['split'] == 'test']
    y_test = test['label'].to_numpy()
    test_model = report(y_test, predict(test, 0.0), labels)
    test_chosen = report(y_test, predict(test, chosen), labels)

    # Baseline: most frequent label per RecipeCategory value (train split).
    cat_of = df['features'].str.extract(r'(cat_\S+)')[0].fillna('cat_<none>')
    lookup = df.loc[df['split'] == 'train'].groupby(cat_of[df['split'] == 'train'])['label'] \
        .agg(lambda s: s.value_counts().index[0])
    base_pred = cat_of[df['split'] == 'test'].map(lookup).fillna('other').to_numpy()
    test_baseline = report(y_test, base_pred, labels)

    # Dietary flags: Kaggle ingredient names vs RAW ingredient lists (all overlap).
    raw_text = df['id'].map(old['ingredients']).map(
        lambda v: ' | '.join(str(i).lower() for i in (ast.literal_eval(v) if isinstance(v, str) else []))
    )
    f_raw = dietary_flags_from_text(raw_text)
    f_kag = dietary_flags_from_text(df['kaggle_ingredients'])
    dietary = {}
    for flag in DIETARY_FLAGS:
        a, b = f_raw[flag].to_numpy(bool), f_kag[flag].to_numpy(bool)
        dietary[flag] = {
            'agreement': round(float((a == b).mean()), 4),
            'raw_true': int(a.sum()), 'kaggle_true': int(b.sum()),
            'kaggle_true_given_raw_false': int((b & ~a).sum()),
        }

    model_out.parent.mkdir(parents=True, exist_ok=True)
    dump({'vectorizer': vectorizer, 'model': model, 'threshold': chosen,
          'seed': SEED, 'trained_at': datetime.now(timezone.utc).isoformat(timespec='seconds')}, model_out)

    result = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/models/train_kaggle_category_model.py',
        'labels_source': 'derive_category v3 (RAW tags + RAW name); rule labels, not hand labels',
        'features': 'Kaggle name words + RecipeCategory + Keywords (binary counts, min_df=3)',
        'model': 'LogisticRegression(C=1.0, max_iter=2000)',
        'seed': SEED,
        'rows': {'overlap': int(len(df)), **{k: int((df['split'] == k).sum()) for k in ('train', 'val', 'test')}},
        'features_count': int(len(vectorizer.vocabulary_)),
        'label_distribution': df['label'].value_counts().to_dict(),
        'threshold_rule': 'smallest threshold whose validation precision >= {} for every slot'.format(TARGET_SLOT_PRECISION),
        'threshold_sweep_val': sweep,
        'threshold_chosen': chosen,
        'test_baseline_recipecategory_lookup': test_baseline,
        'test_model_no_threshold': test_model,
        'test_model_chosen_threshold': test_chosen,
        'dietary_flags_kaggle_vs_raw_overlap': dietary,
        'seconds': round(time.time() - t0, 1),
    }
    json_out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    short = {k: result[k] for k in ('rows', 'features_count', 'threshold_chosen', 'seconds')}
    for key in ('test_baseline_recipecategory_lookup', 'test_model_no_threshold', 'test_model_chosen_threshold'):
        short[key] = {k: result[key][k] for k in ('accuracy', 'macro_f1', 'slots')}
    short['dietary'] = dietary
    print(json.dumps(short, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
