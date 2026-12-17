"""Trial (ch101): estimate a recipe's nutrients from its ingredient lines with USDA FoodData Central.

Food.com publishes no vitamins or minerals other than sodium, so the 13 micronutrients of ch100 can
only come from the ingredients. Before using such estimates anywhere, this trial measures on a
random sample how well the same method reproduces what Food.com does publish per serving:
energy, protein, fat and sodium.

Steps for every ingredient line:
  1. ingredient-parser-nlp (MIT, strangetom/ingredient-parser) splits the line into amount, unit,
     size and name, and links the first name to one FDC food (its own matcher, which prefers
     Foundation, then SR Legacy, then FNDDS). An "or" line keeps the first choice.
  2. The amount becomes grams: mass units directly; volume units with the food's own density,
     taken from its FDC portion table (grams of a cup/tbsp/tsp/fl oz portion); counts ("2 eggs",
     "3 cloves garlic", "1 stick butter") with an FDC portion of that word, or of the size
     ("large onion"), or for a bare count the first of medium/large/whole/each/small. A count of
     a package with its own weight ("1 (8 ounce) package") uses that weight. A range uses its
     midpoint. Nothing else is guessed: a line that cannot be turned into grams stays unconverted.
     pinch = 1/16 tsp and dash = 1/8 tsp are kitchen conventions, not standards.
  3. Nutrients per 100 g of the FDC food are scaled by those grams and summed; the recipe total
     is divided by the servings Food.com gives.
A nutrient missing from a matched FDC food makes that nutrient unknown for the recipe (no zero).
Energy: Energy (1008), else Atwater specific (2048), else Atwater general (2047).

Data (CC0, ML/data/usda_fdc/README.md): SR Legacy 2018-04, Foundation 2026-04-30, FNDDS 2024-10-31.
Population: catalogue recipes (RAW + Kaggle without the duplicates of ch51) that have Food.com
grams of the four nutrients, a number of servings and ingredient lines.

FDC_MATCH=sr_fndds (default, chosen on the dev sample): the matcher sees SR Legacy + FNDDS only, because
Foundation foods have few portions (116 of 469) and few micronutrients; FDC_MATCH=all keeps Foundation.

Run with a separate venv that has ingredient-parser-nlp and pandas (not ./venv):
    <venv>\\Scripts\\python -I ML/src/evaluation/usda_estimate_trial.py <seed> <n> <out.json> <lines.json> <dev|holdout>
"""
import dataclasses
import json
import math
import os
import re
import sqlite3
import sys
import time
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
PROCESSED = ROOT / 'ML' / 'data' / 'processed'
FDC_DIR = ROOT / 'ML' / 'data' / 'usda_fdc' / 'raw'
FDC_RELEASES = {
    'sr_legacy_food': 'FoodData_Central_sr_legacy_food_csv_2018-04',
    'foundation_food': 'FoodData_Central_foundation_food_csv_2026-04-30',
    'survey_fndds_food': 'FoodData_Central_survey_food_csv_2024-10-31',
}

# Nutrients: key -> (FDC nutrient ids in order of preference, FNDDS legacy number, unit).
NUTRIENTS = {
    'energy_kcal': ([1008, 2048, 2047], 208),
    'protein_g': ([1003], 203),
    'fat_g': ([1004], 204),
    'sodium_mg': ([1093], 307),
    'vitamin_a_ug_rae': ([1106], 320),
    'vitamin_c_mg': ([1162], 401),
    'vitamin_d_ug': ([1114], 328),
    'vitamin_e_mg': ([1109], 323),
    'vitamin_b6_mg': ([1175], 415),
    'folate_ug_dfe': ([1190], 435),
    'vitamin_b12_ug': ([1178], 418),
    'calcium_mg': ([1087], 301),
    'iron_mg': ([1089], 303),
    'magnesium_mg': ([1090], 304),
    'zinc_mg': ([1095], 309),
    'potassium_mg': ([1092], 306),
    # ch101 hướng 1: the other five nutrients Food.com publishes in grams (used by usda_fit_trial.py)
    'carbohydrate_g': ([1005], 205),
    'saturated_fat_g': ([1258], 606),
    'cholesterol_mg': ([1253], 601),
    'fiber_g': ([1079], 291),
    'sugar_g': ([2000], 269),
}
MICRO = ['sodium_mg', 'vitamin_a_ug_rae', 'vitamin_c_mg', 'vitamin_d_ug', 'vitamin_e_mg', 'vitamin_b6_mg',
         'folate_ug_dfe', 'vitamin_b12_ug', 'calcium_mg', 'iron_mg', 'magnesium_mg', 'zinc_mg', 'potassium_mg']
