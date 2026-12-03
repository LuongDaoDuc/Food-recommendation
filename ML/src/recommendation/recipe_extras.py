"""Optional per-recipe data read from SQLite on demand (chapters 72-74).

Two read-only files built offline, so nothing of this size stays in memory:
  recipe_ingredient_lines.sqlite  lines(id, lines, recovered)
                                  preprocessing/build_ingredient_lines.py
  recipe_photo_fallbacks.sqlite   photos(id, url, kind, title, author, license, license_url,
                                  page_url)
                                  preprocessing/build_photo_fallbacks.py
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
# Claude), same-name photos 83 of 100, so the user chose to hide them (ch.84).
PHOTO_KINDS = ('same_name',)
DISH_TYPE_KIND = 'dish_type'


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

    def __init__(self, lines_path=None, photos_path=None, dish_type_photos=False):
        self._photo_kinds = PHOTO_KINDS + ((DISH_TYPE_KIND,) if dish_type_photos else ())
        self._lock = threading.Lock()
        self._lines = self._open(lines_path, 'SELECT id, lines, recovered FROM lines LIMIT 1')
        self._photos = self._open(
            photos_path, 'SELECT id, url, kind, title, author, license, license_url, page_url FROM photos LIMIT 1')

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
