"""Ch.52 — so ước lượng tay (serving_manual_estimates_ch52.json) với Calories của dữ liệu.

ratio_per_serving = Calories / (tổng ước lượng / servings)  (~1 nếu số liệu là MỘT khẩu phần)
ratio_whole       = Calories / tổng ước lượng             (~1 nếu số liệu là CẢ món)

Chạy: venv\\Scripts\\python -I ML/src/evaluation/serving_manual_check.py <sample.json> <estimates.json> <out.json>
"""
import json
import statistics
import sys

sys.stdout.reconfigure(encoding="utf-8")


def main(sample_path: str, est_path: str, out: str) -> None:
    sample = {r["id"]: r for r in json.load(open(sample_path, encoding="utf-8"))["rows"]}
    est = json.load(open(est_path, encoding="utf-8"))
    rows = []
    for e in est["estimates"]:
        s = sample[e["id"]]
        total = sum(c["kcal"] for c in e["components"])
        per = total / s["servings"]
        rows.append({
            "id": e["id"], "name": s["name"], "servings": s["servings"],
            "data_kcal": s["calories_per_row"], "estimated_total_kcal": total,
            "estimated_per_serving_kcal": round(per, 1),
            "ratio_per_serving": round(s["calories_per_row"] / per, 3),
            "ratio_whole": round(s["calories_per_row"] / total, 3),
        })
    rp = [r["ratio_per_serving"] for r in rows]
    rw = [r["ratio_whole"] for r in rows]
    res = {
        "chapter": 52, "labelled_by": est["labelled_by"],
        "n_sample": len(sample), "n_estimated": len(rows), "n_not_estimable": len(est["not_estimable"]),
        "median_ratio_per_serving": round(statistics.median(rp), 3),
        "min_ratio_per_serving": min(rp), "max_ratio_per_serving": max(rp),
        "median_ratio_whole": round(statistics.median(rw), 3),
        "n_within_25pct_per_serving": sum(0.75 <= x <= 1.25 for x in rp),
        "rows": rows,
    }
    json.dump(res, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print({k: v for k, v in res.items() if k != "rows" and k != "labelled_by"})
    for r in rows:
        print(r["id"], r["data_kcal"], r["estimated_per_serving_kcal"], r["ratio_per_serving"], r["ratio_whole"])


if __name__ == "__main__":
    main(*sys.argv[1:4])
