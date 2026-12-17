"""ch101e: losses of vitamins and minerals in cooking, from the USDA Table of Nutrient Retention Factors, Release 6 (2007).

Source (CC0 1.0): USDA ARS, NutrientRetention.csv (Ag Data Commons / data.gov), saved in ML/data/usda_fdc/retention/.
Factors are given per food group (= SR Legacy food_category_id) and preparation ("VEG,ROOTS,BOILED,DRAINED").

How this trial applies them (a rule of thumb, not a measurement):
  * the recipe's method comes from words of its steps, the first family found in METHODS order;
    no heat word -> no loss (salads, smoothies, dressings);
  * only SR Legacy ingredients whose description is not already prepared (cooked, canned, dried...) lose;
    FNDDS foods are "as eaten" and keep their values;
  * factor of a nutrient = median over the retention codes of the ingredient's food group whose description
    has a word of the method family; none -> median over all codes of the group; group not in the table
    (spices, fats, sweets, baked products...) -> no loss;
  * vitamins D and E have no factor in Release 6 -> no loss; vitamin A uses the factor of Vitamin A, IU (318),
    folate DFE the factor of Folate, food (432).
"""
import re
from functools import lru_cache
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
RETENTION_CSV = ROOT / 'ML' / 'data' / 'usda_fdc' / 'retention' / 'NutrientRetention.csv'

# our key -> retention nutrient number
NUTR = {'vitamin_a_ug_rae': 318, 'vitamin_c_mg': 401, 'vitamin_b6_mg': 415, 'folate_ug_dfe': 432,
        'vitamin_b12_ug': 418, 'calcium_mg': 301, 'iron_mg': 303, 'magnesium_mg': 304, 'zinc_mg': 309,
        'potassium_mg': 306, 'sodium_mg': 307}
# method family -> (words in recipe steps, words in retention descriptions)
METHODS = [
    ('fried', r'\b(deep[- ]fr\w*|fry|fries|fried|frying|saut[eé]\w*|stir[- ]fr\w*|pan[- ]fr\w*)\b', ('FRIED', 'FRY', 'SAUTE')),
    ('baked', r'\b(bake[sd]?|baking|roast\w*|oven)\b', ('BAKED', 'ROASTED', 'ROAST')),
    ('boiled', r'\b(boil\w*|simmer\w*|stew\w*|poach\w*|blanch\w*|braise\w*|steam\w*|pressure cook\w*)\b',
     ('BOILED', 'BOILD', 'BLD', 'SIMMERED', 'STEWED', 'STEAMED', 'BRAISED', 'POACHED', 'COOKED W/LIQUID')),
    ('broiled', r'\b(broil\w*|grill\w*|barbecue\w*|toast\w*)\b', ('BROILED', 'GRILLED')),
    ('cooked', r'\b(cook\w*|heat\w*|microwave\w*|skillet|saucepan|crock ?pot|slow cooker)\b', ()),
]
PREPARED = re.compile(r'\b(cooked|boiled|baked|roasted|fried|broiled|stewed|braised|steamed|microwaved|canned|'
                      r'dried|dehydrated|toasted|prepared|ready-to-serve|frozen, cooked)\b', re.IGNORECASE)


def recipe_method(steps_text):
    text = str(steps_text or '').lower()
    for name, pattern, _ in METHODS:
        if re.search(pattern, text):
            return name
    return None


@lru_cache(maxsize=1)
def _table():
    table = pd.read_csv(RETENTION_CSV)
    # 24 of 7018 rows of the downloaded file are shifted (a date where the factor should be): dropped
    table['Retn_Factor'] = pd.to_numeric(table['Retn_Factor'], errors='coerce')
    table['Nutr_No'] = pd.to_numeric(table['Nutr_No'], errors='coerce')
    table['FdGrp_CD'] = pd.to_numeric(table['FdGrp_CD'], errors='coerce')
    table = table.dropna(subset=['Retn_Factor', 'Nutr_No', 'FdGrp_CD'])
    return table[table['Nutr_No'].isin(NUTR.values())]


@lru_cache(maxsize=4096)
def factor(group, method, key):
    """Share kept (0-1) of nutrient `key` for SR food group `group` cooked by `method`."""
    if method is None or key not in NUTR or group is None:
        return 1.0
    table = _table()
    rows = table[(table['FdGrp_CD'] == int(group)) & (table['Nutr_No'] == NUTR[key])]
    if rows.empty:
        return 1.0
    words = next((w for name, _, w in METHODS if name == method), ())
    if words:
        picked = rows[rows['RetnDesc'].str.contains('|'.join(re.escape(w) for w in words), regex=True)]
        rows = picked if not picked.empty else rows
    return min(1.0, float(rows['Retn_Factor'].median()) / 100.0)


def applies(data_type, description):
    """Only raw SR Legacy foods lose in cooking."""
    return data_type == 'sr_legacy_food' and not PREPARED.search(str(description))
