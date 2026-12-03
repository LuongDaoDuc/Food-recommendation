"""Whole-word matching for recipe search by name (chapter 50).

Before chapter 50 search used plain substring matching, so "pho" found
"photo" and "ham" found "graham", and a query was one string, so
"chicken soup" missed "soup with chicken".

Every query word must appear as a whole word (any order), with an optional
plural "s"/"es" ("ies" for words ending in "y"); a query word in the plural
also matches its singular ("eggs" finds "egg").

Excluded ingredients do NOT use this (it misses soymilk for "soy"); see
recommendation/ingredient_exclusion.py.
"""

import re

_WORD = re.compile(r'[^\W_]+')
_NOT_BEFORE = r'(?<![^\W_])'   # no letter/digit right before
_NOT_AFTER = r'(?![^\W_])'     # no letter/digit right after


def query_words(text):
    """Lower-case words of a query, without duplicates.

    Single letters are dropped (the "s" of "mom's"); digits are kept.
    """
    words = [w for w in _WORD.findall(str(text).lower()) if len(w) > 1 or w.isdigit()]
    return list(dict.fromkeys(words))


def word_forms(word):
    """The word and its likely singulars ("berries" -> "berry", "eggs" -> "egg")."""
    forms = {word}
    if len(word) > 3 and word.endswith('ies'):
        forms.add(word[:-3] + 'y')
    if len(word) > 3 and word.endswith('es'):
        forms.add(word[:-2])
    if len(word) > 2 and word.endswith('s') and not word.endswith('ss'):
        forms.add(word[:-1])
    return sorted(forms, key=lambda f: (-len(f), f))


def _inflected(word):
    alternatives = []
    for form in word_forms(word):
        alternatives.append(re.escape(form) + '(?:s|es)?')
        if len(form) > 2 and form.endswith('y'):
            alternatives.append(re.escape(form[:-1]) + 'ies')
    return '(?:' + '|'.join(alternatives) + ')'


def word_regex(word):
    """Whole-word pattern for one query word."""
    return _NOT_BEFORE + _inflected(word) + _NOT_AFTER


def phrase_regex(words):
    """The words next to each other, in order (separated by non-letters)."""
    return (
        _NOT_BEFORE
        + r'[\W_]+'.join(_inflected(w) for w in words)
        + _NOT_AFTER
    )


def suffix_regex(words):
    """The words in order, the first allowed to be the tail of a longer word.

    Used only by the chapter-50 measurement as the "right-headed" alternative
    for excluded ingredients ("nut" -> walnut but not nutmeg).
    """
    head = [re.escape(w) for w in words[:-1]]
    return r'[\W_]+'.join(head + [_inflected(words[-1])]) + _NOT_AFTER


def substring_prefilter(word):
    """Plain substrings, at least one of which every match of the word contains."""
    out = set()
    for form in word_forms(word):
        out.add(form[:-1] if len(form) > 2 and form.endswith('y') else form)
    return sorted(out)


def contains_word_mask(series, pattern, prefilter):
    """Boolean mask of ``series`` matching ``pattern``.

    A fast plain-substring pass (``prefilter``, any of them) runs first, so the
    regex only sees the few rows that can match.
    """
    candidates = None
    for piece in prefilter:
        hit = series.str.contains(piece, regex=False)
        candidates = hit if candidates is None else (candidates | hit)
    mask = candidates.copy()
    if candidates.any():
        mask.loc[candidates] = series.loc[candidates].str.contains(pattern, regex=True)
    return mask
