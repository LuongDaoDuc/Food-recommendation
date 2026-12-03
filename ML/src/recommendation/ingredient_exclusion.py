"""Excluded-ingredient matching (chapter 50).

The filter is used for allergies, so it stays a plain substring match by
default: whole-word or word-ending rules were measured to miss real
ingredients (soy -> soymilk/soya/soybeans, corn -> cornstarch/cornmeal,
egg -> eggnog/eggwhites; Report/report_assets/word_match_check_ch50.json).

What changes is a hand-reviewed list, per term, of words that contain the
term but are not that ingredient ("eggplant" for egg, "minutes"/"nutmeg" for
nut, "boil"/"foil" for oil). A recipe is excluded when at least one word of
its search text contains the term and is NOT on that term's list. Words that
are unclear (nutty, nutella, coconut, chickpea, peameal, aioli, buckwheat)
were left out of the lists, so they are still excluded.

The lists come from the most frequent words containing each term in the
518,829-recipe catalogue; they were labelled by Claude, not by a dietitian.
Terms without a list (milk, fish, shrimp, soy, peanut and anything a user
types) keep the plain substring behaviour.

Chapter 76: ``excluded_mask`` (one typed string) is unchanged.
``request_mask`` is what the engine uses. It only excludes more, by also
searching for

* the other number of the term (``other_forms``): "peanuts" -> "peanut",
  "strawberry" -> "strawberries";
* for a group word (``GROUPS``: dairy, gluten, fish, shellfish, seafood, nuts,
  tree nuts, soy, meat, poultry), the foods of that group. They are whole
  words, taken from the dietary rules where those have them.

"egg", "milk", "wheat" and other single ingredients are not groups: "milk" does
not exclude cheese or butter ("dairy" does), "egg" does not exclude mayonnaise.
"""

import re

import numpy as np

from .dietary import (
    CRUSTACEAN_TERMS, DAIRY_TERMS, FISH_TERMS, GLUTEN_SAFE, GLUTEN_TERMS,
    MEAT_ONLY_TERMS, MEAT_SAFE, MOLLUSC_TERMS, NUTS_SAFE, PEANUT_TERMS,
    SEAFOOD_SAFE, TREE_NUT_TERMS,
)

# Parts of a search text: ingredients [NAME_MARK name and recovered lines]
# [STEPS_MARK cooking steps]. RAW recipes only have the first part.
NAME_MARK = ' |\x1f '
STEPS_MARK = ' |\x1e '

_W = r'[^\W_]*'  # any letters/digits

# Every entry is a regex that must match a whole word (re.fullmatch).
NOT_THE_INGREDIENT = {
    'egg': [
        _W + r'veg+[eiy]' + _W,                    # veggie(s), veggy, veggetables
        r'eg+l?[l]?plants?', r'egglant',           # eggplant (+ typos)
        r'reggian[oi]?', r'taleggio', r'eggless', r'eggfree',
        r'pegg(?:y|ys)', r'beggar', r'beggin[a-z]*', r'begging', r'reggae',
        r'bootlegger', r'leggo', r'leggett', r'kegg[a-z]*',
    ],
    'nut': [
        # minute(s), mnutes, inutes, munutes, minnutes, 15minutes, minutesor;
        # the prefix is required so that "nut"/"nuts" never match.
        r'\d*(?:mi|mu|m|i)n+ut[a-z]*', r'continute',
        r'nutmegs?', r'nutmet', r'nutri[a-z]*', r'nutrasweet', r'nutcracker',
        r'do(?:ugh)?nuts?', r'butternuts?', r'waterchestnuts?',
    ],
    'ham': [
        _W + r'cham' + _W,                         # champagne, bechamel, chamomile, chambord
        _W + r'sham' + _W,                         # shampoo, shamrock, marshamallow, shame
        _W + r'graham' + _W, r'craham',
        r'hamb[ue][a-z]*',                         # hamburger(s), hamburg; not hambone
        r'hammer[a-z]*', _W + r'bahama' + _W, r'xantham', r'muhammara',
        r'ham+our', r'wham[a-z]*', r'hamilton', _W + r'hampshire', r'northamptonshire',
        r'gingham', _W + r'ingham', r'durham', r'grantham', r'needhams', r'mohamed',
        r'ham[ae]n?tasc?hen',
    ],
    'pea': [
        _W + r'peanut' + _W, _W + r'peat' + _W, r'repear',     # peanut, repeat
        r'peak[a-z]*', r'chesapeake', r'peach[a-z]*', _W + r'pear' + _W,  # pear, appear, spear
        _W + r'peal' + _W, r'spead', r'srpead', r'european', r'peas[ae]nts?', r'peasy',
        r'peac[a-z]*', _W + r'speak' + _W, r'peabody', r'saucpean',
    ],
    'wheat': [
        _W + r'lowheat', r'wheather', r'wheatley', r'wheatsville', r'wheatland',
    ],
    'corn': [
        _W + r'rcorns?',                           # peppercorn(s) (+ typos)
        r'corner[a-z]*', r'acorns?', r'cornish', r'unicorn', r'cornichons?',
        r'corning[a-z]*', r'cornucopias?', r'corneal', r'cornets?', r'cornell',
        r'cornwall', r'corned', r'corny', r'pecornio',
    ],
    'oil': [
        _W + r'boil' + _W, _W + r'broil' + _W, _W + r'foil' + _W,
        # coil/soil/spoil/toil only at the word start: "hotoil" is hot oil.
        r'voil[aàá]', r'(?:un)?coil[a-z]*', r'spoil[a-z]*', r'soil[a-z]*',
        r'roil[a-z]*', r'doil(?:y|ies)', r'toil(?:s|ed|ing|et|ets)?', r'noilly',
    ],
}