COMPARED = {'energy_kcal': 'calories_kcal', 'protein_g': 'protein_g', 'fat_g': 'fat_g', 'sodium_mg': 'sodium_mg'}

MASS_G = {'pound': 453.59237, 'ounce': 28.349523125, 'gram': 1.0, 'kilogram': 1000.0, 'milligram': 0.001}
VOLUME_ML = {
    'cup': 236.5882365, 'tablespoon': 14.78676478, 'teaspoon': 4.928921594, 'fluid_ounce': 29.57352956,
    'milliliter': 1.0, 'liter': 1000.0, 'deciliter': 100.0, 'centiliter': 10.0, 'pint': 473.176473,
    'quart': 946.352946, 'gallon': 3785.411784,
    # conventions, not standards
    'pinch': 4.928921594 / 16, 'dash': 4.928921594 / 8,
}
PORTION_VOLUME = [  # how a volume portion is written in FDC portion tables
    ('fluid_ounce', re.compile(r'\bfl\.? ?oz\b|\bfluid ounces?\b')),
    ('cup', re.compile(r'\bcups?\b')),
    ('tablespoon', re.compile(r'\btbsps?\b|\btablespoons?\b')),
    ('teaspoon', re.compile(r'\btsps?\b|\bteaspoons?\b')),
]
NOT_COUNT = re.compile(r'\b(cups?|tbsps?|tablespoons?|tsps?|teaspoons?|fl|oz|ounces?|lbs?|pounds?|g|grams?|'
                       r'serving|nlea|quantity not specified|guideline)\b')
BARE_COUNT_WORDS = ['medium', 'large', 'whole', 'each', 'small']
# ch102 (FDC_PORTIONS=ch102): FNDDS names the usual size "1 regular"; foods without portions borrow those of a
# food with the same description (Foundation "Celery, raw" -> SR Legacy); the other words of the name are tried
# after the last one ("3 egg yolks" -> FNDDS "1 egg"). Off = the ch101 rules.
PORTIONS_CH102 = os.environ.get('FDC_PORTIONS', '') == 'ch102'
SIZE_WORDS = ('small', 'medium', 'large', 'extra large', 'jumbo')
NUMBER = re.compile(r'^\s*(\d+(?:\.\d+)?)(?:\s*/\s*(\d+))?')


def singular(word):
    word = word.lower().strip()
    if word in ('leaves',):
        return 'leaf'
    if word.endswith('es') and word[:-2].endswith(('ch', 'sh', 'ss')):
        return word[:-2]
    if word.endswith('s') and len(word) > 3:
        return word[:-1]
    return word


def portion_amount(row):
    if isinstance(row.amount, (int, float)) and not math.isnan(row.amount) and row.amount > 0:
        return float(row.amount)
    m = NUMBER.match(str(row.portion_description or ''))
    if m:
        return float(m.group(1)) / (float(m.group(2)) if m.group(2) else 1.0)
    return 1.0


