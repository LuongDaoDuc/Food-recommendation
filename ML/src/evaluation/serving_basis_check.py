"""Ch.52 — kiểm tra dinh dưỡng Food.com (Kaggle recipes.csv) là "cho một khẩu phần".

Không có tổng khối lượng món trong dữ liệu, nên dùng hai bằng chứng gián tiếp:
1. Thống kê: nếu Calories là của CẢ món thì Calories tăng gần tỉ lệ thuận với
   RecipeServings (hệ số dốc log-log ~ +1). Nếu là MỘT khẩu phần thì gần như không
   phụ thuộc (dốc ~ 0, hoặc âm nhẹ vì món nhiều phần như bánh quy có phần nhỏ).
2. Mẫu thủ công: xuất các món ít nguyên liệu (đủ để ước lượng tay) ra JSON để
   đối chiếu; phần ước lượng gán tay nằm trong file JSON riêng (serving_manual_ch52.json).

Chạy: venv\\Scripts\\python -I ML/src/evaluation/serving_basis_check.py <recipes.csv> <out.json> [sample.json]
"""
from __future__ import annotations

import json
import re
import sys

import numpy as np
import pandas as pd

sys.stdout.reconfigure(encoding="utf-8")

SEED = 20261127


def _parts(s: str) -> list[str]:
    return re.findall(r'"([^"]*)"', str(s))


def main(src: str, out: str, sample_out: str | None) -> None:
    cols = ["RecipeId", "Name", "Calories", "RecipeServings", "RecipeYield",
            "RecipeIngredientQuantities", "RecipeIngredientParts", "RecipeInstructions"]
    df = pd.read_csv(src, usecols=cols)
    n_total = len(df)
    d = df[(df.Calories > 0) & (df.RecipeServings > 0)].copy()
    d["servings"] = d.RecipeServings.astype(float)
    # bỏ giá trị servings vô lý (>100) khi hồi quy, nhưng vẫn báo số lượng
    d_fit = d[d.servings <= 100]
    x = np.log(d_fit.servings.values)
    y = np.log(d_fit.Calories.values)
    slope, intercept = np.polyfit(x, y, 1)
    spearman = float(pd.Series(d_fit.servings.values).corr(pd.Series(d_fit.Calories.values), method="spearman"))

    buckets = [(1, 1), (2, 2), (3, 4), (5, 6), (7, 8), (9, 12), (13, 24), (25, 100)]
    by_bucket = []
    for lo, hi in buckets:
        s = d_fit[(d_fit.servings >= lo) & (d_fit.servings <= hi)]
        by_bucket.append({
            "servings": f"{lo}-{hi}" if lo != hi else str(lo),
            "n": int(len(s)),
            "median_kcal": round(float(s.Calories.median()), 1),
            "p25_kcal": round(float(s.Calories.quantile(0.25)), 1),
            "p75_kcal": round(float(s.Calories.quantile(0.75)), 1),
            "median_kcal_times_servings": round(float((s.Calories * s.servings).median()), 1),
        })
    # cùng phép đo, chỉ lấy món có ≥ 6 nguyên liệu (giảm nhiễu do món rất nhỏ)
    res = {
        "chapter": 52,
        "source": "ML/data/datasets/recipes.csv (Kaggle Food.com, cột Calories, RecipeServings)",
        "n_rows": int(n_total),
        "n_with_calories_and_servings": int(len(d)),
        "n_servings_missing_or_zero": int(n_total - len(df[(df.RecipeServings > 0)])),
        "n_servings_over_100_excluded_from_fit": int((d.servings > 100).sum()),
        "loglog_slope_kcal_vs_servings": round(float(slope), 3),
        "spearman_kcal_vs_servings": round(spearman, 3),
        "interpretation_rule": "slope ~ +1 => Calories cho ca mon; slope ~ 0 hoac am => cho mot khau phan",
        "by_servings": by_bucket,
        "median_kcal_all": round(float(d.Calories.median()), 1),
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: res[k] for k in ("loglog_slope_kcal_vs_servings", "spearman_kcal_vs_servings", "median_kcal_all")}))
    for b in by_bucket:
        print(b)

    if sample_out:
        d["n_parts"] = d.RecipeIngredientParts.map(lambda s: len(_parts(s)))
        cand = d[(d.n_parts >= 2) & (d.n_parts <= 4) & (d.servings >= 2) & (d.servings <= 12)]
        smp = cand.sample(n=15, random_state=SEED)
        rows = []
        for r in smp.itertuples():
            rows.append({
                "id": int(r.RecipeId), "name": r.Name, "calories_per_row": float(r.Calories),
                "servings": float(r.servings), "yield": None if pd.isna(r.RecipeYield) else str(r.RecipeYield),
                "quantities": _parts(r.RecipeIngredientQuantities), "parts": _parts(r.RecipeIngredientParts),
                "instructions": _parts(r.RecipeInstructions)[:8],
            })
        with open(sample_out, "w", encoding="utf-8") as f:
            json.dump({"seed": SEED, "filter": "2-4 nguyen lieu, 2-12 khau phan", "n_candidates": int(len(cand)),
                       "rows": rows}, f, ensure_ascii=False, indent=2)
        print("sample written", len(rows))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
