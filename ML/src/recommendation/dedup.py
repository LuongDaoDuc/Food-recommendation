"""Duplicate-recipe helpers (ch.51). No I/O here.

* normalized_name: the key used both to find Kaggle copies of RAW recipes
  offline and to keep two recipes with the same name out of one meal plan or
  one recommendation list.
* ingredient_set / jaccard / calorie_rel_diff: the "near-identical" test of a
  same-name pair (thresholds chosen from the measured distribution, see
  ML/src/evaluation/dedup_distribution.py and dedup_distribution_ch51.json).
"""
import re

_NON_ASCII = re.compile(r'[^\x00-\x7f]')
_NON_ALNUM = re.compile(r'[^a-z0-9]+')

# Thresholds of the near-identical test (ours; chosen in ch.51 from the
# distribution of same-name pairs, see dedup_distribution_ch51.json, approved
# by the user 2026-11-27). A same-name pair is a copy when
#   rule A: calories within 5 % and ingredient Jaccard >= 0.8, or
#   rule B: calories within 1 % and >= 80 % of the shorter ingredient list is
#           in the longer one (Kaggle RecipeIngredientParts often lose items,
#           which pulls Jaccard down; calories alone are not enough: 586 pairs
#           within 1 % had containment < 0.5 and were different recipes).
RULE_A_MAX_CAL = 0.05
RULE_A_MIN_JACCARD = 0.8
RULE_B_MAX_CAL = 0.01
RULE_B_MIN_CONTAINMENT = 0.8


def normalized_name(value):
    """Lower case, non-ASCII dropped, every run of non-alphanumerics -> one
    space. "Mom's  Meat-Loaf" and "mom s meat loaf" give the same key."""
    if not isinstance(value, str):
        return ''
    text = _NON_ASCII.sub('', value.lower())
    return _NON_ALNUM.sub(' ', text).strip()


def _ingredient_key(item):
    key = normalized_name(item)
    # Light plural folding ("carrots" == "carrot", "tomatoes" == "tomato").
    if key.endswith('oes') and len(key) > 4:
        key = key[:-2]
    elif key.endswith('s') and not key.endswith('ss') and len(key) > 3:
        key = key[:-1]
    return key


def ingredient_set(items):
    return frozenset(k for k in (_ingredient_key(i) for i in items or []) if k)


def jaccard(a, b):
    if not a and not b:
        return 1.0
    union = len(a | b)
    return len(a & b) / union if union else 0.0


def containment(a, b):
    """Share of the shorter set found in the longer one (0 when one is empty)."""
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def calorie_rel_diff(a, b):
    """|a - b| / max(a, b); 0 when both are 0, None when either is missing."""
    try:
        a, b = float(a), float(b)
    except (TypeError, ValueError):
        return None
    if a != a or b != b:  # NaN
        return None
    top = max(abs(a), abs(b))
    return 0.0 if top == 0 else abs(a - b) / top


def copy_rule(cal_a, cal_b, ingredients_a, ingredients_b):
    """'A', 'B' or None for a pair that already shares its normalized name."""
    diff = calorie_rel_diff(cal_a, cal_b)
    if diff is None:
        return None
    if diff <= RULE_A_MAX_CAL and jaccard(ingredients_a, ingredients_b) >= RULE_A_MIN_JACCARD:
        return 'A'
    if diff <= RULE_B_MAX_CAL and containment(ingredients_a, ingredients_b) >= RULE_B_MIN_CONTAINMENT:
        return 'B'
    return None