class Fdc:
    """Nutrients per 100 g and portions of the FDC foods the parser can return."""

    def __init__(self):
        frames, portions, units = [], [], {}
        for data_type, folder in FDC_RELEASES.items():
            base = next((FDC_DIR / folder).rglob('food.csv')).parent
            foods = pd.read_csv(base / 'food.csv')
            foods = foods[foods['data_type'] == data_type]
            nut = pd.read_csv(base / 'food_nutrient.csv', usecols=['fdc_id', 'nutrient_id', 'amount'])
            nut = nut[nut['fdc_id'].isin(foods['fdc_id'])]
            if data_type == 'survey_fndds_food':  # FNDDS files carry the legacy nutrient numbers
                nut = nut.assign(nutrient_id=nut['nutrient_id'].map(
                    {legacy: ids[0] for ids, legacy in NUTRIENTS.values()}))
            frames.append(nut.dropna(subset=['nutrient_id', 'amount']))
            por = pd.read_csv(base / 'food_portion.csv')
            por = por[por['fdc_id'].isin(foods['fdc_id'])].copy()
            if (base / 'measure_unit.csv').exists():
                units.update(pd.read_csv(base / 'measure_unit.csv').set_index('id')['name'].to_dict())
            portions.append(por)
            self.descriptions = getattr(self, 'descriptions', {}) | dict(zip(foods['fdc_id'], foods['description']))
            self.types = getattr(self, 'types', {}) | dict.fromkeys(foods['fdc_id'], data_type)
            if data_type == 'sr_legacy_food':  # food group, for cooking losses (usda_retention.py)
                self.groups = dict(zip(foods['fdc_id'], foods['food_category_id']))
        nut = pd.concat(frames)
        self.per100 = {}
        for (fdc_id, nid), amount in nut.groupby(['fdc_id', 'nutrient_id'])['amount'].first().items():
            self.per100.setdefault(int(fdc_id), {})[int(nid)] = float(amount)
        por = pd.concat(portions)
        self.portions = {}
        for row in por.sort_values(['fdc_id', 'seq_num', 'id'], na_position='last').itertuples(index=False):
            if not (row.gram_weight and row.gram_weight > 0):
                continue
            unit = units.get(row.measure_unit_id, '')
            unit = '' if unit in ('undetermined', 'RACC') else unit
            text = ' '.join(str(x) for x in (unit, row.modifier, row.portion_description)
                            if isinstance(x, str) and x.strip()).lower()
            self.portions.setdefault(int(row.fdc_id), []).append((text, portion_amount(row), float(row.gram_weight)))
        if PORTIONS_CH102:  # ch102: a food without portions borrows those of a food with the same description
            donors = {}
            for fdc_id, rows in self.portions.items():
                key = self.descriptions.get(fdc_id, '').lower()
                if key and (key not in donors or self.types.get(fdc_id) == 'sr_legacy_food'):
                    donors[key] = rows
            self.borrowed = 0
            for fdc_id, description in self.descriptions.items():
                if not self.portions.get(fdc_id) and description.lower() in donors:
                    self.portions[fdc_id] = donors[description.lower()]
                    self.borrowed += 1

    def table_food(self, name):
        """FDC food of usda_name_table.TABLE for a parsed name (exact, or with/without a final s)."""
        if not hasattr(self, '_table'):
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            import usda_name_table as names
            TABLE, _ = names.table_for(int(os.environ.get('FDC_TABLE', '1')))  # >= 2: ch109c batches
            by_desc = {d: i for i, d in self.descriptions.items()
                       if self.types[i] in ('sr_legacy_food', 'survey_fndds_food')}
            missing = sorted(set(TABLE.values()) - set(by_desc))
            assert not missing, missing
            self._table = {k: by_desc[v] for k, v in TABLE.items()}
        key = ' '.join(str(name).lower().split())
        for variant in (key, key + 's', key[:-1] if key.endswith('s') else None):
            if variant in self._table:
                fdc_id = self._table[variant]
                return SimpleNamespace(fdc_id=int(fdc_id), text=self.descriptions[fdc_id],
                                       data_type=self.types[fdc_id], confidence=1.0, name_index=0, table=True)
        return None

    def _fill_map(self):
        """SR Legacy fdc_id -> FNDDS fdc_id of a FNDDS food made of that one SR food, uncooked (ch101d).

        FNDDS gives all its nutrients for every food; SR Legacy leaves some empty (vitamin D, E...).
        Only used for a nutrient the SR food does not have (FDC_FILL=1).
        """
        if not hasattr(self, '_fill'):
            sr_dir = next((FDC_DIR / FDC_RELEASES['sr_legacy_food']).rglob('sr_legacy_food.csv')).parent
            ndb = pd.read_csv(sr_dir / 'sr_legacy_food.csv')
            by_ndb = dict(zip(ndb['NDB_number'], ndb['fdc_id']))
            fn_dir = next((FDC_DIR / FDC_RELEASES['survey_fndds_food']).rglob('input_food.csv')).parent
            inp = pd.read_csv(fn_dir / 'input_food.csv', usecols=['fdc_id', 'sr_code', 'retention_code'])
            sizes = inp.groupby('fdc_id').size()
            single = inp[inp['fdc_id'].isin(sizes[sizes == 1].index) & (inp['retention_code'] == 0)]
            self._fill = {}
            for row in single.sort_values('fdc_id').itertuples(index=False):
                sr = by_ndb.get(row.sr_code)
                if sr is not None and int(sr) not in self._fill:
                    self._fill[int(sr)] = int(row.fdc_id)
            self.filled = {}
        return self._fill

    def nutrient(self, fdc_id, key):
        values = self.per100.get(fdc_id, {})
        for nid in NUTRIENTS[key][0]:
            if nid in values:
                return values[nid]
        if os.environ.get('FDC_FILL', '0') == '1':
            twin = self._fill_map().get(fdc_id)
            if twin is not None:
                for nid in NUTRIENTS[key][0]:
                    if nid in self.per100.get(twin, {}):
                        self.filled[key] = self.filled.get(key, 0) + 1
                        return self.per100[twin][nid]
        return None

    def ml_density(self, fdc_id):
        """Grams per millilitre from the first volume portion (cup before tbsp before tsp).

        The unit of a portion is the volume word written first: "cup (8 fl oz)" is a cup.
        """
        found = {}
        for text, amount, grams in self.portions.get(fdc_id, []):
            hits = [(m.start(), unit) for unit, pattern in PORTION_VOLUME for m in [pattern.search(text)] if m]
            if hits:
                unit = min(hits)[1]
                if unit not in found:
                    found[unit] = (grams / (amount * VOLUME_ML[unit]), text)
        for unit in ('cup', 'tablespoon', 'teaspoon', 'fluid_ounce'):
            if unit in found:
                return found[unit]
        return None

    def count_grams(self, fdc_id, words):
        """Grams of one item from the first portion that names one of the words (in order)."""
        portions = [p for p in self.portions.get(fdc_id, []) if not NOT_COUNT.search(p[0])]
        for word in words:
            pattern = re.compile(r'\b' + re.escape(word) + r'(e?s)?\b')
            for text, amount, grams in portions:
                if pattern.search(text):
                    return grams / amount, text
        return None


