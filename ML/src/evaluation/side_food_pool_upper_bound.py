"""After ch112 (measurement only, the app is not changed): the pool of SR Legacy
foods that could serve as side foods, to measure an UPPER BOUND of what the
whole table would give over the 54 foods of side-foods.data.ts.

Step 1 of the plan the user confirmed (2026-12-16). The rules below were fixed
BEFORE any side food was chosen with this pool (step 2 is
Backend/scripts/side-food-upper-bound.ts on held-out seed 20270123):

  1. Category: one of the groups the user named (vegetables, fruit, dairy/egg,
     legumes, fish, nuts/seeds, drinks) = SR Legacy food categories
     1 Dairy and Egg Products, 9 Fruits and Fruit Juices, 11 Vegetables,
     12 Nut and Seed Products, 14 Beverages, 15 Finfish and Shellfish Products,
     16 Legumes and Legume Products.
  2. No brand: no word written in capitals (SR Legacy writes brands so, e.g.
     "LIPTON BRISK"), except USDA (also "USDA's"), NFS, UHT, NS.
  3. No infant food: infant, baby, toddler, formula.
  4. No oil, spread, fat: the word "oil" (not "in oil"), margarine, shortening,
     lard, spread, "<x> butter" / "butter," (not buttermilk).
  5. No powder, flour or concentrate: powder, flour, the word "meal", isolate,
     dehydrated, "dry mix", "mix, dry", undiluted, unprepared; in dairy/egg also
     dried / dry (dried milk, dried egg).
  6. No supplement or alcohol: supplement, "meal replacement", nutritional,
     "energy drink", alcoholic, wine, beer, liquor, liqueur, distilled, rum,
     vodka, whiskey, gin, sake.
  7. No spice or condiment: spice, seasoning, vinegar, extract, flavoring,
     gelatin, yeast, baking.
  8. Nothing raw that needs cooking: any raw fish or shellfish, raw legume,
     raw egg (tofu is not a raw legume: eaten as it is, like the app's tofu);
     raw vegetables or fruit named potato, yam, taro, cassava,
     eggplant, artichoke, beans, soybean, lima, pumpkin, acorn, butternut,
     hubbard, plantain, rhubarb, burdock, lotus, arrowhead, breadfruit,
     pokeberry, cardoon, fiddlehead.
  9. A published portion: the SR Legacy food_portion row with the lowest
     seq_num whose gram weight is 20-300 g (offered at 0.5/1/1.5/2 x, as the app).
 10. Calories, protein, fat and carbohydrate given.
 11. Duplicates: foods with the same values per 100 g for every nutrient used
     keep only the lowest fdc_id.

The 54 foods of the app are always added (with their own portions), so the
pool contains the current table and the bound can only be at least as good.
Two rules were corrected after the first count and before any measurement:
"USDA's" was read as a brand (lost apple, Greek yogurt, ...) and raw tofu as a raw legume.

Dietary flags are NOT set for pool foods: the held-out run has no dietary
filter or excluded ingredient, so every food is allowed there (a real table
would need the allergy flags checked by hand, step 3).

Run (repository root):
  venv\\Scripts\\python -I ML/src/evaluation/side_food_pool_upper_bound.py
Output: Report/report_assets/side_food_pool_ch113.json (counts per rule + pool)
"""
from __future__ import annotations

import csv
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SR = ROOT / 'ML/data/usda_fdc/raw/FoodData_Central_sr_legacy_food_csv_2018-04/FoodData_Central_sr_legacy_food_csv_2018-04'
CURRENT = ROOT / 'Report/report_assets/side_foods_ch112.json'
OUT = ROOT / 'Report/report_assets/side_food_pool_ch113.json'

sys.path.insert(0, str(ROOT / 'ML/src/preprocessing'))
from build_side_foods import MICRO, NUTRIENTS  # noqa: E402

CATEGORIES = {'1', '9', '11', '12', '14', '15', '16'}
CAPS_OK = {'USDA', 'NFS', 'UHT', 'NS'}
RULES: list[tuple[str, re.Pattern]] = [
    ('infant', re.compile(r'\b(infant|baby|toddler|formula)\b', re.I)),
    ('oil_spread', re.compile(r'(?<!\bin )\boil\b|\bmargarine\b|\bshortening\b|\blard\b|\bspread\b|\b\w+ butter\b|\bbutter,', re.I)),
    ('powder_flour_concentrate', re.compile(r'\bpowder|\bflour\b|\bmeal\b|\bisolate\b|\bdehydrated\b|\bdry mix\b|\bmix, dry\b|\bundiluted\b|\bunprepared\b', re.I)),
    ('supplement_alcohol', re.compile(r'\bsupplement|\bmeal replacement\b|\bnutritional\b|\benergy drink|\balcoholic\b|\bwine\b|\bbeer\b|\bliquor\b|\bliqueur\b|\bdistilled\b|\brum\b|\bvodka\b|\bwhiskey\b|\bgin\b|\bsake\b', re.I)),
    ('spice_condiment', re.compile(r'\bspice|\bseasoning|\bvinegar\b|\bextract\b|\bflavoring\b|\bgelatin\b|\byeast\b|\bbaking\b', re.I)),
]
MUST_COOK = re.compile(r'\b(potato|potatoes|yam|yams|taro|cassava|eggplant|artichokes?|beans?|soybeans?|lima|pumpkin|acorn|butternut|hubbard|plantains?|rhubarb|burdock|lotus|arrowhead|breadfruit|pokeberry|cardoon|fiddlehead)', re.I)
RAW = re.compile(r'\braw\b', re.I)
CAPS = re.compile(r"\b[A-Z][A-Z'&\-]{2,}\b")