_COMPILED = {
    term: re.compile('|'.join('(?:{})'.format(p) for p in patterns))
    for term, patterns in NOT_THE_INGREDIENT.items()
}


def excluded_mask(text, term):
    """Boolean mask: rows of ``text`` (lower-case) that contain ``term``.

    For terms with a list, a row whose only matches are listed words is kept.
    """
    hit = text.str.contains(term, regex=False)
    allowed = _COMPILED.get(term)
    if allowed is None or not hit.any():
        return hit
    size = len(term)
    verdicts = {}  # word -> is the ingredient

    def real(value):
        # str.find + widening to the word is ~10x faster than a regex
        # findall over the long Kaggle step texts (chapter 50 measurement).
        start = value.find(term)
        while start >= 0:
            left, right, end = start, start + size, len(value)
            while left > 0 and value[left - 1].isalnum():
                left -= 1
            while right < end and value[right].isalnum():
                right += 1
            word = value[left:right]
            verdict = verdicts.get(word)
            if verdict is None:
                verdict = verdicts[word] = allowed.fullmatch(word) is None
            if verdict:
                return True
            start = value.find(term, right)
        return False

    mask = hit.copy()
    mask.loc[hit] = [real(value) for value in text.loc[hit]]
    return mask


# --------------------------------------------------------------------------
# Number of the term (chapter 76)
# --------------------------------------------------------------------------
SHORT_FORM = 3  # derived forms this short only match at the start of a word


def other_forms(term):
    """Singular/plural spellings of ``term`` that its own substring can miss.

    A plain "+s"/"+es" plural contains its singular, so only changed endings
    are added for singular terms. A wrong guess ("molasse") is harmless.
    """
    forms = []
    if len(term) > 2 and term.endswith('s') and not term.endswith(('ss', 'us', 'is')):
        forms.append(term[:-1])
        if term.endswith('ies') and len(term) > 4:
            forms.append(term[:-3] + 'y')
        elif term.endswith('ves') and len(term) > 4:
            forms += [term[:-3] + 'f', term[:-3] + 'fe']
        elif term.endswith(('oes', 'ses', 'xes', 'zes', 'ches', 'shes')):
            forms.append(term[:-2])
    elif len(term) > 2 and term.endswith('y') and term[-2] not in 'aeiou':
        forms.append(term[:-1] + 'ies')
    elif len(term) > 3 and term.endswith('fe'):
        forms.append(term[:-2] + 'ves')
    elif len(term) > 3 and term.endswith('f') and not term.endswith('ff'):
        forms.append(term[:-1] + 'ves')
    return forms


# --------------------------------------------------------------------------
# Group words (chapter 76)
# --------------------------------------------------------------------------
# One labelled word only ("dairy-free butter"), never across "or"/"and": free
# text such as "use vegan or regular butter" must stay excluded.
def _label(words):
    return r'(?:{}) (?!(?:or|and|if|with)\b)[\w-]+'.format(words)


_PLANT = (r'(?:almond|soy|soya|rice|oat|hemp|cashew|coconut)[- ]'
          r'(?:milk|cheese|yogh?urt|cream cheese|sour cream|cream|butter)')
