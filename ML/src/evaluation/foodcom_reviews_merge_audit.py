"""Audit joining Kaggle "Food.com - Recipes and Reviews" (recipes.csv) onto RAW_recipes.csv.

Measures (no values are invented):
- id overlap between the two files and name agreement on shared ids;
- agreement of per-serving nutrition: old %DV converted with the pre-2016 FDA
  Daily Values used by the Backend (PDV_REFERENCE) vs. new gram/mg columns;
- coverage of fields the current catalogue lacks (servings, yield, quantities,
  images, fibre, cholesterol, carbohydrate in grams).

Usage:
  python -I ML/src/evaluation/foodcom_reviews_merge_audit.py <recipes.csv> <RAW_recipes.csv> <out.json>
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

# Same constants as Backend/src/meal-plans/meal-planner.ts PDV_REFERENCE.
PDV_REFERENCE = {"fat_g": 65.0, "carb_g": 300.0, "protein_g": 50.0, "sat_fat_g": 20.0, "sodium_mg": 2400.0}
# RAW_recipes nutrition order: calories, total fat, sugar, sodium, protein, saturated fat, carbohydrates (%DV).
OLD_ORDER = ["calories", "fat_pdv", "sugar_pdv", "sodium_pdv", "protein_pdv", "sat_fat_pdv", "carb_pdv"]
R_TOKEN = re.compile(r'NA|"((?:[^"\\]|\\.)*)"')
NEW_COLS = [
    "RecipeId", "Name", "Images", "RecipeIngredientQuantities", "RecipeIngredientParts",
    "Calories", "FatContent", "SaturatedFatContent", "CholesterolContent", "SodiumContent",
    "CarbohydrateContent", "FiberContent", "SugarContent", "ProteinContent",
    "RecipeServings", "RecipeYield", "AggregatedRating", "ReviewCount",
]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def r_vector(value) -> list[str | None] | None:
    """Parse an R literal such as c("a", NA, "b") or a bare "x"."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text in ("character(0)", "NA", ""):
        return []
    return [m.group(1) if m.group(0) != "NA" else None for m in R_TOKEN.finditer(text)]


def norm_name(value) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value).lower()).strip()


def load_new(path: Path) -> pd.DataFrame:
    parts = []
    for chunk in pd.read_csv(path, usecols=NEW_COLS, chunksize=50_000, low_memory=False):
        q = chunk["RecipeIngredientQuantities"].map(r_vector)
        p = chunk["RecipeIngredientParts"].map(r_vector)
        imgs = chunk["Images"].map(r_vector)
        out = chunk.drop(columns=["Images", "RecipeIngredientQuantities", "RecipeIngredientParts"]).copy()
        out["n_parts"] = p.map(lambda v: None if v is None else len(v))
        out["n_quantities"] = q.map(lambda v: None if v is None else len(v))
        out["n_quantities_present"] = q.map(lambda v: None if v is None else sum(x is not None and x != "" for x in v))
        out["n_images"] = imgs.map(lambda v: 0 if v is None else len(v))
        parts.append(out)
    df = pd.concat(parts, ignore_index=True)
    df["RecipeId"] = pd.to_numeric(df["RecipeId"], errors="coerce")
    return df


def load_old(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path, usecols=["id", "name", "nutrition", "n_ingredients"])
    nut = df["nutrition"].map(lambda s: json.loads(s) if isinstance(s, str) else [np.nan] * 7)
    nut = pd.DataFrame(nut.tolist(), columns=OLD_ORDER, index=df.index)
    return pd.concat([df.drop(columns=["nutrition"]), nut], axis=1)


def agreement(ref: pd.Series, new: pd.Series) -> dict:
    mask = ref.notna() & new.notna()
    a, b = ref[mask].astype(float), new[mask].astype(float)
    rel_mask = a.abs() >= 1.0  # relative error is meaningless near zero
    rel = ((b[rel_mask] - a[rel_mask]).abs() / a[rel_mask].abs())
    absdiff = (b - a).abs()
    return {
        "n": int(mask.sum()),
        "spearman": round(float(a.corr(b, method="spearman")), 4) if len(a) > 2 else None,
        "median_abs_diff": round(float(absdiff.median()), 3),
        "p95_abs_diff": round(float(absdiff.quantile(0.95)), 3),
        "n_relative": int(rel_mask.sum()),
        "share_within_5pct": round(float((rel <= 0.05).mean()), 4),
        "share_within_15pct": round(float((rel <= 0.15).mean()), 4),
        "median_ratio_new_over_old": round(float((b[rel_mask] / a[rel_mask]).median()), 4),
    }