def known_enough(missing, total):
    """A recipe's nutrient is known when lines without it weigh at most FDC_MISSING_MAX of the converted
    grams (ch101d; default 0 = every line must have it, as ch101-ch101c). Those lines then count as 0."""
    limit = float(os.environ.get('FDC_MISSING_MAX', '0'))
    return missing <= limit * total if limit > 0 else missing == 0


_IGNORE = None


def ignored(parsed):
    """ch109c (FDC_TABLE=2): the first name is a non-food or a drop-sized colour/flavour (usda_name_table.IGNORE)."""
    if int(os.environ.get('FDC_TABLE', '0')) < 2 or not parsed.name:
        return False
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    global _IGNORE
    if _IGNORE is None:
        from usda_name_table import table_for
        _IGNORE = table_for(int(os.environ['FDC_TABLE']))[1]
    IGNORE = _IGNORE
    key = ' '.join(str(parsed.name[0].text).lower().split())
    return key in IGNORE or key + 's' in IGNORE or (key.endswith('s') and key[:-1] in IGNORE)


def first_food(parsed, fdc):
    """FDC food of the first name: the hand table (FDC_TABLE=1 ch101c, 2 = + ch109c batch) before the parser's match."""
    if int(os.environ.get('FDC_TABLE', '0')) >= 1 and parsed.name:
        hit = fdc.table_food(parsed.name[0].text)
        if hit:
            return hit
    return next((f for f in parsed.foundation_foods if f.name_index == 0), None)


def number(value):
    if value is None:
        return None
    if isinstance(value, (Fraction, int, float)):
        return float(value)
    try:
        return float(Fraction(str(value)))
    except (ValueError, ZeroDivisionError):
        return None


def amount_qty(amount):
    low, high = number(amount.quantity), number(amount.quantity_max)
    if low is None:
        return None
    return (low + high) / 2 if high is not None and high > low else low


