"""How many recipes have %DV values that are not whole numbers (ch.61, bug #4).

The recipe page printed nutritionPdv as it is stored. RAW_recipes.csv has whole
numbers; the Kaggle rows of recipes_extended.csv hold grams / reference * 100
(build_extended_catalogue.py), so the page showed up to 17 digits and said the
column was published by Food.com. Reads the two processed catalogues only
(columns needed), no model. Usage (repo root):

    venv\\Scripts\\python -I ML/src/evaluation/pdv_display_check.py pdv_display_ch61.json
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))
from recommendation.kaggle_catalogue import PDV_REFERENCE  # noqa: E402

PROCESSED = PROJECT_ROOT / 'ML' / 'data' / 'processed'
PDV = list(PDV_REFERENCE)


def describe(frame):
    values = frame[PDV]
    fractional = values.notna() & (values != values.round())
    below_one = (values > 0) & (values < 1)
    texts = values.where(fractional).stack().dropna().map(repr)
    longest = texts.map(len).idxmax() if len(texts) else None
    return {
        'recipes': int(len(frame)),
        'recipes_with_fractional_pdv': int(fractional.any(axis=1).sum()),
        'values': int(values.notna().sum().sum()),
        'fractional_values': int(fractional.sum().sum()),
        'fractional_by_column': {c: int(fractional[c].sum()) for c in PDV},
        'recipes_with_value_between_0_and_1': int(below_one.any(axis=1).sum()),
        'values_between_0_and_1': int(below_one.sum().sum()),
        'longest_value': None if longest is None else {
            'recipe_id': int(frame.loc[longest[0], 'id']), 'column': longest[1],
            'text': texts[longest], 'characters': int(len(texts[longest])),
        },
    }


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    output = PROJECT_ROOT / 'Report' / 'report_assets' / Path(sys.argv[1]).name
    if output.exists():
        raise SystemExit(f'{output.name} already exists')

    raw = pd.read_csv(PROCESSED / 'recipes_processed.csv', usecols=['id', *PDV])
    gram_columns = [g for g, _ in PDV_REFERENCE.values()]
    ext = pd.read_csv(PROCESSED / 'recipes_extended.csv',
                      usecols=['id', 'calories_kcal', *PDV, *gram_columns])
    copies = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv', usecols=['kaggle_id'])['kaggle_id'])
    ext = ext[~ext['id'].isin(copies)].reset_index(drop=True)

    # Largest gap between the stored %DV and grams / reference * 100.
    gap = {
        pdv: float(np.nanmax(np.abs(ext[pdv] - ext[gram] / ref * 100)))
        for pdv, (gram, ref) in PDV_REFERENCE.items()
    }
    result = {
        'script': 'ML/src/evaluation/pdv_display_check.py',
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'scope': 'all recipes of both catalogues, Kaggle copies of RAW recipes (ch.51) removed; not a sample',
        'foodcom_raw': describe(raw),
        'foodcom_kaggle': {
            **describe(ext),
            'recipes_missing_a_gram_value': int(ext[['calories_kcal', *gram_columns]].isna().any(axis=1).sum()),
            'max_abs_gap_stored_vs_grams': gap,
            'references': {pdv: ref for pdv, (_, ref) in PDV_REFERENCE.items()},
        },
    }
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