def share(series: pd.Series) -> float:
    return round(float(series.mean()), 4)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    new_path, old_path, out_path = map(Path, sys.argv[1:4])
    new = load_new(new_path)
    old = load_old(old_path)

    new_ids, old_ids = set(new["RecipeId"].dropna().astype(int)), set(old["id"].astype(int))
    both = new.merge(old, left_on="RecipeId", right_on="id", how="inner")
    name_eq = both["Name"].map(norm_name) == both["name"].map(norm_name)

    old_g = pd.DataFrame({
        "calories": both["calories"],
        "fat_g": both["fat_pdv"] / 100 * PDV_REFERENCE["fat_g"],
        "sat_fat_g": both["sat_fat_pdv"] / 100 * PDV_REFERENCE["sat_fat_g"],
        "sodium_mg": both["sodium_pdv"] / 100 * PDV_REFERENCE["sodium_mg"],
        "protein_g": both["protein_pdv"] / 100 * PDV_REFERENCE["protein_g"],
        "carb_g": both["carb_pdv"] / 100 * PDV_REFERENCE["carb_g"],
    })
    new_g = {
        "calories": both["Calories"], "fat_g": both["FatContent"], "sat_fat_g": both["SaturatedFatContent"],
        "sodium_mg": both["SodiumContent"], "protein_g": both["ProteinContent"], "carb_g": both["CarbohydrateContent"],
    }
    nutrition = {k: agreement(old_g[k], new_g[k]) for k in old_g.columns}
    # Sugar %DV reference is not documented for Food.com: report only the implied reference value.
    s_mask = (both["sugar_pdv"] >= 5) & both["SugarContent"].notna()
    implied_sugar_dv = (both.loc[s_mask, "SugarContent"] / (both.loc[s_mask, "sugar_pdv"] / 100)).median()

    servings = both["RecipeServings"]
    serv_dist = servings.dropna().round().astype(int).clip(upper=13).value_counts().sort_index()
    atwater = 9 * both["FatContent"] + 4 * both["ProteinContent"] + 4 * both["CarbohydrateContent"]
    at_mask = both["Calories"] >= 50
    at_rel = ((atwater[at_mask] - both.loc[at_mask, "Calories"]).abs() / both.loc[at_mask, "Calories"])

    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script": "ML/src/evaluation/foodcom_reviews_merge_audit.py",
        "sources": {
            "new": {"file": str(new_path).replace("\\", "/"), "bytes": new_path.stat().st_size, "sha256": sha256(new_path),
                    "kaggle_title": "Food.com - Recipes and Reviews"},
            "old": {"file": str(old_path).replace("\\", "/"), "bytes": old_path.stat().st_size},
        },
        "rows": {"new": int(len(new)), "old": int(len(old)), "new_unique_ids": len(new_ids), "old_unique_ids": len(old_ids)},
        "overlap": {
            "ids_in_both": len(new_ids & old_ids),
            "share_of_old_covered": round(len(new_ids & old_ids) / len(old_ids), 4),
            "only_new": len(new_ids - old_ids),
            "only_old": len(old_ids - new_ids),
            "joined_rows": int(len(both)),
            "name_equal_after_normalisation": share(name_eq),
            "name_mismatch_examples": both.loc[~name_eq, ["RecipeId", "name", "Name"]].head(8).astype(str).values.tolist(),
        },
        "nutrition_agreement_old_pdv_vs_new_grams": nutrition,
        "implied_sugar_daily_value_g": round(float(implied_sugar_dv), 2) if pd.notna(implied_sugar_dv) else None,
        "new_atwater_check": {
            "rule": "|9*fat + 4*protein + 4*carb - calories| / calories, rows with calories >= 50",
            "n": int(at_mask.sum()),
            "median_rel_diff": round(float(at_rel.median()), 4),
            "share_within_15pct": round(float((at_rel <= 0.15).mean()), 4),
        },
        "coverage_on_joined": {
            "servings_present": share(servings.notna()),
            "servings_distribution_capped_13": {str(k): int(v) for k, v in serv_dist.items()},
            "yield_present": share(both["RecipeYield"].notna()),
            "carb_fibre_cholesterol_present": share(both[["CarbohydrateContent", "FiberContent", "CholesterolContent"]].notna().all(axis=1)),
            "has_image": share(both["n_images"] > 0),
            "quantities_len_equals_parts_len": share(both["n_quantities"] == both["n_parts"]),
            "all_quantities_present": share((both["n_quantities_present"] == both["n_parts"]) & (both["n_parts"] > 0)),
            "parts_count_equals_old_n_ingredients": share(both["n_parts"] == both["n_ingredients"]),
        },
        "limitations": [
            "Both files are scraped from Food.com; agreement shows consistency between the two scrapes, not accuracy against lab or national food tables.",
            "RecipeIngredientQuantities holds numbers only (no units) and its length matches RecipeIngredientParts in only a minority of recipes; neither file keeps the original ingredient lines, so grams per ingredient cannot be recovered.",
            "Old nutrition is %DV rounded to integers, so grams derived from it carry rounding error (e.g. +-0.65 g fat, +-1.5 g carb).",
        ],
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
