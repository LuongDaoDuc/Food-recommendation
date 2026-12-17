"""ch109a (measure only): where the 517,985 catalogue recipes drop out of the ch101f micronutrient estimates.

Whole catalogue, no sample: every recipe of the deduplicated catalogue (RAW + Kaggle without ch51 duplicates)
gets exactly one stage, the first that fails:
  1. no_lines            no ingredient lines in recipe_ingredient_lines.sqlite
  2. no_servings         servings missing or 0
  3. missing_foodcom     one of the nine Food.com nutrients missing (RAW: no gram enrichment row)
  4. build_error         the ch101f build raised on the recipe
  5. few_keys            fewer than MIN_KEYS (6) nutrients usable in the fit (a matched line lacks it in FDC)
  6. unmatched_lines     a line with an amount had no FDC match (split by how many such lines)
  7. off_tolerance       all lines matched, but a fitted Food.com nutrient stays > 15 % off
  8. trusted             shown on the recipe page; split again by how many of the 12 shown nutrients are known
A recipe with unmatched lines is not fitted for the trust test, so stage 6 hides whether it would also be off.
Reads recipe_micronutrients.sqlite (ch101f) and the processed CSVs with usecols only (no recipe text kept).

    venv\\Scripts\\python -I ML/src/evaluation/micronutrient_coverage_funnel.py <out.json>
"""
import collections
import json
import sqlite3
import sys
import time
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
COLS = ['calories_kcal', 'fat_g', 'saturated_fat_g', 'cholesterol_mg', 'sodium_mg', 'carbohydrate_g', 'fiber_g',
        'sugar_g', 'protein_g']
SHOWN = ['vitamin_a_ug_rae', 'vitamin_c_mg', 'vitamin_d_ug', 'vitamin_e_mg', 'vitamin_b6_mg', 'folate_ug_dfe',
         'vitamin_b12_ug', 'calcium_mg', 'iron_mg', 'magnesium_mg', 'zinc_mg', 'potassium_mg']
MIN_KEYS = 6


def ro(path):
    return sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)


def main(out_path):
    started = time.time()
    lines_db = ro(PROCESSED / 'recipe_ingredient_lines.sqlite')
    have_lines = {r[0] for r in lines_db.execute("SELECT id FROM lines WHERE lines != '[]'")}
    micro_db = ro(PROCESSED / 'recipe_micronutrients.sqlite')
    micros = {r[0]: r[1:] for r in micro_db.execute(
        'SELECT id, trusted, used_keys, unmatched_lines, method, ' + ', '.join(SHOWN) + ' FROM micros')}
    raw_nut = pd.read_csv(PROCESSED / 'recipe_enrichment.csv', usecols=['id', 'servings'] + COLS).set_index('id')
    dupes = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv', usecols=['kaggle_id'])['kaggle_id'])

    stage = {s: collections.Counter() for s in ('raw', 'kaggle')}
    missing_which = collections.Counter()
    unmatched_n = collections.Counter()
    known_n = collections.Counter()
    unknown_nutrient = collections.Counter()
    not_built = 0
    for source, path in (('raw', PROCESSED / 'recipes_processed.csv'), ('kaggle', PROCESSED / 'recipes_extended.csv')):
        cols = ['id'] if source == 'raw' else ['id', 'servings'] + COLS
        for chunk in pd.read_csv(path, usecols=cols, chunksize=50000):
            if source == 'raw':
                chunk = chunk.join(raw_nut, on='id', how='left')
            else:
                chunk = chunk[~chunk['id'].isin(dupes)]
            for r in chunk.itertuples(index=False):
                rid = int(r.id)
                if rid not in have_lines:
                    stage[source]['1_no_lines'] += 1
                    continue
                if not (r.servings == r.servings and r.servings > 0):
                    stage[source]['2_no_servings'] += 1
                    continue
                missing = [c for c in COLS if getattr(r, c) != getattr(r, c)]
                if missing:
                    stage[source]['3_missing_foodcom'] += 1
                    missing_which['all' if len(missing) == len(COLS) else ','.join(missing)] += 1
                    continue
                row = micros.get(rid)
                if row is None:
                    not_built += 1
                    stage[source]['x_eligible_not_in_sqlite'] += 1
                    continue
                trusted, used, unmatched, method, *values = row
                if method and str(method).startswith('error:'):
                    stage[source]['4_build_error'] += 1
                elif trusted:
                    k = sum(v is not None for v in values)
                    stage[source]['8_trusted'] += 1
                    known_n[k] += 1
                    for name, v in zip(SHOWN, values):
                        if v is None:
                            unknown_nutrient[name] += 1
                elif unmatched and unmatched > 0:
                    stage[source]['6_unmatched_lines'] += 1
                    unmatched_n[min(unmatched, 4)] += 1
                elif used < MIN_KEYS:
                    stage[source]['5_few_keys'] += 1
                else:
                    stage[source]['7_off_tolerance'] += 1
    total = collections.Counter()
    for c in stage.values():
        total.update(c)
    out = {
        'chapter': 'ch109a', 'role': 'whole catalogue, no sample (measurement only)',
        'catalogue': sum(total.values()),
        'stages': dict(sorted(total.items())),
        'stagesBySource': {s: dict(sorted(c.items())) for s, c in stage.items()},
        'missingFoodcomNutrients': dict(missing_which.most_common(15)),
        'unmatchedLinesPerRecipe': {('4+' if k == 4 else str(k)): v for k, v in sorted(unmatched_n.items())},
        'trustedKnownShownNutrients': {str(k): v for k, v in sorted(known_n.items(), reverse=True)},
        'trustedUnknownByNutrient': dict(unknown_nutrient.most_common()),
        'eligibleNotInSqlite': not_built,
        'seconds': round(time.time() - started),
        'notes': ['stage 6 recipes were not checked for tolerance (unmatched lines block trust first)',
                  'shown = 12 nutrients of the recipe page (sodium is fitted, not shown)'],
    }
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: out[k] for k in ('catalogue', 'stages', 'unmatchedLinesPerRecipe',
                                          'trustedKnownShownNutrients', 'trustedUnknownByNutrient', 'seconds')}))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(sys.argv[1])
