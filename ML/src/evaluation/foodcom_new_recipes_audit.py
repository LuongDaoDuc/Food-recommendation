"""Audit the Kaggle Food.com recipes that are NOT in the current catalogue.

Questions answered (all counts measured, nothing hand-labelled):
  * how many new recipes, when were they published, how complete are they
    (nutrition, ingredients, instructions, category, keywords);
  * is the Kaggle ``ReviewCount`` usable as a popularity signal? Checked on the
    overlap with the old catalogue, where the true number of interactions is
    known from RAW_interactions.csv (Spearman, share of zero counts);
  * which RecipeCategory / Keywords values occur, so a meal-category mapping
    can be designed (and later evaluated on the overlap).

Usage:
  python -I ML/src/evaluation/foodcom_new_recipes_audit.py \
      <recipes.csv> <recipes_processed.csv> <RAW_interactions.csv> <out.json>
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

QUOTED = re.compile(r'"((?:[^"\\]|\\.)*)"')
NUTRIENTS = [
    "Calories", "FatContent", "SaturatedFatContent", "CholesterolContent",
    "SodiumContent", "CarbohydrateContent", "FiberContent", "SugarContent",
    "ProteinContent",
]


def r_list(value):
    """Parse the R-style c("a", "b") strings of the Kaggle export."""
    if not isinstance(value, str):
        return []
    text = value.strip()
    if not text or text == "NA" or text == "character(0)":
        return []
    found = QUOTED.findall(text)
    if found:
        return [item for item in found if item and item != "NA"]
    return [text.strip('"')]


def spearman(a, b):
    a = pd.Series(a).rank()
    b = pd.Series(b).rank()
    return float(np.corrcoef(a, b)[0, 1])


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    src, catalogue, interactions, out_json = map(Path, sys.argv[1:5])
    catalogue_ids = set(pd.read_csv(catalogue, usecols=["id"])["id"].astype(int))
    n_ratings = pd.read_csv(interactions, usecols=["recipe_id"])["recipe_id"].value_counts()

    usecols = [
        "RecipeId", "Name", "DatePublished", "RecipeCategory", "Keywords",
        "RecipeIngredientParts", "RecipeInstructions", "AggregatedRating",
        "ReviewCount", "TotalTime", "RecipeServings", "Images", *NUTRIENTS,
    ]
    new_cat, old_cat = Counter(), Counter()
    new_kw = Counter()
    years = Counter()
    n_new = 0
    complete = Counter()
    overlap_review = []
    new_review = []
    new_rating_present = 0
    atwater_ok = atwater_n = 0
    for chunk in pd.read_csv(src, usecols=usecols, chunksize=50_000, low_memory=False):
        chunk["RecipeId"] = pd.to_numeric(chunk["RecipeId"], errors="coerce")
        chunk = chunk[chunk["RecipeId"].notna()]
        chunk["RecipeId"] = chunk["RecipeId"].astype(int)
        is_old = chunk["RecipeId"].isin(catalogue_ids)
        old = chunk[is_old]
        new = chunk[~is_old]

        for value in old["RecipeCategory"].fillna("<missing>"):
            old_cat[value] += 1
        overlap_review.append(pd.DataFrame({
            "review_count": pd.to_numeric(old["ReviewCount"], errors="coerce"),
            "n_ratings": old["RecipeId"].map(n_ratings).fillna(0).to_numpy(),
        }))

        n_new += len(new)
        for value in new["RecipeCategory"].fillna("<missing>"):
            new_cat[value] += 1
        for value in new["Keywords"]:
            new_kw.update(set(r_list(value)))
        for value in new["DatePublished"].fillna(""):
            years[str(value)[:4] or "<missing>"] += 1
        nutr = new[NUTRIENTS].apply(pd.to_numeric, errors="coerce")
        complete["all_nutrients"] += int(nutr.notna().all(axis=1).sum())
        complete["calories_gt_0"] += int((nutr["Calories"] > 0).sum())
        complete["ingredients"] += int(new["RecipeIngredientParts"].map(lambda v: len(r_list(v)) > 0).sum())
        complete["instructions"] += int(new["RecipeInstructions"].map(lambda v: len(r_list(v)) > 0).sum())
        complete["category"] += int(new["RecipeCategory"].notna().sum())
        complete["keywords"] += int(new["Keywords"].map(lambda v: len(r_list(v)) > 0).sum())
        complete["total_time"] += int(new["TotalTime"].notna().sum())
        complete["servings"] += int(pd.to_numeric(new["RecipeServings"], errors="coerce").between(1, 100).sum())
        complete["image"] += int(new["Images"].map(lambda v: isinstance(v, str) and "https://" in v).sum())
        rc = pd.to_numeric(new["ReviewCount"], errors="coerce")
        new_review.append(rc)
        new_rating_present += int(pd.to_numeric(new["AggregatedRating"], errors="coerce").notna().sum())
        big = nutr[nutr["Calories"] >= 50]
        est = 9 * big["FatContent"] + 4 * big["ProteinContent"] + 4 * big["CarbohydrateContent"]
        rel = (est - big["Calories"]).abs() / big["Calories"]
        atwater_n += int(rel.notna().sum())
        atwater_ok += int((rel <= 0.15).sum())

    ov = pd.concat(overlap_review, ignore_index=True)
    ov_known = ov[ov["review_count"].notna()]
    nr = pd.concat(new_review, ignore_index=True)

    def dist(series):
        s = series.fillna(0)
        return {
            "n": int(len(s)),
            "missing": int(series.isna().sum()),
            "zero_or_missing": int((s == 0).sum()),
            "quantiles": {str(q): float(s.quantile(q)) for q in (0.5, 0.9, 0.99, 1.0)},
        }

    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script": "ML/src/evaluation/foodcom_new_recipes_audit.py",
        "new_recipes": n_new,
        "publish_year": dict(sorted(years.items())),
        "completeness_new": {k: {"count": v, "share": round(v / n_new, 4)} for k, v in sorted(complete.items())},
        "atwater_new": {
            "rule": "|9*fat + 4*protein + 4*carb - calories| / calories <= 15%, rows with calories >= 50",
            "n": atwater_n, "share_ok": round(atwater_ok / max(atwater_n, 1), 4),
        },
        "review_count_new": dist(nr),
        "aggregated_rating_present_new": new_rating_present,
        "review_count_vs_true_interactions_overlap": {
            "n": int(len(ov_known)),
            "spearman": round(spearman(ov_known["review_count"], ov_known["n_ratings"]), 4),
            "median_ratio_review_over_interactions": float(
                (ov_known["review_count"] / ov_known["n_ratings"].replace(0, np.nan)).median()
            ),
            "share_review_missing": round(float(ov["review_count"].isna().mean()), 4),
            "share_true_zero": round(float((ov["n_ratings"] == 0).mean()), 4),
        },
        "recipe_category_new_top40": new_cat.most_common(40),
        "recipe_category_new_distinct": len(new_cat),
        "recipe_category_overlap_top40": old_cat.most_common(40),
        "keywords_new_top60": new_kw.most_common(60),
    }
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
