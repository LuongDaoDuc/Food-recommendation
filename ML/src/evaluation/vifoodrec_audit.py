"""Data-quality audit of the ViFoodRec dataset (Tran et al., PACLIC 2024).

Usage (paths are arguments; the downloaded CSVs are read as data only):
    venv\\Scripts\\python -I ML/src/evaluation/vifoodrec_audit.py \\
        ML/data/datasets/vifoodrec/foods.csv ML/data/datasets/vifoodrec/ratings.csv \\
        Report/report_assets/vifoodrec_audit.json

Checks (all heuristics are named as such in the output):
- completeness of every column, duplicates, source website (image_link host);
- serving_size / cooking_time / nutrition ranges;
- energy consistency: 9*fat + 4*protein + 4*sugar is a LOWER bound of the
  energy (sugar is only part of the carbohydrate, which is not given);
- ingredient lines: share with an explicit quantity, share in grams/kg/ml/l,
  units damaged by the authors' abbreviation replacement ("muỗngiếng" ...);
- per-serving vs per-recipe calories, estimated from ingredient weights;
- dish_type vs "chay" in the name/tags;
- ratings: users, coverage, value distribution, share equal to the median
  (the paper says 40 % of missing cells were filled with the median).
"""
import hashlib
import json
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

NUTRIENTS = ('calories', 'fat', 'fiber', 'sugar', 'protein')
WEIGHT_RE = re.compile(r'(\d+(?:[.,]\d+)?)\s*(kg|g|gr|gram|ml|lít|lit|l)\b', re.IGNORECASE)
QTY_RE = re.compile(r'\d')
DAMAGED_RE = re.compile(r'muỗng(?=[a-zA-Zàáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ])')


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def describe(series):
    s = pd.to_numeric(series, errors='coerce').dropna()
    if s.empty:
        return None
    q = s.quantile([0, 0.05, 0.25, 0.5, 0.75, 0.95, 1]).round(1).tolist()
    return {'n': int(s.size), 'min': q[0], 'p5': q[1], 'p25': q[2], 'median': q[3],
            'p75': q[4], 'p95': q[5], 'max': q[6], 'zeros': int((s == 0).sum())}


def split_ingredients(text):
    """Approximate: items are comma separated, but a few items contain commas."""
    if not isinstance(text, str):
        return []
    return [part.strip() for part in text.split(',') if part.strip()]


def grams(item):
    """Weight in grams of one ingredient line if it states g/kg/ml/l (ml ~ g)."""
    match = WEIGHT_RE.search(item)
    if not match:
        return None
    value = float(match.group(1).replace(',', '.'))
    unit = match.group(2).lower()
    return value * 1000 if unit in ('kg', 'lít', 'lit', 'l') else value