def to_grams(fdc, fdc_id, parsed):
    """(grams, how) for one parsed line, or (None, reason)."""
    amounts = parsed.amount
    if not amounts:
        return None, 'no_amount'
    first = amounts[0]
    if hasattr(first, 'amounts'):  # "1 lb 4 oz"
        total = 0.0
        for part in first.amounts:
            qty, unit = amount_qty(part), str(part.unit)
            if qty is None or unit not in MASS_G:
                return None, 'composite_not_mass'
            total += qty * MASS_G[unit]
        return total, 'mass'
    qty = amount_qty(first)
    if qty is None:
        return None, 'no_quantity'
    unit = str(first.unit)
    # "1 (8 ounce) package": the second amount is the weight of one item. Only after a count: the
    # parser also marks "500 g fillets (4x125g)" and "2 tablespoons mix (from a 1.25 oz package)" (fixed
    # after the held-out sample was first seen: it had made 62.5 kg of chicken; see fixesAfterHoldoutSeen)
    for other in (amounts[1:] if unit not in MASS_G and unit not in VOLUME_ML else []):
        o_unit, o_qty = str(getattr(other, 'unit', '')), amount_qty(other) if hasattr(other, 'quantity') else None
        if getattr(other, 'SINGULAR', False) and o_qty is not None:
            if o_unit in MASS_G:
                return qty * o_qty * MASS_G[o_unit], 'package_mass'
            if o_unit in VOLUME_ML:
                density = fdc.ml_density(fdc_id)
                if density:
                    return qty * o_qty * VOLUME_ML[o_unit] * density[0], 'package_volume'
    if unit in MASS_G:
        return qty * MASS_G[unit], 'mass'
    if unit in VOLUME_ML:
        density = fdc.ml_density(fdc_id)
        if not density:
            return None, 'volume_no_density'
        return qty * VOLUME_ML[unit] * density[0], 'volume'
    size = parsed.size.text.lower() if parsed.size else ''
    # last word of the name: "2 lemons" -> lemon, "4 chicken breasts" -> breast
    head = singular(parsed.name[0].text.split()[-1]) if parsed.name and parsed.name[0].text.split() else ''
    if unit:
        words = [singular(unit)]
        if size in SIZE_WORDS:
            words = [size + ' ' + words[0]] + words
    else:
        words = ([size] if size in SIZE_WORDS else []) + BARE_COUNT_WORDS + ['fruit'] + ([head] if head else [])
        if PORTIONS_CH102:
            words = words[:len(words) - (1 if head else 0)] + ['regular'] + ([head] if head else [])
            if parsed.name:
                words += [singular(w) for w in reversed(parsed.name[0].text.split()[:-1]) if len(w) > 2]
    each = fdc.count_grams(fdc_id, words)
    if not each:
        return None, 'count_no_portion'
    return qty * each[0], 'count'


YIELD_NUMBER = re.compile(r'\s*(\d+(?:\.\d+)?)(?:\s+(\d+)/(\d+)|/(\d+))?(?:\s*(?:-|to)\s*(\d+(?:\.\d+)?))?')


def yield_units(text):
    """ch109: leading number of Food.com's yield text ("3 dozen" -> 3, "6-8" -> 7, "1 1/2 cups" -> 1.5).

    For recipes without a servings count, Food.com's nutrients are per unit of this number (servings_basis_check.py:
    86 % of sampled recipes, same as the servings control), and "dozen" is one unit, not twelve.
    """
    if not isinstance(text, str):
        return None
    m = YIELD_NUMBER.match(text)
    if not m:
        return None
    value = float(m.group(1))
    if m.group(2):
        value += float(m.group(2)) / float(m.group(3))
    elif m.group(4):
        value /= float(m.group(4))
    if m.group(5):
        value = (value + float(m.group(5))) / 2
    return value if value > 0 else None


