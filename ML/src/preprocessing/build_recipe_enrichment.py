"""Build ML/data/processed/recipe_enrichment.csv from the Kaggle Food.com export.

Keeps only recipes that exist in the current catalogue (recipes_processed.csv)
and only fields the catalogue lacks: per-serving nutrition in grams/mg,
servings, yield text and the first image URL. Values are copied as published;
rows with impossible values (negative nutrients, servings <= 0 or > 100) get NaN for that
field, and the counts are written to the stats JSON.

Usage:
  python -I ML/src/preprocessing/build_recipe_enrichment.py \
      <recipes.csv> <recipes_processed.csv> <out.csv> <stats.json>
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

NUTRIENTS = {
    "Calories": "calories_kcal",
    "FatContent": "fat_g",
    "SaturatedFatContent": "saturated_fat_g",
    "CholesterolContent": "cholesterol_mg",
    "SodiumContent": "sodium_mg",
    "CarbohydrateContent": "carbohydrate_g",
    "FiberContent": "fiber_g",
    "SugarContent": "sugar_g",
    "ProteinContent": "protein_g",
}
OUT_COLUMNS = ["id", *NUTRIENTS.values(), "servings", "yield_text", "image_url"]
MAX_SERVINGS = 100
QUOTED = re.compile(r'"((?:[^"\\]|\\.)*)"')


def first_image(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    match = QUOTED.search(text)
    url = match.group(1) if match else text
    return url if url.startswith("https://") else None


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    src, catalogue, out_csv, stats_json = map(Path, sys.argv[1:5])
    catalogue_ids = set(pd.read_csv(catalogue, usecols=["id"])["id"].astype(int))

    usecols = ["RecipeId", *NUTRIENTS, "RecipeServings", "RecipeYield", "Images"]
    frames = []
    for chunk in pd.read_csv(src, usecols=usecols, chunksize=50_000, low_memory=False):
        chunk["RecipeId"] = pd.to_numeric(chunk["RecipeId"], errors="coerce")
        chunk = chunk[chunk["RecipeId"].isin(catalogue_ids)]
        out = pd.DataFrame({"id": chunk["RecipeId"].astype(int)})
        for col, name in NUTRIENTS.items():
            out[name] = pd.to_numeric(chunk[col], errors="coerce")
        out["servings"] = pd.to_numeric(chunk["RecipeServings"], errors="coerce")
        out["yield_text"] = chunk["RecipeYield"].where(chunk["RecipeYield"].notna(), None)
        out["image_url"] = chunk["Images"].map(first_image)
        frames.append(out)
    df = pd.concat(frames, ignore_index=True).drop_duplicates("id")

    invalid = {}
    for name in NUTRIENTS.values():
        bad = df[name] < 0
        invalid[name] = int(bad.sum())
        df.loc[bad, name] = float("nan")
    # Rule chosen by us (not from the source): more than MAX_SERVINGS servings
    # is treated as a data-entry error (the raw maximum is 32767).
    bad_serv = (df["servings"] <= 0) | (df["servings"] > MAX_SERVINGS)
    invalid["servings_le0_or_gt_max"] = int(bad_serv.sum())
    invalid["servings_max_rule"] = MAX_SERVINGS
    df.loc[bad_serv, "servings"] = float("nan")

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    df[OUT_COLUMNS].to_csv(out_csv, index=False)

    present = {c: round(float(df[c].notna().mean()), 4) for c in OUT_COLUMNS[1:]}
    stats = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script": "ML/src/preprocessing/build_recipe_enrichment.py",
        "source": {"file": str(src).replace("\\", "/"), "sha256": sha256(src)},
        "output": {"file": str(out_csv).replace("\\", "/"), "bytes": out_csv.stat().st_size, "sha256": sha256(out_csv)},
        "catalogue_recipes": len(catalogue_ids),
        "enriched_recipes": int(len(df)),
        "share_of_catalogue": round(len(df) / len(catalogue_ids), 4),
        "field_present_share": present,
        "invalid_values_set_to_nan": invalid,
        "servings_quantiles": {str(q): float(df["servings"].quantile(q)) for q in (0.5, 0.95, 0.99, 1.0)},
    }
    stats_json.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