_DAIRY_GROUP_SAFE = (
    _PLANT, _label(r'non-?dairy|dairy[- ]free|vegan'),
    r'(?:peanut|nut|sunflower|seed|apple|cocoa|shea|pumpkin|soynut|sesame) '
    r'butter(?! chips?| morsels?)',
    r'butternut\w*', r'butterhead', r'buttercup', r'butterfl\w*', r'butterfish',
    r'cream of (?:coconut|tartar)', r'marshmallow (?:cream|creme)', r'butter beans?',
    r'butter lettuce', r'bean curd', r'cream soda', r'cream sherry', r'cheesecloth',
    r'ranch style beans?', r'caramel coloring',
)
_GLUTEN_GROUP_SAFE = tuple(
    phrase for phrase in GLUTEN_SAFE if 'gluten' not in phrase
) + (r'glutinous rice flour', _label(r'gluten[- ]free'))
_MEAT_GROUP_SAFE = tuple(
    phrase for phrase in MEAT_SAFE
    if 'vegetarian' not in phrase and 'veggie' not in phrase
) + (r'(?:vegetable|veggie) (?:broth|stock|bouillon)',)
_SOY_TERMS = (
    r'tofu|tempeh|edamame|miso|natto|okara|aburage|yuba|bean curd|tamari|shoyu|'
    r'teriyaki|hoisin|ponzu|ketjap|kecap|black bean sauce|oyster sauce|tonkatsu|'
    r'yakisoba|textured vegetable protein|tvp'
)
_POULTRY_TERMS = (
    r'poultry|chicken|turkey|duck|duckling|goose|geese|hen|capon|quail|pheasant|'
    r'guinea fowl|squab|partridge|grouse|foie gras|schmaltz'
)
_POULTRY_SAFE = (r'poultry seasoning', r'hen of the woods', r'duck sauce')

# Basic groups: food terms, safe phrases, and the words looked for in the
# cooking steps. The steps are long (a full scan took 10-31 s a group, more
# than the Backend waits), so they are searched by these plain words only, and
# without words that are also cooking terms ("roll", "toast", "roast").
_BASIC = {
    'dairy': (DAIRY_TERMS, _DAIRY_GROUP_SAFE, (
        'milk', 'butter', 'cream', 'cheese', 'yogurt', 'cheddar', 'parmesan',
        'mozzarella', 'ricotta', 'feta', 'ghee', 'custard')),
    'gluten': (GLUTEN_TERMS, _GLUTEN_GROUP_SAFE, (
        'flour', 'bread', 'wheat', 'pasta', 'noodle', 'spaghetti', 'macaroni',
        'soy sauce', 'cracker', 'biscuit', 'barley', 'couscous', 'tortilla', 'pastry')),
    'fish': (FISH_TERMS, SEAFOOD_SAFE, (
        'fish', 'anchov', 'salmon', 'tuna', 'worcestershire', 'sardine', 'halibut',
        'tilapia', 'trout', 'caviar', 'dashi', 'caesar', 'tapenade')),
    'crustacean': (CRUSTACEAN_TERMS, (), (
        'shrimp', 'prawn', 'crab', 'lobster', 'crawfish', 'crayfish', 'curry paste')),
    'mollusc': (MOLLUSC_TERMS, SEAFOOD_SAFE, (
        'clam', 'mussel', 'scallop', 'oyster', 'squid', 'calamari', 'octopus', 'snail')),
    'tree nut': (TREE_NUT_TERMS, NUTS_SAFE, (
        'almond', 'walnut', 'pecan', 'cashew', 'pistachio', 'hazelnut', 'macadamia',
        'nuts', 'pesto', 'marzipan', 'praline', 'amaretto', 'brittle')),
    'peanut': (PEANUT_TERMS, NUTS_SAFE, ('peanut', 'satay')),
    'soy': (_SOY_TERMS, (), (
        'tofu', 'tempeh', 'edamame', 'miso', 'tamari', 'shoyu', 'teriyaki', 'hoisin', 'tvp')),
    'meat': (MEAT_ONLY_TERMS, _MEAT_GROUP_SAFE, (
        'chicken', 'beef', 'pork', 'bacon', 'ham', 'turkey', 'sausage', 'lamb', 'veal',
        'meat', 'pepperoni', 'prosciutto', 'steak', 'duck')),
    'poultry': (_POULTRY_TERMS, _POULTRY_SAFE, ('chicken', 'turkey', 'duck', 'poultry', 'goose')),
}
# name: (words a user may type, basic groups)
GROUPS = {
    'dairy': (('dairy', 'dairy product', 'milk product'), ('dairy',)),
    'gluten': (('gluten',), ('gluten',)),
    'fish': (('fish', 'fishes'), ('fish',)),
    'shellfish': (('shellfish', 'shell fish'), ('crustacean', 'mollusc')),
    'crustacean': (('crustacean',), ('crustacean',)),
    'mollusc': (('mollusc', 'mollusk'), ('mollusc',)),
    'seafood': (('seafood', 'sea food'), ('fish', 'crustacean', 'mollusc')),
    'nuts': (('nut',), ('tree nut', 'peanut')),
    'tree nuts': (('tree nut', 'treenut'), ('tree nut',)),
    'soy': (('soy', 'soya', 'soybean', 'soya bean'), ('soy',)),
    'meat': (('meat',), ('meat', 'fish', 'crustacean', 'mollusc')),
    'poultry': (('poultry',), ('poultry',)),
}
_ALIASES = {
    spelling: name
    for name, (aliases, _) in GROUPS.items()
    for alias in aliases
    for spelling in (alias, alias + 's')
}
BASIC_GROUPS = tuple(_BASIC)
_FINDERS = {}