def read(name: str):
    with open(SR / name, encoding='utf-8', newline='') as handle:
        yield from csv.DictReader(handle)


def rejected_by(row: dict) -> str | None:
    d, cat = row['description'], row['food_category_id']
    if cat not in CATEGORIES:
        return 'category'
    if any(w.rstrip("'S").rstrip("'") not in CAPS_OK for w in CAPS.findall(d)):
        return 'brand'
    for name, pattern in RULES:
        if pattern.search(d):
            return name
    if cat == '1' and re.search(r'\bdried\b|\bdry\b', d, re.I):
        return 'powder_flour_concentrate'
    if RAW.search(d):
        if (cat in {'15', '16'} and not re.search(r'\btofu\b', d, re.I)) or (cat == '1' and re.match(r'egg', d, re.I)) or MUST_COOK.search(d):
            return 'raw_needs_cooking'
    return None


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    foods = list(read('food.csv'))
    counts: dict[str, int] = {}
    kept = {}
    for row in foods:
        reason = rejected_by(row)
        if reason:
            counts[reason] = counts.get(reason, 0) + 1
        else:
            kept[row['fdc_id']] = row
    units = {row['id']: row['name'] for row in read('measure_unit.csv')}
    portion: dict[str, tuple[int, float, str]] = {}
    for row in read('food_portion.csv'):
        if row['fdc_id'] not in kept:
            continue
        grams = float(row['gram_weight'])
        if not 20 <= grams <= 300:
            continue
        seq = int(row['seq_num'] or 999)
        if row['fdc_id'] not in portion or seq < portion[row['fdc_id']][0]:
            unit = row['modifier'] or units.get(row['measure_unit_id'], '')
            amount = row['amount'][:-2] if row['amount'].endswith('.0') else row['amount']
            label = f"{amount} {unit} {row['portion_description']}".replace('  ', ' ').strip()
            portion[row['fdc_id']] = (seq, grams, label)
    ids = {v: k for k, v in NUTRIENTS.items()}
    per100: dict[str, dict[str, float]] = {}
    for row in read('food_nutrient.csv'):
        if row['fdc_id'] in kept and int(row['nutrient_id']) in ids:
            per100.setdefault(row['fdc_id'], {})[ids[int(row['nutrient_id'])]] = float(row['amount'])

    pool = []
    seen: dict[tuple, str] = {}
    for fdc_id in sorted(kept, key=int):
        if fdc_id not in portion:
            counts['no_portion_20_300g'] = counts.get('no_portion_20_300g', 0) + 1
            continue
        values = per100.get(fdc_id, {})
        if any(k not in values for k in ('calories', 'proteinG', 'fatG', 'carbohydrateG')):
            counts['no_energy_or_macros'] = counts.get('no_energy_or_macros', 0) + 1
            continue
        signature = tuple(round(values.get(k, -1), 3) for k in NUTRIENTS)
        if signature in seen:
            counts['duplicate'] = counts.get('duplicate', 0) + 1
            continue
        seen[signature] = fdc_id
        _, grams, label = portion[fdc_id]
        scaled = {k: (round(values[k] * grams / 100, 3) if k in values else None) for k in NUTRIENTS}
        pool.append({
            'key': f'fdc{fdc_id}', 'name': kept[fdc_id]['description'], 'fdcId': int(fdc_id),
            'description': kept[fdc_id]['description'], 'portion': label, 'usdaPortion': label,
            'grams': grams, 'kind': kept[fdc_id]['food_category_id'],
            'nutrition': {k: scaled[k] for k in NUTRIENTS if k not in MICRO},
            'micronutrients': {k: scaled[k] for k in MICRO},
        })
    by_rule = len(pool)
    current = json.loads(CURRENT.read_text(encoding='utf-8'))['table']
    pool_ids = {f['fdcId'] for f in pool}
    current_in_rule = [f['key'] for f in current if f['fdcId'] in pool_ids]
    # the app's own 54 foods (own portions) replace the rule's version of the same fdc_id
    current_ids = {f['fdcId'] for f in current}
    pool = [f for f in pool if f['fdcId'] not in current_ids] + [
        {k: f[k] for k in ('key', 'name', 'fdcId', 'description', 'portion', 'usdaPortion', 'grams', 'kind', 'nutrition', 'micronutrients')}
        for f in current
    ]
    by_category: dict[str, int] = {}
    for f in pool:
        by_category[f['kind']] = by_category.get(f['kind'], 0) + 1
    vitamin_d = sum(1 for f in pool if (f['micronutrients']['vitaminD'] or 0) > 0)
    OUT.write_text(json.dumps({
        'source': 'USDA FoodData Central SR Legacy 2018-04 (CC0)',
        'rules': 'docstring of ML/src/evaluation/side_food_pool_upper_bound.py (fixed before measuring)',
        'srLegacyFoods': len(foods),
        'rejected': dict(sorted(counts.items(), key=lambda kv: -kv[1])),
        'poolByRule': by_rule,
        'appFoodsPassingRule': len(current_in_rule),
        'appFoodsNotPassingRule': sorted(f['key'] for f in current if f['fdcId'] not in pool_ids),
        'pool': len(pool),
        'poolByCategory': by_category,
        'poolWithVitaminD': vitamin_d,
        'appFoodsWithVitaminD': sum(1 for f in current if (f['micronutrients']['vitaminD'] or 0) > 0),
        'table': pool,
    }, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(json.dumps({k: v for k, v in json.loads(OUT.read_text(encoding='utf-8')).items() if k != 'table'}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