def main(foods_path, ratings_path, out_path):
    foods = pd.read_csv(foods_path)
    ratings = pd.read_csv(ratings_path)
    n = len(foods)

    serving = pd.to_numeric(
        foods['serving_size'].astype(str).str.extract(r'(\d+)')[0], errors='coerce'
    )
    host = foods['image_link'].astype(str).str.extract(r'https?://([^/]+)/')[0]

    # --- energy lower bound ---
    nut = foods[list(NUTRIENTS)].apply(pd.to_numeric, errors='coerce')
    lower = 9 * nut['fat'] + 4 * nut['protein'] + 4 * nut['sugar']
    valid = nut['calories'] > 0
    ratio = (lower[valid] / nut['calories'][valid])

    # --- ingredients ---
    items_per_recipe, with_qty, with_weight, damaged_items = [], 0, 0, 0
    damaged_examples = Counter()
    total_items = 0
    recipe_weight = []
    for text in foods['ingredients']:
        items = split_ingredients(text)
        items_per_recipe.append(len(items))
        weight = 0.0
        for item in items:
            total_items += 1
            if QTY_RE.search(item):
                with_qty += 1
            g = grams(item)
            if g is not None:
                with_weight += 1
                weight += g
            for m in re.finditer(r'\S*' + DAMAGED_RE.pattern + r'\S*', item):
                damaged_examples[m.group(0)] += 1
            if DAMAGED_RE.search(item):
                damaged_items += 1
        recipe_weight.append(weight if weight > 0 else None)
    recipes_with_damage = int(foods['ingredients'].astype(str).str.contains(DAMAGED_RE).sum())
    method_damage = int(foods['cooking_method'].astype(str).str.contains(DAMAGED_RE).sum())

    # --- per-serving vs per-recipe (heuristic) ---
    w = pd.Series(recipe_weight, dtype='float64')
    usable = w.notna() & (w >= 200) & serving.notna() & (serving > 0) & valid
    kcal_per_100g_if_whole = (nut['calories'][usable] / w[usable] * 100)
    kcal_per_100g_if_serving = (nut['calories'][usable] / (w[usable] / serving[usable]) * 100)

    # --- vegetarian label ---
    text = (foods['dish_name'].fillna('') + ' ' + foods['dish_tags'].fillna('')).str.lower()
    says_chay = text.str.contains(r'\bchay\b', regex=True)

    # --- ratings ---
    r = ratings['rating']
    median = float(r.median())
    per_user = ratings.groupby('userId').size()
    per_food = ratings.groupby('foodId').size()

    out = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'source': {
            'paper': 'Tran A., Dang T., Dang H., Huynh T. A New Dataset and Empirical Evaluation for '
                     'Vietnamese Food Recommendation System. PACLIC 38 (2024), pp. 35-45.',
            'repo': 'https://github.com/QuocAn55/A-New-Dataset-and-Empirical-Evaluation-for-'
                    'Vietnamese-Food-Recommendation-System (Data/Clean Dataset)',
            'license': 'none found in the repository',
            'files': {
                'foods.csv': {'bytes': Path(foods_path).stat().st_size, 'sha256': sha256(foods_path)},
                'ratings.csv': {'bytes': Path(ratings_path).stat().st_size, 'sha256': sha256(ratings_path)},
            },
        },
        'foods': {
            'rows': n,
            'columns': list(foods.columns),
            'uniqueFoodIds': int(foods['food_id'].nunique()),
            'duplicateNames': int(foods['dish_name'].duplicated().sum()),
            'missingPerColumn': {c: int(foods[c].isna().sum()) for c in foods.columns},
            'emptyCookingMethod': int((foods['cooking_method'].fillna('').str.strip() == '').sum()),
            'sourceHosts': {str(k): int(v) for k, v in host.value_counts().items()},
            'dishType': {str(k): int(v) for k, v in foods['dish_type'].value_counts().items()},
            'servingSize': {
                'unparsed': int(serving.isna().sum()),
                'distribution': {str(int(k)): int(v) for k, v in serving.value_counts().sort_index().items()},
            },
            'cookingTimeMinutes': describe(foods['cooking_time']),
            'nutrition': {c: describe(nut[c]) for c in NUTRIENTS},
            'carbohydrateColumn': 'carbohydrates' in foods.columns,
        },
        'energyLowerBoundCheck': {
            'rule': '9*fat + 4*protein + 4*sugar must not exceed calories (sugar is only part of '
                    'the carbohydrate, so this is a lower bound of the energy)',
            'recipesChecked': int(valid.sum()),
            'exceedBy10pct': int((ratio > 1.10).sum()),
            'exceedBy10pctShare': round(float((ratio > 1.10).mean()), 4),
            'exceedBy50pct': int((ratio > 1.50).sum()),
            'ratioDescribe': describe(ratio.round(3)),
        },
        'ingredients': {
            'method': 'heuristic: comma split; quantity = line contains a digit; weight = number '
                      'followed by g/kg/gr/ml/l/lít (ml counted as g)',
            'itemsTotal': total_items,
            'itemsPerRecipe': describe(pd.Series(items_per_recipe)),
            'itemsWithQuantityShare': round(with_qty / total_items, 4),
            'itemsWithWeightShare': round(with_weight / total_items, 4),
            'damagedUnits': {
                'rule': '"muỗng" glued to more letters (e.g. muỗngiếng = miếng, muỗngl = ml), '
                        'apparently from replacing the abbreviation "m"',
                'recipesInIngredients': recipes_with_damage,
                'recipesInIngredientsShare': round(recipes_with_damage / n, 4),
                'recipesInCookingMethod': method_damage,
                'itemsAffected': damaged_items,
                'topForms': dict(damaged_examples.most_common(10)),
            },
        },
        'caloriesPerServingOrRecipe': {
            'method': 'heuristic: ingredient weight from g/kg/ml/l lines only (>= 200 g); energy '
                      'density if calories were for the whole recipe vs for one serving. Typical '
                      'cooked dishes are roughly 50-300 kcal/100 g.',
            'recipesUsed': int(usable.sum()),
            'kcalPer100gIfWholeRecipe': describe(kcal_per_100g_if_whole),
            'kcalPer100gIfPerServing': describe(kcal_per_100g_if_serving),
        },
        'vegetarianLabel': {
            'nameOrTagsSayChay': int(says_chay.sum()),
            'ofThoseLabelledMonMan': int((says_chay & (foods['dish_type'] == 'Món mặn')).sum()),
        },
        'ratings': {
            'rows': int(len(ratings)),
            'users': int(ratings['userId'].nunique()),
            'foodsRated': int(ratings['foodId'].nunique()),
            'foodsRatedNotInFoods': int((~ratings['foodId'].drop_duplicates().isin(foods['food_id'])).sum()),
            'ratingsPerUser': describe(per_user),
            'ratingsPerFood': describe(per_food),
            'valueCounts': {str(k): int(v) for k, v in r.value_counts().sort_index().items()},
            'median': median,
            'shareEqualToMedian': round(float((r == median).mean()), 4),
            'duplicateUserFoodPairs': int(ratings.duplicated(['userId', 'foodId']).sum()),
        },
    }
    # --- signals of synthetic (randomly generated) values ---
    from scipy import stats
    uniform_fit = {}
    for c in NUTRIENTS:
        lo, hi = float(nut[c].min()), float(nut[c].max())
        # Integers drawn uniformly from [lo, hi]: KS against the continuous
        # uniform on [lo - 0.5, hi + 0.5].
        ks = stats.kstest(nut[c], 'uniform', args=(lo - 0.5, hi - lo + 1))
        uniform_fit[c] = {'min': lo, 'max': hi, 'ksStatistic': round(float(ks.statistic), 4),
                          'pValue': float(f'{ks.pvalue:.3g}')}
    corr = nut.corr(method='spearman').round(3)
    weight_per_serving = (w / serving).where(usable)
    counts = r.value_counts().sort_index()
    chi = stats.chisquare(counts.to_numpy())
    out['syntheticSignals'] = {
        'note': 'Tests whether the values behave like independent uniform random numbers.',
        'nutrientUniformKs': uniform_fit,
        'spearmanBetweenNutrients': {
            'calories~fat': corr.loc['calories', 'fat'],
            'calories~protein': corr.loc['calories', 'protein'],
            'calories~sugar': corr.loc['calories', 'sugar'],
            'fat~protein': corr.loc['fat', 'protein'],
        },
        'spearmanCaloriesVsIngredientGramsPerServing': round(float(
            nut['calories'][usable].corr(weight_per_serving[usable], method='spearman')), 3),
        'ratingsChiSquareUniform': {'statistic': round(float(chi.statistic), 2),
                                    'pValue': float(f'{chi.pvalue:.3g}'), 'levels': int(len(counts))},
        'spearmanMeanRatingVsCalories': round(float(
            ratings.groupby('foodId')['rating'].mean().reindex(foods['food_id'])
            .reset_index(drop=True).corr(nut['calories'], method='spearman')), 3),
    }
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return out


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    result = main(*sys.argv[1:4])
    print(json.dumps(result, ensure_ascii=False, indent=1)[:9000])