def group_of(term):
    """Name of the food group a typed term stands for, or None."""
    return _ALIASES.get(' '.join(term.replace('-', ' ').split()))


def _finder(basic):
    """Predicate: does a text hold a food of the basic group?

    One pass: a safe phrase is consumed before the terms inside it are tried,
    and the search stops at the first real term.
    """
    found = _FINDERS.get(basic)
    if found is None:
        terms, safe, _ = _BASIC[basic]
        skip = '(?:{})\\b|'.format('|'.join(safe)) if safe else ''
        search = re.compile(r'\b(?:{}((?:{})(?:e?s)?\b))'.format(skip, terms)).finditer

        def found(value):
            return any(match.group(1) is not None for match in search(value))
        _FINDERS[basic] = found
    return found


def basic_mask(text, basic):
    """Boolean array: rows of ``text`` (lower-case) holding a food of the group."""
    found = _finder(basic)
    step_words = _BASIC[basic][2]
    ingredient = {}  # ingredient string -> verdict (each is searched once)
    result = np.zeros(len(text), dtype=bool)
    for row, value in enumerate(text):
        head, name_mark, rest = value.partition(NAME_MARK)
        if not name_mark:
            head, _, steps = value.partition(STEPS_MARK)
        else:
            rest, _, steps = rest.partition(STEPS_MARK)
        for item in head.split(' | '):
            verdict = ingredient.get(item)
            if verdict is None:
                verdict = ingredient[item] = found(item)
            if verdict:
                result[row] = True
                break
        else:
            result[row] = bool(rest and found(rest)) or bool(
                steps and any(word in steps for word in step_words) and found_in_steps(
                    steps, basic))
    return result


def found_in_steps(steps, basic):
    """Like the group search, but only for foods built on the step words."""
    finder = _FINDERS.get((basic, 'steps'))
    if finder is None:
        _, safe, words = _BASIC[basic]
        skip = '(?:{})\\b|'.format('|'.join(safe)) if safe else ''
        # Word start only: "noodles", "anchovies", "crabmeat", "breadcrumbs".
        # "ham" and "nuts" stay whole words ("hamper").
        starts = '|'.join(w for w in words if w not in _WHOLE_STEP_WORDS)
        whole = '|'.join(w for w in words if w in _WHOLE_STEP_WORDS)
        wanted = starts if not whole else starts + '|(?:' + whole + r')\b'
        search = re.compile(r'\b(?:{}({}))'.format(skip, wanted)).finditer

        def finder(value):
            return any(match.group(1) is not None for match in search(value))
        _FINDERS[(basic, 'steps')] = finder
    return finder(steps)


_WHOLE_STEP_WORDS = frozenset((
    'ham', 'nuts', 'meat', 'miso', 'feta', 'tvp', 'brittle', 'cream', 'butter', 'clam',
    'fish', 'steak', 'duck', 'lamb', 'crab',
))


def number_mask(text, term):
    """Rows holding the typed term or its other number."""
    mask = excluded_mask(text, term)
    for form in other_forms(term):
        if form in _COMPILED or len(form) > SHORT_FORM:
            mask = mask | excluded_mask(text, form)
        else:
            # The plain test first: a regex over every text takes 5 s.
            rows = text.str.contains(form, regex=False) & ~mask
            starts = re.compile(r'\b' + re.escape(form)).search
            mask = mask.copy()
            mask.loc[rows] = [starts(value) is not None for value in text.loc[rows]]
    return mask


def request_mask(text, term, basic=basic_mask):
    """Rows a request that excludes ``term`` must leave out (see the module doc).

    ``basic(text, name)`` lets the engine cache the basic groups, which several
    group words share.
    """
    mask = number_mask(text, term)
    name = group_of(term)
    for part in GROUPS[name][1] if name else ():
        mask = mask | basic(text, part)
    return mask