def population(seed, n, compared=COMPARED):
    """FDC_SERVINGS=yield (ch109): the recipes WITHOUT servings whose yield text has a number, servings := that number."""
    lines_db = sqlite3.connect((PROCESSED / 'recipe_ingredient_lines.sqlite').resolve().as_uri() + '?mode=ro', uri=True)
    by_yield = os.environ.get('FDC_SERVINGS', '') == 'yield'
    cols = ['id'] + list(compared.values()) + ['servings'] + (['yield_text'] if by_yield else [])
    raw_ids = pd.read_csv(PROCESSED / 'recipes_processed.csv', usecols=['id'])['id']
    raw = pd.read_csv(PROCESSED / 'recipe_enrichment.csv', usecols=cols)
    raw = raw[raw['id'].isin(raw_ids)].assign(source='raw')
    dupes = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv', usecols=['kaggle_id'])['kaggle_id'])
    kag = pd.read_csv(PROCESSED / 'recipes_extended.csv', usecols=cols)
    kag = kag[~kag['id'].isin(dupes)].assign(source='kaggle')
    pop = pd.concat([raw, kag])
    if by_yield:
        pop = pop[pop['servings'].isna()].copy()
        pop['servings'] = pop['yield_text'].map(yield_units)
        pop = pop.drop(columns=['yield_text'])
    pop = pop.dropna(subset=[c for c in cols if c != 'yield_text'])
    pop = pop[pop['servings'] > 0]
    have_lines = {row[0] for row in lines_db.execute("SELECT id FROM lines WHERE lines != '[]'")}
    pop = pop[pop['id'].isin(have_lines)].sort_values('id').reset_index(drop=True)
    rng = np.random.default_rng(seed)
    picked = pop.iloc[np.sort(rng.choice(len(pop), size=n, replace=False))]
    names, steps = {}, {}
    for path in (PROCESSED / 'recipes_processed.csv', PROCESSED / 'recipes_extended.csv'):
        for chunk in pd.read_csv(path, usecols=['id', 'name', 'steps'], chunksize=100000):
            chunk = chunk[chunk['id'].isin(picked['id'])]
            names.update(zip(chunk['id'], chunk['name']))
            steps.update(zip(chunk['id'], chunk['steps']))
    recipes = []
    for r in picked.itertuples(index=False):
        lines, recovered = lines_db.execute('SELECT lines, recovered FROM lines WHERE id = ?', (int(r.id),)).fetchone()
        recipes.append({'id': int(r.id), 'source': r.source, 'name': names.get(r.id, ''), 'recovered': bool(recovered),
                        'steps': steps.get(r.id, ''),
                        'servings': float(r.servings), 'lines': json.loads(lines),
                        'foodcom': {k: float(getattr(r, v)) for k, v in compared.items()}})
    return len(pop), {'raw': int((pop['source'] == 'raw').sum()), 'kaggle': int((pop['source'] == 'kaggle').sum())}, recipes


def share(values, test):
    values = list(values)
    return round(sum(1 for v in values if test(v)) / len(values), 4) if values else None


def errors(recipes, key):
    """Relative error of estimate vs Food.com per serving, on recipes where both are known and Food.com > 0."""
    rel, absolute = [], []
    for r in recipes:
        est, ref = r['estimate'][key], r['foodcom'][key]
        if est is None:
            continue
        absolute.append(abs(est - ref))
        if ref > 0:
            rel.append((est - ref) / ref)
    if not rel:
        return {'n': 0}
    arr = np.abs(np.array(rel))
    return {
        'n': len(rel),
        'medianAbsRelError': round(float(np.median(arr)), 4),
        'medianSignedRelError': round(float(np.median(rel)), 4),
        'within10pct': share(arr, lambda v: v <= 0.10),
        'within20pct': share(arr, lambda v: v <= 0.20),
        'within30pct': share(arr, lambda v: v <= 0.30),
        'over2xOrUnderHalf': share(rel, lambda v: v >= 1.0 or v <= -0.5),
        'medianAbsError': round(float(np.median(absolute)), 2),
        'spearman': round(float(pd.Series([r['estimate'][key] for r in recipes if r['estimate'][key] is not None
                                            and r['foodcom'][key] > 0]).rank().corr(
            pd.Series([r['foodcom'][key] for r in recipes if r['estimate'][key] is not None
                       and r['foodcom'][key] > 0]).rank())), 4),
    }


