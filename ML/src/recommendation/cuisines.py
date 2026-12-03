"""Cuisine choices of the web app and the recipe tags that stand for them (ch.83).

Before, a choice matched every tag that contained it. "mediterranean" matched
nothing (no recipe has such a tag), "american" also matched central- and
south-american, and the Kaggle name of the Middle East was missed. Tags are now
compared whole, after ``tag_key``, against reviewed lists
(ML/src/evaluation/cuisine_tag_audit.py -> cuisine_tag_audit_ch83.json).

Known limits:
* Kaggle recipes have no Italian or French tag; none is guessed from the name.
* "mediterranean" is our own grouping of cuisines of countries on the
  Mediterranean coast. It says nothing about the "Mediterranean diet". French
  and other broad tags are left out.
* "north-american" is not "american": it also covers Mexican and Canadian
  recipes. "chinese-new-year" is a holiday, not a cuisine.
"""

import re
from functools import lru_cache

_GREEK = ('greek',)
_ITALIAN = ('italian',)
_SPANISH = ('spanish',)
_LEVANT = ('lebanese', 'turkish', 'palestinian', 'egyptian')

CUISINE_TAGS = {
    'italian': _ITALIAN,
    'mexican': ('mexican',),
    'chinese': ('chinese', 'cantonese', 'szechuan', 'hunan'),
    'indian': ('indian',),
    'french': ('french',),
    'japanese': ('japanese',),
    'thai': ('thai',),
    'mediterranean': (*_GREEK, *_ITALIAN, *_SPANISH, *_LEVANT, 'moroccan'),
    'american': (
        'american', 'southern-united-states', 'southwestern-united-states',
        'southwestern-u-s', 'midwestern', 'northeastern-united-states',
        'tex-mex', 'cajun', 'creole', 'californian', 'hawaiian', 'soul',
        'amish-mennonite', 'pennsylvania-dutch', 'native-american',
    ),
    'middle-eastern': (
        'middle-eastern', 'southwest-asia-middle-east', *_LEVANT,
        'iranian-persian', 'iraqi', 'saudi-arabian',
    ),
    'spanish': _SPANISH,
    'greek': _GREEK,
    'vietnamese': ('vietnamese',),
    'korean': ('korean',),
}

_CUISINES_OF_TAG = {}
for _cuisine, _tags in CUISINE_TAGS.items():
    for _tag in _tags:
        _CUISINES_OF_TAG.setdefault(_tag, set()).add(_cuisine)


@lru_cache(maxsize=4096)
def tag_key(value):
    """'Southwestern U.S.' -> 'southwestern-u-s' (RAW and Kaggle spell tags differently)."""
    return re.sub(r'[^a-z0-9]+', '-', str(value).lower()).strip('-')


_EMPTY = frozenset()
_SHARED = {}


def cuisines_of(tags):
    """Cuisine choices that the tags of a recipe stand for (shared frozensets)."""
    if not isinstance(tags, list):
        return _EMPTY
    found = set()
    for tag in tags:
        found.update(_CUISINES_OF_TAG.get(tag_key(tag), ()))
    if not found:
        return _EMPTY
    found = frozenset(found)
    return _SHARED.setdefault(found, found)


def round_robin(lists, limit, key):
    """Up to ``limit`` items, one from each list in turn, skipping a repeated ``key``.

    ``key(item)`` gives every value that must stay unique (recipe id, name).
    A list that runs out leaves its turns to the others.
    """
    picked, used = [], set()
    queues = [iter(items) for items in lists]
    while queues and len(picked) < limit:
        remaining = []
        for queue in queues:
            if len(picked) >= limit:
                break
            for item in queue:
                values = set(key(item))
                if values & used:
                    continue
                used |= values
                picked.append(item)
                remaining.append(queue)
                break
        queues = remaining
    return picked


def reserve_places(ranked, reserved, limit, key):
    """Alternate the usual list with the reserved picks, starting with the usual one.

    Every reserved pick gets a place; the rest of ``ranked`` fills the list.
    """
    reserved = reserved[:limit]
    used = set()
    for item in reserved:
        used |= set(key(item))
    others = []
    for item in ranked:
        if len(others) >= limit - len(reserved):
            break
        values = set(key(item))
        if not values & used:
            used |= values
            others.append(item)
    merged = []
    for position in range(max(len(others), len(reserved))):
        merged.extend(others[position:position + 1])
        merged.extend(reserved[position:position + 1])
    return merged
