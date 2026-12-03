"""Helpers for the Kaggle "Food.com - Recipes and Reviews" export (recipes.csv).

Used by the offline builder of the extended catalogue (recipes that are not in
RAW_recipes.csv) and by its evaluation. No I/O here.
"""
import html
import re

QUOTED = re.compile(r'"((?:[^"\\]|\\.)*)"')
ISO_DURATION = re.compile(r'^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$')
_NON_ASCII = re.compile(r'[^\x00-\x7f]')
_PUNCT = re.compile(r'[^a-z0-9 ]')
_SLUG = re.compile(r'[^a-z0-9]+')

# Food.com %DV references (US FDA labels before 2016), as in the Backend's
# PDV_REFERENCE. Sugar has no FDA Daily Value; 25.28 g per 100 %DV is the
# ratio implied by the two Food.com scrapes (foodcom_reviews_merge_audit.json).
PDV_REFERENCE = {
    'total_fat_pdv': ('fat_g', 65.0),
    'saturated_fat_pdv': ('saturated_fat_g', 20.0),
    'sodium_pdv': ('sodium_mg', 2400.0),
    'protein_pdv': ('protein_g', 50.0),
    'carbohydrates_pdv': ('carbohydrate_g', 300.0),
    'sugar_pdv': ('sugar_g', 25.28),
}


def r_list(value):
    """Parse an R-style c("a", "b") string (or a bare value) into a list."""
    if not isinstance(value, str):
        return []
    text = value.strip()
    if not text or text in ('NA', 'character(0)'):
        return []
    found = QUOTED.findall(text)
    if found:
        return [html.unescape(item).strip() for item in found if item and item != 'NA']
    return [html.unescape(text.strip('"')).strip()]


_BARE_NA = re.compile(r'(?:^c\(|,)\s*NA\s*(?=[,)])')


def r_list_length(value):
    """Entries of an R c(...) string, bare NA included ('NA' alone -> 1).

    RecipeIngredientQuantities has one entry per ingredient line (NA when the
    line has no quantity), so it counts lines that RecipeIngredientParts lost
    (chapter 53, kaggle_ingredient_loss_ch53.json)."""
    if not isinstance(value, str):
        return 0
    text = value.strip()
    if not text or text == 'character(0)':
        return 0
    if not text.startswith('c('):
        return 1
    return len(r_list(text)) + len(_BARE_NA.findall(text))


def missing_ingredient_lines(quantities, parts):
    """Ingredient lines without a name in RecipeIngredientParts (>= 0)."""
    return max(r_list_length(quantities) - len(r_list(parts)), 0)


def display_name(value):
    """Kaggle names are HTML-escaped ("&quot;21&quot; Apple Pie")."""
    return html.unescape(value).strip() if isinstance(value, str) else ''


def legacy_name(value):
    """Name in the RAW_recipes.csv style: lower case, ASCII punctuation -> space,
    other characters dropped ("Rote Grütze" -> "rote grtze"). The meal-role
    rules (is_component_name) were written for this form."""
    text = _NON_ASCII.sub('', display_name(value).lower())
    return _PUNCT.sub(' ', text).strip()


def iso_minutes(value):
    """'PT1H30M' -> 90; None when missing or not an ISO-8601 duration."""
    if not isinstance(value, str):
        return None
    match = ISO_DURATION.match(value.strip())
    if not match or not any(match.groups()):
        return None
    days, hours, minutes, seconds = (int(g) if g else 0 for g in match.groups())
    return days * 1440 + hours * 60 + minutes + (1 if seconds >= 30 else 0)


def slug(value):
    return _SLUG.sub('_', value.lower()).strip('_')


def content_text(legacy, description, ingredients, tags):
    """TF-IDF text for a Kaggle recipe (name + description + ingredients +
    RecipeCategory/Keywords), the counterpart of RAW 'content_features'."""
    return ' '.join([
        legacy, (description or '').lower(),
        ' '.join(ingredients).lower(), ' '.join(tags).lower(),
    ])


def category_features(name, recipe_category, keywords):
    """Token string for the meal-category classifier (fields every Kaggle
    recipe has: name words, RecipeCategory, Keywords)."""
    tokens = ['w_' + word for word in legacy_name(name).split()]
    if isinstance(recipe_category, str) and recipe_category.strip():
        tokens.append('cat_' + slug(html.unescape(recipe_category)))
    tokens.extend('kw_' + slug(k) for k in keywords if k)
    return ' '.join(tokens)
