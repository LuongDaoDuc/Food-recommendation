"""ch113, option (a) chosen by the user (2026-12-16): a larger side-food table
picked from the SR Legacy pool by a FIXED rule (measurement first; the app is
not changed by this script).

Rules, fixed before anything below was measured on held-out seed 20270124:

  filter  side_food_pool_ch113.json -> side_food_pool_ch113a.json:
          the ch113 pool minus
            - sugary foods: "sweetened" (not "unsweetened"), chocolate, cocoa,
              syrup, nectar, cocktail, drink, soda, carbonated, lemonade, punch;
            - evaporated or condensed milk (not eaten as a side as it is);
            - raw mushrooms other than white, brown/crimini, portabella,
              button, enoki (morel, maitake, ... are eaten cooked).
          The 54 app foods are always kept.
  select  side_food_upper_bound_ch113a_dev.json (seed 20270123, already used,
          serves as DEV here) -> side_food_table_ch113a.json:
          the 54 app foods + every filtered pool food chosen on >= 2 days on
          the dev seed, minus 4 foods left out by hand (EXCLUDED_BY_HAND: not
          eaten as a side as it is). Dietary flags and the words an excluded ingredient is
          matched against are set by hand in FLAGS (Claude, not a dietitian:
          strict when unsure).

Run (repository root):
  venv\\Scripts\\python -I ML/src/evaluation/side_food_table_a.py filter
  venv\\Scripts\\python -I ML/src/evaluation/side_food_table_a.py select
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
ASSETS = ROOT / 'Report/report_assets'
APP = ASSETS / 'side_foods_ch112.json'
POOL = ASSETS / 'side_food_pool_ch113.json'
POOL_A = ASSETS / 'side_food_pool_ch113a.json'
DEV = ASSETS / 'side_food_upper_bound_ch113a_dev.json'
TABLE_A = ASSETS / 'side_food_table_ch113a.json'
MIN_DEV_DAYS = 2

SUGARY = re.compile(r'(?<!un)sweetened\b|\bchocolate\b|\bcocoa\b|\bsyrup\b|\bnectar\b|\bcocktail\b|\bdrink\b|\bsoda\b|\bcarbonated\b|\blemonade\b|\bpunch\b', re.I)
MILK = re.compile(r'\bevaporated\b|\bcondensed\b', re.I)
MUSHROOM = re.compile(r'mushroom|morel|maitake|chanterelle|shiitake|oyster|enoki|jew\'s ear|straw', re.I)
RAW_OK_MUSHROOM = re.compile(r'\bwhite\b|\bbrown\b|crimini|portabella|button|enoki', re.I)


def rejected_a(desc: str) -> str | None:
    if SUGARY.search(desc):
        return 'sugary'
    if MILK.search(desc):
        return 'evaporated_condensed'
    if re.search(r'\braw\b', desc, re.I) and MUSHROOM.search(desc) and not RAW_OK_MUSHROOM.search(desc):
        return 'raw_mushroom_to_cook'
    return None


def filter_pool() -> None:
    pool = json.loads(POOL.read_text(encoding='utf-8'))
    app_ids = {f['fdcId'] for f in json.loads(APP.read_text(encoding='utf-8'))['table']}
    counts: dict[str, int] = {}
    kept = []
    for food in pool['table']:
        reason = None if food['fdcId'] in app_ids else rejected_a(food['description'])
        if reason:
            counts[reason] = counts.get(reason, 0) + 1
        else:
            kept.append(food)
    POOL_A.write_text(json.dumps({
        'source': pool['source'], 'rules': 'filter in ML/src/evaluation/side_food_table_a.py',
        'from': len(pool['table']), 'rejected': counts, 'pool': len(kept), 'table': kept,
    }, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f"{len(pool['table'])} -> {len(kept)}; rejected {counts}")


VEGAN = {'vegetarian': True, 'vegan': True, 'dairy_free': True, 'nut_free': True, 'gluten_free': True}
DAIRY = {**VEGAN, 'vegan': False, 'dairy_free': False}
NUT = {**VEGAN, 'nut_free': False}
EGG = {**VEGAN, 'vegan': False}
FISH = {**VEGAN, 'vegetarian': False, 'vegan': False}
# Left out by hand after `select` listed the foods (not eaten as a side as it is; Claude's call):
EXCLUDED_BY_HAND = {
    168583: 'wasabi root, 1 cup raw',
    174268: 'meat extender (an ingredient)',
    170460: 'tomato puree (an ingredient)',
    169074: 'tomato sauce (an ingredient)',
}
MILK_WORDS = ['milk', 'dairy', 'lactose']
F = ['fish', 'seafood', 'meat']
S = ['salmon', *F]
SPINACH = ['spinach', 'leafy green']
TURNIP = ['turnip', 'turnip greens', 'leafy green']
# fdcId -> (English name, flags, words); set by hand after `select` listed the foods
# (Claude, not a dietitian; strict when unsure).
FLAGS: dict[int, tuple[str, dict, list[str]]] = {
    170469: ('Turnip greens, cooked', VEGAN, TURNIP),
    168463: ('Spinach, cooked', VEGAN, SPINACH),
    173704: ('Swordfish, cooked', FISH, ['swordfish', *F]),
    173765: ('Soy milk, enhanced', VEGAN, ['soy', 'soya', 'soybean', 'soymilk', 'soy milk']),
    169245: ('Lambsquarters, cooked', VEGAN, ['lambsquarters', 'leafy green']),
    169377: ('Grilled portabella mushrooms (UV light)', VEGAN, ['mushroom', 'portabella', 'portobello', 'fungi']),
    173693: ('Canned sockeye salmon', FISH, S),
    169996: ('Collard greens, cooked', VEGAN, ['collard', 'collards', 'leafy green']),
    175148: ('Sturgeon, cooked', FISH, ['sturgeon', *F]),
    167794: ('Orange juice, calcium and vitamins A, D, E added', VEGAN, ['orange', 'orange juice', 'juice', 'citrus']),
    169376: ('White mushrooms (UV light)', VEGAN, ['mushroom', 'fungi']),
    170143: ('Portabella mushrooms (UV light)', VEGAN, ['mushroom', 'portabella', 'portobello', 'fungi']),
    170062: ('Turnip greens and turnips, cooked', VEGAN, TURNIP),
    173719: ('Coho salmon, cooked', FISH, S),
    173692: ('Sockeye salmon, cooked', FISH, S),
    169288: ('Frozen spinach, cooked', VEGAN, SPINACH),
    170466: ('Fresh turnip greens, cooked', VEGAN, TURNIP),
    170123: ('Canned spinach, no salt added', VEGAN, SPINACH),
    175174: ('Canned sockeye salmon with bones', FISH, S),
    175117: ('Atlantic herring, cooked', FISH, ['herring', *F]),
    173723: ('Canned sockeye salmon, skinless and boneless', FISH, S),
    168438: ('Mustard spinach (tendergreen)', VEGAN, ['mustard', 'mustard greens', 'spinach', 'leafy green']),
    175168: ('Atlantic salmon, cooked', FISH, S),
    168119: ('Canned turnip greens, no salt added', VEGAN, TURNIP),
    175135: ('Canned chum salmon with bones', FISH, S),
    169296: ('Baked butternut squash', VEGAN, ['squash', 'butternut', 'pumpkin']),
    172001: ('Pink salmon, cooked', FISH, S),
    173720: ('Conch, cooked', FISH, ['conch', 'mollusk', 'mollusc', 'shellfish', 'seafood', 'meat']),
    170407: ('Fresh collard greens, cooked', VEGAN, ['collard', 'collards', 'leafy green']),
    173724: ('Canned pink salmon, skinless and boneless', FISH, S),
    173690: ('Canned pink salmon with bones', FISH, S),
    169868: ('Skim milk, calcium added', DAIRY, ['skim milk', *MILK_WORDS]),
    170512: ('Canned peas and carrots, no salt added', VEGAN, ['pea', 'peas', 'carrot', 'legume']),
    168117: ('Cranberry juice, unsweetened', VEGAN, ['cranberry', 'juice', 'berry']),
    170405: ('Garland chrysanthemum, cooked', VEGAN, ['chrysanthemum', 'leafy green']),
    175209: ('Catjang cowpeas, cooked', VEGAN, ['cowpea', 'bean', 'pea', 'legume']),
    170875: ('Low-sodium milk', DAIRY, MILK_WORDS),
    172448: ('Firm tofu (calcium and nigari)', VEGAN, ['tofu', 'soy', 'soybean', 'soya']),
    170401: ('Swiss chard, cooked', VEGAN, ['chard', 'swiss chard', 'leafy green']),
    169202: ('Amaranth leaves, cooked', VEGAN, ['amaranth', 'leafy green']),
    170872: ('Milk, 1 %, vitamin D added', DAIRY, MILK_WORDS),
    175131: ('Pacific rockfish, cooked', FISH, ['rockfish', *F]),
}


def select() -> None:
    dev = json.loads(DEV.read_text(encoding='utf-8'))
    days = dev['pool']['foodDays']
    pool = {f['key']: f for f in json.loads(POOL_A.read_text(encoding='utf-8'))['table']}
    app = json.loads(APP.read_text(encoding='utf-8'))['table']
    app_keys = {f['key'] for f in app}
    new = [pool[k] for k, n in sorted(days.items(), key=lambda kv: -kv[1])
           if n >= MIN_DEV_DAYS and k not in app_keys and pool[k]['fdcId'] not in EXCLUDED_BY_HAND]
    missing = [f for f in new if f['fdcId'] not in FLAGS]
    if missing:
        for f in missing:
            print(f"{f['fdcId']}\t{days[f['key']]}\t{f['kind']}\t{f['description']}\t{f['portion']}")
        raise SystemExit(f'{len(missing)} foods need FLAGS set by hand')
    table = list(app)
    for f in new:
        name, flags, words = FLAGS[f['fdcId']]
        table.append({**f, 'name': name, 'dietary': flags, 'words': words, 'devDays': days[f['key']]})
    TABLE_A.write_text(json.dumps({
        'source': 'USDA FoodData Central SR Legacy 2018-04 (CC0)',
        'rule': f'54 app foods + filtered pool foods chosen on >= {MIN_DEV_DAYS} days on dev seed 20270123',
        'excludedByHand': {str(k): v for k, v in EXCLUDED_BY_HAND.items()},
        'app': len(app), 'added': len(new), 'foods': len(table), 'table': table,
    }, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{len(app)} + {len(new)} = {len(table)} foods -> {TABLE_A.name}')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    {'filter': filter_pool, 'select': select}[sys.argv[1]]()
