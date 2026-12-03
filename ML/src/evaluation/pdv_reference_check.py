"""Infer the Daily Value references behind Food.com %DV columns from the data.

Food.com publishes, per recipe, calories and %DV of total fat, carbohydrate
and protein. If grams = PDV / 100 * DV, energy from Atwater factors is

    kcal ~= 9 * DV_fat/100 * fat_pdv + 4 * DV_carb/100 * carb_pdv
            + 4 * DV_protein/100 * protein_pdv

A no-intercept least-squares fit of kcal on the three PDV columns therefore
gives the implied DV of each macronutrient. The fit is run on recipes with
plausible values (50-3000 kcal, PDVs >= 0) and compared with two candidate
reference sets (US FDA labels before and after the 2016 update).

Writes Report/report_assets/pdv_reference_check.json. Usage (repo root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\pdv_reference_check.py
"""

import json
import time
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
OUTPUT = PROJECT_ROOT / 'Report' / 'report_assets' / 'pdv_reference_check.json'
CANDIDATES = {
    'fda_pre_2016': {'fat': 65, 'carbohydrate': 300, 'protein': 50},
    'fda_2016': {'fat': 78, 'carbohydrate': 275, 'protein': 50},
}


def predicted(frame, dv):
    return (9 * dv['fat'] / 100 * frame['total_fat_pdv']
            + 4 * dv['carbohydrate'] / 100 * frame['carbohydrates_pdv']
            + 4 * dv['protein'] / 100 * frame['protein_pdv'])


def error_stats(frame, prediction):
    rel = (prediction - frame['calories']).abs() / frame['calories']
    return {
        'median_abs_pct_error': float(rel.median() * 100),
        'share_within_10pct': float((rel <= 0.10).mean()),
        'share_within_20pct': float((rel <= 0.20).mean()),
    }


def main():
    cols = ['calories', 'total_fat_pdv', 'carbohydrates_pdv', 'protein_pdv',
            'saturated_fat_pdv', 'sugar_pdv', 'sodium_pdv']
    raw = pd.read_csv(RECIPES, usecols=cols)
    frame = raw.dropna()
    frame = frame[(frame['calories'].between(50, 3000))
                  & (frame[['total_fat_pdv', 'carbohydrates_pdv', 'protein_pdv']] >= 0).all(axis=1)]

    x = frame[['total_fat_pdv', 'carbohydrates_pdv', 'protein_pdv']].to_numpy(float)
    y = frame['calories'].to_numpy(float)
    coef, *_ = np.linalg.lstsq(x, y, rcond=None)
    fit = x @ coef
    r2 = 1 - ((y - fit) ** 2).sum() / ((y - y.mean()) ** 2).sum()
    implied = {
        'fat_g': float(coef[0] * 100 / 9),
        'carbohydrate_g': float(coef[1] * 100 / 4),
        'protein_g': float(coef[2] * 100 / 4),
    }
    # Same fit on a random half to check stability.
    rng = np.random.default_rng(42)
    half = rng.random(len(frame)) < 0.5
    coef_half, *_ = np.linalg.lstsq(x[half], y[half], rcond=None)

    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'recipes_total': int(len(raw)),
        'recipes_used': int(len(frame)),
        'filter': 'calories 50-3000, non-negative fat/carb/protein PDV, no missing values',
        'fit': {
            'coefficients_kcal_per_pdv_point': {
                'fat': float(coef[0]), 'carbohydrate': float(coef[1]), 'protein': float(coef[2])},
            'implied_daily_values': implied,
            'implied_daily_values_random_half': {
                'fat_g': float(coef_half[0] * 100 / 9),
                'carbohydrate_g': float(coef_half[1] * 100 / 4),
                'protein_g': float(coef_half[2] * 100 / 4)},
            'r2': float(r2),
            **error_stats(frame, pd.Series(fit, index=frame.index)),
        },
        'candidates': {name: {'daily_values': dv, **error_stats(frame, predicted(frame, dv))}
                       for name, dv in CANDIDATES.items()},
        'pdv_quantiles': {c: {q: float(frame[c].quantile(q)) for q in (0.5, 0.9, 0.99)}
                          for c in cols[1:]},
    }
    OUTPUT.write_text(json.dumps(output, indent=2), encoding='utf-8')
    print(json.dumps(output, indent=2))


if __name__ == '__main__':
    main()
