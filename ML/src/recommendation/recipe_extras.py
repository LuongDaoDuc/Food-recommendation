"""Optional per-recipe data read from SQLite on demand (chapters 72-74, 101).

Read-only files built offline, so nothing of this size stays in memory:
  recipe_ingredient_lines.sqlite  lines(id, lines, recovered)
                                  preprocessing/build_ingredient_lines.py
  recipe_photo_fallbacks.sqlite   photos(id, url, kind, title, author, license, license_url,
                                  page_url)
                                  preprocessing/build_photo_fallbacks.py
  recipe_micronutrients.sqlite    micros(id, trusted, ..., 13 nutrients per serving)
                                  preprocessing/build_micronutrient_estimates.py
A missing or unreadable file only turns its feature off.
"""
import json
import logging
import os
import re
import sqlite3
import threading
from pathlib import Path

logger = logging.getLogger(__name__)

_WORDS = re.compile(r'[a-z]+')
_OR = re.compile(r'\bor\b', re.IGNORECASE)
# Links to other recipes; their text is part of the line. Other "<" are not tags ("<1g").
_LINK_TAG = re.compile(r'</?a\b[^>]*>', re.IGNORECASE)
# Photos of the kind of dish fitted 45 of 100 sampled recipes (ch.75, labelled by
# Claude), same-name photos 83 of 100, so the user chose to hide them (ch.84); from ch.90
# they are shown again by default (ML_DISH_TYPE_PHOTOS), with category photos as a last resort.
# ch.92: similar_name (Food.com photo of the recipe with the most similar name) is shown with them.
PHOTO_KINDS = ('same_name',)
DISH_TYPE_KIND = 'dish_type'
SIMILAR_NAME_KIND = 'similar_name'
# Column -> API key of the estimated vitamins and minerals (ch.101), per serving.
# Sodium is left out: Food.com publishes it (nutrition.sodiumMg), and it is one of
# the 9 nutrients the estimate had to match to be trusted.
MICRONUTRIENT_COLUMNS = (
    ('vitamin_a_ug_rae', 'vitaminA'), ('vitamin_c_mg', 'vitaminC'),
    ('vitamin_d_ug', 'vitaminD'), ('vitamin_e_mg', 'vitaminE'),
    ('vitamin_b6_mg', 'vitaminB6'), ('folate_ug_dfe', 'folate'),
    ('vitamin_b12_ug', 'vitaminB12'), ('calcium_mg', 'calcium'),
    ('iron_mg', 'iron'), ('magnesium_mg', 'magnesium'), ('zinc_mg', 'zinc'),
    ('potassium_mg', 'potassium'),
)
MICRONUTRIENT_SOURCE = 'usda_fdc_estimate'


def _round_amount(value):
    """Three significant figures; None stays None (not known)."""
    if value is None:
        return None
    value = float(value)
    if value == 0:
        return 0.0
    return float('{:.3g}'.format(value))


def _words(text):
    """Words of an ingredient name with a light plural folding."""
    return {
        word[:-1] if word.endswith('s') and len(word) > 3 else word
        for word in _WORDS.findall(str(text).lower())
    }


def has_alternatives(lines):
    """True when a line offers a choice ("butter or margarine").

    The source can drop a third choice: on RAW recipes the only excluded
    ingredients its lines missed were in recipes with such a line
    (ingredient_lines_build_v2_ch72.json).
    """
    return any(_OR.search(line) for line in lines)


def names_not_in_lines(names, lines):
    """Ingredient names whose words are not all in one of the lines."""
    line_words = [_words(line) for line in lines]
    missing = []
    for name in names:
        words = _words(name)
        if words and not any(words <= line for line in line_words) and name not in missing:
            missing.append(name)
    return missing