def restrict_match(datasets):
    """Let the parser's matcher see only some FDC datasets (patch at run time, the package has no option).

    The modules of the matcher imported load_fdc_ingredients by name, so each copy is replaced.
    """
    from ingredient_parser.en.foundationfoods import _bm25, _ff_utils, _fuzzy, _usif

    original = _ff_utils.load_fdc_ingredients
    kept = [f for f in original() if f.data_type in datasets]

    def load_fdc_ingredients():
        return kept

    for module in (_ff_utils, _bm25, _fuzzy, _usif):
        module.load_fdc_ingredients = load_fdc_ingredients
    # The package also returns 12 fixed foods for common words; 6 of them are Foundation foods.
    # Without Foundation they become the SR Legacy food of the same kind the package chose
    # (salt; whole egg; butter without salt; all-purpose flour, unenriched): picked by hand.
    from ingredient_parser.en.foundationfoods._ff_constants import FOUNDATION_FOOD_OVERRIDES
    replacements = {
        'Salt, table, iodized': (173468, 'Salt, table'),
        'Eggs, Grade A, Large, egg whole': (171287, 'Egg, whole, raw, fresh'),
        'Butter, stick, unsalted': (173430, 'Butter, without salt'),
        'Flour, wheat, all-purpose, unenriched, unbleached': (169761, 'Wheat flour, white, all-purpose, unenriched'),
    }
    replaced = {}
    for key, food in list(FOUNDATION_FOOD_OVERRIDES.items()):
        if food.data_type in datasets:
            continue
        fdc_id, text = replacements[food.text]
        FOUNDATION_FOOD_OVERRIDES[key] = dataclasses.replace(
            food, fdc_id=fdc_id, text=text, data_type='sr_legacy_food')
        replaced[' '.join(key)] = text
    return {'candidates': len(kept), 'fixedFoodsReplaced': replaced}


