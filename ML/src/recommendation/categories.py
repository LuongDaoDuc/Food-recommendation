"""Meal-category derivation from Food.com tags and recipe names.

Food.com tags are mostly plural/hyphenated ("desserts", "side-dishes",
"soups-stews"). The original preprocessing map only listed singular forms, so
dessert, soup, appetizer, side-dish and beverage recipes all fell into
"other". This module is the single source of truth used by both the offline
pipeline and the online ML service.

Categories are checked in priority order; the first match wins. Specific
meal roles (breakfast, beverage, dessert, soup, ...) come before the broad
"main_dish" so that e.g. a dessert tagged "dinner-party" stays a dessert.

Meal-role rules (v2, see ML/src/evaluation/meal_role_audit.py):
  1. A recipe whose name names a component rather than a dish (sauce,
     dressing, dip, crust, dough, stock, ...) is "condiment" and is never
     offered for a meal slot. The head noun is the last word of the first
     name segment (Food.com replaces punctuation with double spaces, so
     "pasta sauce  so easy" -> "pasta sauce"); names with a connector such as
     "with", "in" or "w" ("steak with country sauce") describe a dish and are
     not components.
  2. "breakfast"/"morning-meal" tags are a strong breakfast signal; such a
     recipe that is also tagged as a dessert is "dessert" only when its name
     has a dessert word (cake, pie, cobbler, crisp, streusel, ...), so muffins,
     crepes, yogurt and oatmeal stay breakfasts.
  3. "brunch" alone is weak: the other tags decide (main dish, side dish,
     dessert, ...); only bread or untagged brunch recipes become breakfast.
Rules were written on samples drawn with seeds 3/5 and 2026 (development);
the final audit uses a fresh sample (meal_role_audit.py).
"""

CATEGORY_PRIORITY = (
    ('breakfast', frozenset({'breakfast', 'brunch', 'morning-meal'})),
    ('beverage', frozenset({
        'beverage', 'beverages', 'drink', 'drinks', 'cocktail', 'cocktails',
        'smoothie', 'smoothies', 'shakes',
    })),
    ('dessert', frozenset({
        'dessert', 'desserts', 'cake', 'cakes', 'pie', 'pies', 'cookie',
        'cookies-and-brownies', 'sweets', 'candy', 'puddings-and-mousses',
        'frozen-desserts',
    })),
    ('soup', frozenset({'soup', 'soups', 'soups-stews', 'stew', 'stews', 'chowders'})),
    ('salad', frozenset({'salad', 'salads'})),
    ('appetizer', frozenset({
        'appetizer', 'appetizers', 'starter', 'snack', 'snacks', 'finger-food',
        'dips',
    })),
    ('side_dish', frozenset({'side-dish', 'side-dishes', 'side', 'accompaniment'})),
    ('main_dish', frozenset({'main-dish', 'main-course', 'dinner', 'lunch'})),
    ('bread', frozenset({'bread', 'breads', 'rolls-biscuits', 'muffins', 'quick-breads', 'yeast'})),
)
DESSERT_TAGS = dict(CATEGORY_PRIORITY)['dessert']
BREAKFAST_TAGS = dict(CATEGORY_PRIORITY)['breakfast']
BEVERAGE_TAGS = dict(CATEGORY_PRIORITY)['beverage']
STRONG_BREAKFAST_TAGS = frozenset({'breakfast', 'morning-meal'})
# Name words that make a breakfast-tagged dessert a dessert (not muffins,
# crepes, yogurt or oatmeal, which are tagged "desserts" too).
DESSERT_NAME_WORDS = frozenset({
    'cake', 'cakes', 'cupcake', 'cupcakes', 'cheesecake', 'cookie', 'cookies',
    'brownie', 'brownies', 'blondies', 'pie', 'pies', 'tart', 'tarts', 'torte',
    'biscotti', 'fudge', 'candy', 'truffles', 'trifle', 'mousse', 'cobbler',
    'crisp', 'crumble', 'streusel', 'sundae',
})

# Head nouns of recipes that are an ingredient/condiment, not a dish.
COMPONENT_HEAD_NOUNS = frozenset({
    'sauce', 'sauces', 'dressing', 'vinaigrette', 'dip', 'marinade', 'rub',
    'spread', 'jam', 'jelly', 'preserves', 'marmalade', 'chutney', 'relish',
    'salsa', 'pesto', 'gravy', 'syrup', 'glaze', 'frosting', 'icing', 'crust',
    'dough', 'stock', 'broth', 'seasoning', 'mix', 'butter', 'mayonnaise',
    'aioli', 'ketchup', 'mustard', 'topping', 'filling', 'condiment', 'coulis',
    'compote', 'curd', 'base',
})
NAME_CONNECTORS = frozenset({'with', 'w', 'in', 'on', 'over', 'topped', 'served', 'and', 'from'})
# "... mix" is usually a dry mix (spice, cake, cocoa, soup); these are
# ready-to-eat snack mixes instead.
SNACK_MIX_WORDS = frozenset({
    'snack', 'snacking', 'chex', 'party', 'trail', 'nut', 'nuts', 'pretzel', 'popcorn',
})


def is_component_name(name):
    """True when the recipe name names a component (sauce, crust, ...)."""
    if not isinstance(name, str) or not name.strip():
        return False
    head_segment = name.strip().lower().split('  ')[0]
    words = head_segment.split()
    if not words or NAME_CONNECTORS & set(words):
        return False
    if words[-1] == 'mix' and SNACK_MIX_WORDS & set(words):
        return False
    return words[-1] in COMPONENT_HEAD_NOUNS


def derive_category_v1(tags):
    """Tag-only category (rules before the meal-role fix); kept for audits."""
    if not isinstance(tags, (list, tuple)):
        return 'other'
    tag_set = {tag.lower() for tag in tags if isinstance(tag, str)}
    for category, keywords in CATEGORY_PRIORITY:
        if tag_set & keywords:
            return category
    return 'other'


def _name_words(name):
    return set(name.lower().split()) if isinstance(name, str) else set()


def derive_category(tags, name=None):
    """Return the meal category for a recipe's tags (and name), or 'other'.

    Rules v3 = v2 plus: a breakfast-tagged recipe that is also tagged as a
    drink (smoothie, lassi, coffee, ...) is a beverage, not a breakfast dish.
    """
    category = derive_category_v2(tags, name)
    if category == 'breakfast':
        tag_set = {tag.lower() for tag in tags if isinstance(tag, str)}
        if tag_set & BEVERAGE_TAGS:
            return 'beverage'
    return category


def derive_category_v2(tags, name=None):
    """Rules v2 (meal-role fix, audited with seed 2027); kept for audits."""
    if is_component_name(name):
        return 'condiment'
    if not isinstance(tags, (list, tuple)):
        return 'other'
    tag_set = {tag.lower() for tag in tags if isinstance(tag, str)}
    if tag_set & STRONG_BREAKFAST_TAGS:
        # Explicit breakfast: a dessert only when the name says so.
        if tag_set & DESSERT_TAGS and _name_words(name) & DESSERT_NAME_WORDS:
            return 'dessert'
        return 'breakfast'
    # "brunch" alone is a weak signal: use the other tags first.
    category = derive_category_v1([t for t in tag_set if t not in BREAKFAST_TAGS])
    if tag_set & BREAKFAST_TAGS and category in ('bread', 'other'):
        return 'breakfast'
    return category
