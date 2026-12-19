"""Recipes for the ingredients a person has at hand (chapter 126).

The catalogue keeps each recipe's ingredient names as a list. This index turns
the names into numbers once, so a request only looks at the (few thousand)
different names and adds up integer arrays.

A term means a whole ingredient name that holds all its words
(``word_match``): "egg" finds "eggs", not "eggplant". Having a food is not
having what is made from it, so "tomato" does not find "tomato sauce" and
"chicken" does not find "chicken broth" unless the term says so.
"""

import re
import threading

import numpy as np
import pandas as pd

from recommendation.word_match import query_words, word_regex

# A name with one of these words is another product than the food before it.
MADE_FROM = (
    'base', 'bouillon', 'broth', 'butter', 'cereal', 'chip', 'cracker', 'cube', 'dressing', 'essence',
    'extract', 'flavoring', 'flour', 'gelatin', 'granule', 'gravy', 'jam', 'jelly', 'ketchup', 'liqueur',
    'marinade', 'milk', 'mix', 'noodle', 'oil', 'paste', 'powder', 'preserves', 'pudding', 'salt', 'sauce',
    'seasoning', 'soup', 'stock', 'substitute', 'syrup', 'vinegar',
)
# The word is the food itself only without these words.
NOT_PLAIN = {
    'milk': ('almond', 'cashew', 'coconut', 'condensed', 'evaporated', 'oat', 'rice', 'soy'),
    'butter': ('almond', 'apple', 'bean', 'cashew', 'cocoa', 'cookie', 'lettuce', 'peanut', 'pecan', 'pumpkin'),
    'cream': ('cheese', 'cracker', 'tartar', 'wheat', 'ice', 'cookie', 'coconut'),
    'bean': ('vanilla', 'coffee', 'sprout'),
    'tomato': ('juice', 'ketchup'),
}
# Not counted as missing: nearly every kitchen has them.
ALWAYS_AT_HAND = frozenset((
    'water', 'cold water', 'warm water', 'hot water', 'boiling water', 'ice water', 'ice', 'ice cube', 'ice cubes',
    'salt', 'kosher salt', 'sea salt', 'table salt', 'pepper', 'black pepper', 'ground pepper',
    'ground black pepper', 'fresh ground black pepper', 'fresh ground pepper', 'fresh black pepper',
    'salt and pepper', 'salt & pepper', 'salt and black pepper', 'salt & freshly ground black pepper',
))


def _has(text, words):
    return any(re.search(word_regex(word), text) for word in words)


def term_matches(term, name):
    """Whether the ingredient ``name`` is the food the person means by ``term``."""
    words = query_words(term)
    if not words or not all(re.search(word_regex(word), name) for word in words):
        return False
    asked = ' '.join(words)
    if any(_has(name, (made,)) and not _has(asked, (made,)) for made in MADE_FROM):
        return False
    for plain, others in NOT_PLAIN.items():
        if _has(asked, (plain,)) and any(_has(name, (o,)) and not _has(asked, (o,)) for o in others):
            return False
    return True


class PantryIndex:
    """Ingredient names of every recipe as integers, both ways."""

    def __init__(self, ingredient_lists, popularity, lost_lines):
        lists = [items if isinstance(items, (list, tuple)) else () for items in ingredient_lists]
        self.size = len(lists)
        counts = np.fromiter((len(items) for items in lists), dtype=np.int64, count=self.size)
        flat = np.empty(int(counts.sum()), dtype=object)
        position = 0
        for items in lists:
            for item in items:
                flat[position] = str(item).strip().lower()
                position += 1
        codes, names = pd.factorize(flat)
        del flat
        rows = np.repeat(np.arange(self.size, dtype=np.int32), counts)
        # A name written twice in a recipe counts once.
        pairs = np.unique(rows.astype(np.int64) * max(1, len(names)) + codes) if len(names) else np.empty(0, np.int64)
        rows, codes = pairs // max(1, len(names)), pairs % max(1, len(names))
        self.names = [str(name) for name in names]
        self._codes = codes.astype(np.int32)
        self._starts = np.searchsorted(rows, np.arange(self.size + 1))
        order = np.argsort(codes, kind='stable')
        self._rows_by_name = rows[order].astype(np.int32)
        self._name_starts = np.searchsorted(codes[order], np.arange(len(names) + 1))
        basic = np.fromiter((name in ALWAYS_AT_HAND for name in self.names), dtype=bool, count=len(self.names))
        self._basic = basic
        self.listed = np.bincount(rows[~basic[codes]], minlength=self.size).astype(np.int32)
        self.popularity = np.asarray(popularity, dtype=float)
        self.lost = np.asarray(lost_lines, dtype=np.int32)
        self._words = {}
        for index, name in enumerate(self.names):
            for word in set(re.findall(r'[^\W_]+', name)):
                self._words.setdefault(word, []).append(index)

    def names_of(self, term):
        """Indexes of the ingredient names that are this food."""
        words = query_words(term)
        if not words:
            return []
        # Words of the names are few: find the ones that match the first query word, then check the names.
        pattern = re.compile(word_regex(words[0]))
        candidates = {index for word, found in self._words.items() if pattern.fullmatch(word) for index in found}
        return sorted(index for index in candidates if term_matches(term, self.names[index]))

    def rows_of(self, name_indexes):
        parts = [self._rows_by_name[self._name_starts[i]:self._name_starts[i + 1]] for i in name_indexes]
        return np.concatenate(parts) if parts else np.empty(0, np.int32)

    def rank(self, terms):
        """Rows with at least one term: most terms first, then fewest missing, then most rated."""
        per_term = [self.names_of(term) for term in terms]
        matched = np.zeros(self.size, dtype=np.int16)
        for indexes in per_term:
            matched[np.unique(self.rows_of(indexes))] += 1
        at_hand = sorted({i for indexes in per_term for i in indexes if not self._basic[i]})
        covered = np.bincount(self.rows_of(at_hand), minlength=self.size)
        # Lines the source lost are missing too: nobody knows what they say.
        missing = self.listed - covered + self.lost
        rows = np.flatnonzero(matched)
        order = np.lexsort((-self.popularity[rows], missing[rows], -matched[rows]))
        return rows[order], matched, per_term

    def split(self, row, per_term):
        """(names at hand, names to buy) of one recipe, in its own order is not kept (sorted by name)."""
        mine = self._codes[self._starts[row]:self._starts[row + 1]]
        at_hand = {i for indexes in per_term for i in indexes}
        return (
            sorted(self.names[i] for i in mine if i in at_hand),
            sorted(self.names[i] for i in mine if i not in at_hand and not self._basic[i]),
        )


class LazyPantry:
    """Builds the index once, in the background or by the first request."""

    def __init__(self, build):
        self._build = build
        self._lock = threading.Lock()
        self._index = None

    def get(self):
        with self._lock:
            if self._index is None:
                self._index = self._build()
            return self._index