def main(seed, n, out_path, lines_path, role):
    from importlib.metadata import version
    from ingredient_parser import parse_ingredient

    match_sets = os.environ.get('FDC_MATCH', 'sr_fndds')
    datasets = {'all': ('foundation_food', 'sr_legacy_food', 'survey_fndds_food'),
                'sr_fndds': ('sr_legacy_food', 'survey_fndds_food')}[match_sets]
    candidates = restrict_match(datasets) if match_sets != 'all' else None

    started = time.time()
    pop_n, pop_by_source, recipes = population(seed, n)
    t_load = time.time()
    fdc = Fdc()
    t_fdc = time.time()
    line_rows = []
    parse_seconds = 0.0
    for recipe in recipes:
        totals = {k: 0.0 for k in NUTRIENTS}
        missing_grams = {k: 0.0 for k in NUTRIENTS}
        all_grams = 0.0
        status_counts = {}
        for line in recipe['lines']:
            t0 = time.time()
            try:
                parsed = parse_ingredient(line, foundation_foods=True)
            except Exception as exc:  # the parser can fail on odd text; count it
                parsed, error = None, type(exc).__name__
            parse_seconds += time.time() - t0
            row = {'recipe': recipe['id'], 'line': line}
            if parsed is None:
                row['status'] = 'parse_error:' + error
            else:
                row['name'] = parsed.name[0].text if parsed.name else ''
                ff = first_food(parsed, fdc)
                if ff is None:
                    grams, how = None, 'no_match'
                    row['status'] = 'no_amount' if not parsed.amount else 'no_match'
                else:
                    row.update({'fdcId': ff.fdc_id, 'fdc': ff.text, 'dataType': ff.data_type,
                                'matchConfidence': round(float(ff.confidence), 4),
                                'fromTable': getattr(ff, 'table', False)})
                    grams, how = to_grams(fdc, ff.fdc_id, parsed)
                    row['status'] = how if grams is not None else how
                    if grams is not None:
                        row['grams'] = round(grams, 2)
                        all_grams += grams
                        for key in NUTRIENTS:
                            value = fdc.nutrient(ff.fdc_id, key)
                            if value is None:
                                missing_grams[key] += grams
                            else:
                                totals[key] += grams * value / 100.0
            status_counts[row['status']] = status_counts.get(row['status'], 0) + 1
            line_rows.append(row)
        servings = recipe['servings']
        recipe['estimate'] = {k: (None if not known_enough(missing_grams[k], all_grams) else round(v / servings, 3))
                              for k, v in totals.items()}
        recipe['lineStatus'] = status_counts
        converted = sum(v for k, v in status_counts.items() if k in ('mass', 'volume', 'count', 'package_mass',
                                                                     'package_volume'))
        with_amount = sum(v for k, v in status_counts.items() if k != 'no_amount')
        recipe['complete'] = converted == with_amount and converted > 0
    done = time.time()

    statuses = {}
    for row in line_rows:
        statuses[row['status']] = statuses.get(row['status'], 0) + 1
    data_types = {}
    for row in line_rows:
        if 'dataType' in row:
            data_types[row['dataType']] = data_types.get(row['dataType'], 0) + 1
    converted_status = ('mass', 'volume', 'count', 'package_mass', 'package_volume')
    n_lines = len(line_rows)
    complete = [r for r in recipes if r['complete']]

    def block(subset):
        return {
            'recipes': len(subset),
            'compared': {k: errors(subset, k) for k in COMPARED},
            'microKnownShare': {k: share(subset, lambda r, k=k: r['estimate'][k] is not None) for k in MICRO},
            'allThirteenKnown': share(subset, lambda r: all(r['estimate'][k] is not None for k in MICRO)),
        }

    result = {
        'chapter': 'ch101',
        'what': 'trial: nutrients of a recipe estimated from its ingredient lines with USDA FDC, '
                'compared with Food.com published grams per serving',
        'seed': seed,
        'sampleRole': role,
        'population': {'recipes': pop_n, 'bySource': pop_by_source,
                       'definition': 'RAW recipes with recipe_enrichment grams + Kaggle recipes without ch51 '
                                     'duplicates; calories/protein/fat/sodium and servings > 0 known; ingredient '
                                     'lines not empty'},
        'tools': {'ingredient_parser_nlp': version('ingredient-parser-nlp'), 'python': sys.version.split()[0],
                  'fdcReleases': FDC_RELEASES},
        'fdcMatch': {'datasets': list(datasets), 'option': match_sets, 'restricted': candidates,
                     'handTable': os.environ.get('FDC_TABLE', '0') != '0', 'handTableVersion': os.environ.get('FDC_TABLE', '0'),
                     'fillFromFndds': os.environ.get('FDC_FILL', '0') == '1'},
        'fixesAfterHoldoutSeen': ['package weight only after a count (was also applied after a mass or volume '
                                  'amount: 500 g x 125 g = 62.5 kg in one held-out line)'],
        'conventions': {'pinch_ml': round(VOLUME_ML['pinch'], 3), 'dash_ml': round(VOLUME_ML['dash'], 3),
                        'range': 'midpoint', 'orLine': 'first choice', 'missingNutrient': 'unknown, not zero', 'missingMassMax': float(os.environ.get('FDC_MISSING_MAX', '0'))},
        'lines': {
            'total': n_lines,
            'status': dict(sorted(statuses.items(), key=lambda kv: -kv[1])),
            'matchedShare': share(line_rows, lambda r: 'fdcId' in r),
            'gramsShare': share(line_rows, lambda r: r['status'] in converted_status),
            'gramsShareOfLinesWithAmount': share([r for r in line_rows if r['status'] != 'no_amount'],
                                                 lambda r: r['status'] in converted_status),
            'matchedByDataType': data_types,
        },
        'recipesBySource': {s: sum(1 for r in recipes if r['source'] == s) for s in ('raw', 'kaggle')},
        'recoveredLines': sum(1 for r in recipes if r['recovered']),
        'all': block(recipes),
        'complete': block(complete),
        'incomplete': block([r for r in recipes if not r['complete']]),
        'bySource': {s: block([r for r in recipes if r['source'] == s]) for s in ('raw', 'kaggle')},
        'timing': {'loadSampleSeconds': round(t_load - started, 1), 'loadFdcSeconds': round(t_fdc - t_load, 1),
                   'parseSeconds': round(parse_seconds, 1), 'linesPerSecond': round(n_lines / parse_seconds, 2),
                   'totalSeconds': round(done - started, 1)},
    }
    Path(out_path).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    Path(lines_path).write_text(json.dumps({'seed': seed, 'recipes': recipes, 'lines': line_rows},
                                           ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('population', 'lines', 'timing')}, ensure_ascii=False))
    for name in ('all', 'complete'):
        print(name, result[name]['recipes'], {k: (v.get('n'), v.get('medianAbsRelError'), v.get('within20pct'))
                                              for k, v in result[name]['compared'].items()},
              'all13', result[name]['allThirteenKnown'])


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4], sys.argv[5])