class RecipeExtras:
    """Reads the two files. Safe to use from the threads of the HTTP service."""

    def __init__(self, lines_path=None, photos_path=None, dish_type_photos=False,
                 micronutrients_path=None):
        self._photo_kinds = PHOTO_KINDS + ((DISH_TYPE_KIND, SIMILAR_NAME_KIND) if dish_type_photos else ())
        self._lock = threading.Lock()
        self._lines = self._open(lines_path, 'SELECT id, lines, recovered FROM lines LIMIT 1')
        self._photos = self._open(
            photos_path, 'SELECT id, url, kind, title, author, license, license_url, page_url FROM photos LIMIT 1')
        self._micros = self._open(
            micronutrients_path,
            'SELECT id, trusted, {} FROM micros LIMIT 1'.format(
                ', '.join(column for column, _ in MICRONUTRIENT_COLUMNS)))

    @staticmethod
    def _open(path, probe):
        if not path or not os.path.exists(path):
            return None
        connection = None
        try:
            connection = sqlite3.connect(
                Path(path).resolve().as_uri() + '?mode=ro', uri=True, check_same_thread=False)
            connection.execute(probe).fetchone()
            return connection
        except sqlite3.Error:
            logger.warning('Could not read %s; its data is turned off.', path, exc_info=True)
            if connection is not None:
                connection.close()
            return None

    @property
    def has_lines(self):
        return self._lines is not None

    @property
    def has_photos(self):
        return self._photos is not None

    @property
    def has_micronutrients(self):
        return self._micros is not None

    def micronutrients(self, recipe_id):
        """Estimated vitamins and minerals per serving of a trusted recipe, or None.

        Values are None where the matched USDA foods do not give the nutrient.
        """
        if self._micros is None:
            return None
        with self._lock:
            row = self._micros.execute(
                'SELECT {} FROM micros WHERE id = ? AND trusted = 1'.format(
                    ', '.join(column for column, _ in MICRONUTRIENT_COLUMNS)),
                (int(recipe_id),)).fetchone()
        if row is None:
            return None
        return self._micronutrient_entry(row)

    @staticmethod
    def _micronutrient_entry(values):
        amounts = {key: _round_amount(value) for (_, key), value in zip(MICRONUTRIENT_COLUMNS, values)}
        return {'source': MICRONUTRIENT_SOURCE, 'perServing': amounts}

    def trusted_ids(self):
        """Ids of every recipe with a trusted estimate (ch.110), read once."""
        if self._micros is None:
            return frozenset()
        with self._lock:
            if getattr(self, '_trusted_ids', None) is None:
                self._trusted_ids = frozenset(
                    int(row[0]) for row in self._micros.execute('SELECT id FROM micros WHERE trusted = 1'))
            return self._trusted_ids

    def potassium_amounts(self):
        """{id: mg of potassium in one serving} of every trusted recipe (ch.129), read once."""
        if self._micros is None:
            return {}
        column = next(column for column, key in MICRONUTRIENT_COLUMNS if key == 'potassium')
        with self._lock:
            if getattr(self, '_potassium', None) is None:
                self._potassium = {int(row[0]): float(row[1]) for row in self._micros.execute(
                    'SELECT id, {0} FROM micros WHERE trusted = 1 AND {0} IS NOT NULL'.format(column))}
            return self._potassium

    def micronutrients_many(self, recipe_ids):
        """{recipe id: estimate} of the trusted recipes among ``recipe_ids`` (ch.102).

        One query per list of meal plan candidates; recipes without a trusted
        estimate are left out of the result.
        """
        if self._micros is None:
            return {}
        ids = list(dict.fromkeys(int(recipe_id) for recipe_id in recipe_ids))
        found = {}
        # SQLite allows 999 parameters in older builds.
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            with self._lock:
                rows = self._micros.execute(
                    'SELECT id, {} FROM micros WHERE trusted = 1 AND id IN ({})'.format(
                        ', '.join(column for column, _ in MICRONUTRIENT_COLUMNS),
                        ', '.join('?' * len(chunk))),
                    chunk).fetchall()
            for row in rows:
                found[int(row[0])] = self._micronutrient_entry(row[1:])
        return found

    def lines(self, recipe_id):
        """Ingredient lines with amounts, without HTML link tags (ch.75), or None."""
        if self._lines is None:
            return None
        with self._lock:
            row = self._lines.execute('SELECT lines FROM lines WHERE id = ?', (int(recipe_id),)).fetchone()
        return [_LINK_TAG.sub('', line) for line in json.loads(row[0])] if row else None

    def recovered_lines(self):
        """{recipe id: lower-case text} of the recipes whose lines replace an incomplete list."""
        if self._lines is None:
            return {}
        with self._lock:
            rows = self._lines.execute('SELECT id, lines FROM lines WHERE recovered = 1').fetchall()
        return {int(recipe_id): ' | '.join(json.loads(text)).lower() for recipe_id, text in rows}

    def photo(self, recipe_id):
        """An illustration for a recipe without its own photo, or None."""
        if self._photos is None:
            return None
        with self._lock:
            row = self._photos.execute(
                'SELECT url, kind, title, author, license, license_url, page_url FROM photos WHERE id = ?',
                (int(recipe_id),)).fetchone()
        if row is None or row[1] not in self._photo_kinds:
            return None
        return {'url': row[0], 'kind': row[1], 'title': row[2], 'author': row[3],
                'license': row[4], 'licenseUrl': row[5], 'pageUrl': row[6]}
