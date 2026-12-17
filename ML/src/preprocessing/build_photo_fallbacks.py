"""Build recipe_photo_fallbacks.sqlite: stand-in photos for recipes without one (ch.74).

Table ``photos(id, url, kind, title, author, license, license_url, page_url)``, one row per
served recipe that has no photo of its own, in this order:
  same_name  the Food.com photo of another recipe with the same normalized name
             (the most rated one, then the smallest id). Its copyright is
             unclear; the user chose to use it for a one-day demo (2026-11-30).
             title/page_url name the recipe it comes from.
  dish_type  an openly licensed Wikimedia Commons photo of the dish type whose
             phrase is the longest ending of the recipe name (dish_photos.json).
             A type is skipped when the name has a word that makes its photo
             wrong ("crab cakes", "vegan chili"; lists written by Claude), or
             a word saying the dish is something else ("pasta with pesto").
             From ch.90 also Openverse photos (mostly Flickr) and broad types.
  dish_type  (ch.92) also a dish type named inside the name, not only at its end
             (dish_type_anywhere: "chicken salad ala low fat").
  similar_name (ch.92) the Food.com photo of the recipe with the most similar name (TF-IDF
             of the words and word pairs, cosine >= 0.5); the photo may not add a meat, a
             fruit, a vegetable or a dish form the name does not have (similar_ok).
  category   (ch.90, stored with kind dish_type) the photo of the recipe's category
             (main_dish, dessert, ...; 'other' and unknown ones get the main_dish
             photo) for every recipe left: the user asked
             that every recipe without a photo gets an illustration.
PHOTO_STEPS=ch90 rebuilds the ch.90 file; PHOTO_SIMILAR_FOR=conflict the first ch.92 file.
None shows the recipe itself, so clients must label them as illustrations.

Usage (repo root; the stats file is never overwritten):
  venv\\Scripts\\python -I ML/src/preprocessing/build_photo_fallbacks.py \
      Report/report_assets/photo_fallbacks_v2_ch74.json
"""
from __future__ import annotations

import json
import os
import random
import sqlite3
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src', ROOT / 'ML' / 'src' / 'evaluation'):
    sys.path.insert(0, str(p))

from catalogue_gap_audit import PROCESSED, load_catalogue, share  # noqa: E402
from recommendation.dedup import normalized_name  # noqa: E402
from recommendation.kaggle_catalogue import display_name  # noqa: E402

OUT = PROCESSED / 'recipe_photo_fallbacks.sqlite'
DISHES = Path(__file__).with_name('dish_photos.json')
MAX_WORDS = 4


MEATLESS = set('vegetarian vegan veggie veggies vegetable vegetables meatless tofu tempeh seitan lentil lentils mushroom '
               'mushrooms portobello cauliflower eggplant chickpea chickpeas quinoa'.split())
SEAFOOD = set('fish salmon tuna shrimp shrimps prawn prawns crab crabmeat lobster clam clams oyster oysters scallop '
              'scallops seafood cod halibut mussel mussels crawfish crayfish squid'.split())
POULTRY = set('chicken turkey duck'.split())
RED_MEAT = set('beef steak pork ham bacon sausage lamb veal meat venison chorizo hamburger hot dog pepperoni'.split())
SAVOURY = MEATLESS | SEAFOOD | POULTRY | RED_MEAT | set(
    'potato potatoes corn rice tomato tomatoes onion onions spinach egg eggs tamale taco pizza spaghetti cabbage '
    'broccoli leek leeks asparagus shepherd shepherds cottage pot feta garlic bean beans noodle noodles zucchini '
    'scallion scallions savory savoury frito shepards'.split())
FRUIT = set('fruit fruits strawberry strawberries pineapple apple apples orange oranges cranberry cranberries cherry '
            'berry berries blueberry raspberry peach peaches mango watermelon melon grape grapes banana pear '
            'mandarin waldorf ambrosia jello jell gelatin marshmallow pistachio cantaloupe dessert'.split())

# Before the phrase these say that it is a side, a topping or what the recipe is for.
SOMETHING_ELSE = set('with for over on from topped in inside without to served w like'.split())

# slug: words in a recipe name that make the photo of the type misleading. The
# photos show what they show: the burrito is chicken, the curry is mutton, ...
AVOID: dict[str, set[str]] = {
    **{slug: SAVOURY for slug in (
        'cake', 'cookies', 'cupcakes', 'muffins', 'mousse', 'cobbler', 'trifle', 'pancakes', 'crepes',
        'waffles', 'scones', 'cheesecake', 'bread-pudding', 'ice-cream', 'sorbet', 'french-toast', 'coffee-cake',
        'smoothie', 'biscuits', 'pound-cake', 'brownies')},
    **{slug: MEATLESS | SEAFOOD for slug in (
        'burger', 'meatballs', 'meatloaf', 'pork-chops', 'ribs', 'pot-roast', 'fried-chicken', 'chicken-wings',
        'chicken-soup', 'chicken-salad', 'shepherds-pie', 'lasagna', 'noodle-soup', 'frittata')},
    **{slug: MEATLESS | SEAFOOD | RED_MEAT for slug in ('pot-pie', 'enchiladas', 'burritos', 'wraps')},
    **{slug: MEATLESS | SEAFOOD | POULTRY for slug in (
        'stew', 'chili', 'curry', 'steak', 'stir-fry', 'risotto', 'potato-soup', 'quesadillas', 'tacos')},
    'chowder': MEATLESS | POULTRY | RED_MEAT | {'corn', 'potato', 'cheese', 'broccoli'},
    'kabobs': MEATLESS | SEAFOOD | FRUIT,
    'soup': FRUIT | SEAFOOD | POULTRY | RED_MEAT | set(
        'cream creamy cheese cheesy broccoli squash pumpkin mushroom onion tomato beet cabbage spinach asparagus pea '
        'lentil potato noodle noodles chocolate cold gazpacho cauliflower leek corn wonton dumpling egg taco '
        'hamburger miso peanut avocado cucumber tortilla ramen wedding bean beans'.split()),
    'bread': set('garlic pita flat naan fry monkey pizza sticks shortbread corn flatbread lavash indian pull apart '
                 'zucchini pumpkin cheese ginger banana sweet spoon stuffed french soda cinnamon fruit'.split()) | FRUIT,
    'omelet': SEAFOOD | RED_MEAT | POULTRY,
    'quiche': SEAFOOD | RED_MEAT | POULTRY,
    'pizza': SEAFOOD | POULTRY | RED_MEAT | FRUIT | set('cookie brownie chocolate dough crust breakfast'.split()),
    'sandwich': SEAFOOD | POULTRY | RED_MEAT | set('ice cream cookie cookies peanut egg cheese grilled melt'.split()),
    'spaghetti': MEATLESS | SEAFOOD | POULTRY | {'squash', 'carbonara', 'garlic', 'pesto', 'alfredo'},
    'fried-rice': SEAFOOD | RED_MEAT,
    'macaroni-and-cheese': SEAFOOD | POULTRY | RED_MEAT,
    'couscous': SEAFOOD | POULTRY | RED_MEAT,
    'pilaf': SEAFOOD | POULTRY | RED_MEAT | set('bulgur barley quinoa orzo couscous lentil wild'.split()),
    'fruit-salad': SEAFOOD | POULTRY | RED_MEAT,
    'pasta-salad': SEAFOOD | POULTRY | RED_MEAT,
    'bean-salad': {'green', 'jelly'},
    'bean-soup': {'black', 'green'} | RED_MEAT | POULTRY,
    'fudge': set('vanilla white peanut butter maple penuche pumpkin divinity hot'.split()),
    'hummus': set('chocolate beet black red roasted pumpkin'.split()),
    'mashed-potatoes': {'sweet', 'purple'},
    'pesto': set('tomato sun dried red shrimp chicken'.split()),
    'rice-pudding': SAVOURY - {'rice'} | {'chocolate'},
    # "chili" also means the pepper or the sauce; "biscuits" can be for pets.
}
AVOID['chili'] = AVOID['chili'] | set('sweet white green sauce red hot dog'.split())
AVOID['biscuits'] = AVOID['biscuits'] | set('dog dogs puppy chocolate ginger anzac'.split())
AVOID['cookies'] = AVOID['cookies'] | set('dog dogs puppy chocolate oatmeal gingerbread'.split())
AVOID['cake'] = AVOID['cake'] | set('ice cream chocolate fruit strawberry red lemon funnel dog wedding pineapple '
                                    'upside cheese angel white pudding'.split())
AVOID['mousse'] = AVOID['mousse'] | FRUIT | set('white lemon lime pumpkin vanilla cheese butterscotch maple'.split())
AVOID['cupcakes'] = AVOID['cupcakes'] | {'chocolate', 'red'}
AVOID['cobbler'] = AVOID['cobbler'] | (FRUIT - {'peach', 'peaches', 'fruit'}) | {'chocolate', 'blackberry'}
AVOID['muffins'] = AVOID['muffins'] | {'chocolate', 'english'}
AVOID['ice-cream'] = AVOID['ice-cream'] | FRUIT | set('chocolate mint cake pie sandwich fried green pumpkin'.split())
AVOID['sorbet'] = AVOID['sorbet'] | (FRUIT - {'strawberry', 'strawberries', 'raspberry', 'berry', 'watermelon', 'fruit'}) \
    | set('lemon lime chocolate coconut champagne grapefruit'.split())
AVOID['ribs'] = AVOID['ribs'] | {'celery', 'prime', 'short'}
AVOID['chicken-wings'] = AVOID['chicken-wings'] | {'turkey'}
AVOID['burger'] = AVOID['burger'] | POULTRY | {'black', 'bean'}
AVOID['meatballs'] = AVOID['meatballs'] | {'porcupine', 'sweet', 'sour', 'swedish'}
AVOID['wraps'] = AVOID['wraps'] | {'lettuce', 'breakfast', 'cabbage'}
AVOID['steak'] = AVOID['steak'] | {'ham', 'pork', 'salisbury', 'cube', 'cubed', 'fried', 'swiss', 'swordfish', 'shark'}
AVOID['tacos'] = AVOID['tacos'] | {'choco', 'chocolate', 'breakfast', 'dessert'}
AVOID['kabobs'] = AVOID['kabobs'] | {'cheese', 'tomato', 'caprese'}
AVOID['lasagna'] = AVOID['lasagna'] | {'spinach', 'white', 'zucchini', 'dessert', 'chocolate'} | POULTRY
AVOID['curry'] = AVOID['curry'] | {'potato', 'egg', 'green', 'pork', 'dal'}
AVOID['risotto'] = AVOID['risotto'] | {'pumpkin', 'squash', 'tomato', 'beet', 'saffron', 'asparagus', 'spinach'}
AVOID['stew'] = AVOID['stew'] | {'tomato', 'bean', 'beans', 'potato', 'african', 'pork', 'bacon', 'ham', 'lamb'}
AVOID['fried-chicken'] = AVOID['fried-chicken'] | {'stir'}
AVOID['burritos'] = AVOID['burritos'] | POULTRY - {'chicken'} | FRUIT | {'bean', 'beans', 'breakfast', 'chocolate', 'pea'}
AVOID['quesadillas'] = AVOID['quesadillas'] | FRUIT | {'cheese', 'spinach', 'corn', 'pizza', 'chocolate'}
AVOID['lasagna'] = AVOID['lasagna'] | FRUIT | {'veggi', 'cheese', 'ravioli'}
AVOID['coffee-cake'] = AVOID['coffee-cake'] | {'chocolate'}
AVOID['pound-cake'] = AVOID['pound-cake'] | {'chocolate'}
AVOID['pizza'] = AVOID['pizza'] | {'macaroni', 'egg', 'potato', 'eggplant'}
for _slug in ('curry', 'tacos', 'burger', 'wraps', 'burritos', 'quesadillas', 'kabobs', 'meatballs'):
    AVOID[_slug] = AVOID[_slug] | set('bean beans pea peas falafel aubergine zucchini spinach potato squash catfish '
                                      'trout barramundi snapper salad'.split())
AVOID['stir-fry'] = AVOID['stir-fry'] | {'cabbage', 'broccoli', 'rice', 'noodle'}

# ch.90 types (written by Claude from the chosen photos): only clear contradictions; a recipe
# left out here still gets its category photo.
AVOID.update({
    'pie': SAVOURY | set('cream chocolate lemon key meringue pumpkin pecan'.split()),
    'tart': SAVOURY | {'chocolate', 'lemon'},
    'bars': SAVOURY | set('chocolate granola protein energy cereal'.split()),
    'pudding': SAVOURY | {'chocolate', 'yorkshire', 'black', 'blood'},
    'crisp': SAVOURY,
    'frosting': SAVOURY | {'chocolate'},
    'jam': SAVOURY | {'pepper', 'jalapeno', 'hot', 'wine'},
    'fudge-candy': SAVOURY,
    'salad': SEAFOOD | POULTRY | RED_MEAT | FRUIT | set(
        'pasta potato macaroni egg eggs rice bean beans noodle quinoa tuna jello jell cookie candy snicker '
        'snickers taco lime lemon sherbet molded mold congealed'.split()),
    'dressing': {'cornbread', 'bread', 'turkey', 'stuffing', 'oyster', 'sausage'},
    'sauce': FRUIT | set('chocolate caramel fudge butterscotch vanilla custard rum brandy'.split()),
    'salsa': FRUIT,
    'chicken': {'vegan', 'vegetarian', 'mock', 'tofu', 'faux'},
    'rolls': SEAFOOD | POULTRY | RED_MEAT | FRUIT | set(
        'spring egg sushi cabbage cinnamon sweet pinwheel lettuce summer jelly chocolate'.split()),
    'eggs': set('easter deviled scotch pickled benedict chocolate stuffed no free cookie cookies cake'.split()),
    'roast': MEATLESS | POULTRY | SEAFOOD | {'pork', 'nut', 'lentil'},
    'gratin': SEAFOOD | {'broccoli', 'cauliflower', 'zucchini', 'fennel'},
    'stroganoff': MEATLESS | POULTRY | SEAFOOD,
})

# ch.92 (written by Claude): words that say what a dish is. A category photo is skipped
# when the name has one of them that the photo does not show (CATEGORY_SHOWS), and a
# similar-name photo must not add a dish form or a meat that the name does not have.
DRINK = set('drink drinks martini martinis cocktail cocktails cooler coolers shake shakes shooter shooters lemonade '
            'latte coffee cocoa margarita margaritas sangria liqueur wine beer juice mojito daiquiri toddy nog '
            'eggnog soda spritzer punch smoothie smoothies tea frappe float slush slushie cider mocha cappuccino '
            'espresso milkshake colada sour'.split())
SWEET = set('cookie cookies candy candies bark treats balls brownie brownies fudge compote chocolate caramel '
            'frosting glaze icing sorbet gelato cake cakes pie pies tart tarts pudding custard brulee mousse '
            'truffles toffee brittle cupcake cupcakes cheesecake cobbler crisp crumble jumbles squares bars '
            'dessert meringue macaroons doughnuts donuts baklava trifle'.split())
BAKED = set('bread breads scone scones bagel bagels toast toasts biscuits rolls buns muffin muffins pancakes '
            'pancake waffles waffle crepes focaccia loaf parathas tortillas'.split())
FORM = set('salad salads soup soups stew stews chili chowder gumbo bisque curry casserole pizza sandwich '
           'sandwiches burger burgers wrap wraps tacos burritos fajitas pasta spaghetti linguine lasagna noodles '
           'noodle macaroni shells vermicelli fettuccine penne ravioli risotto rice omelet omelette omlet '
           'frittata quiche eggs egg sauce dip spread dressing marinade relish chutney salsa jam jelly nuts '
           'almonds pecans walnuts peanuts pickles bouillabaisse polenta spaetzle'.split())
MEATS = SEAFOOD | POULTRY | RED_MEAT | set('meatball meatballs brisket ribs tenderloin chops roast tilapia sole trout '
                                           'catfish swordfish mahi snapper bass flounder haddock anchovy anchovies '
                                           'sardines pancetta prosciutto salami'.split())
VEG = set('corn potato potatoes carrot carrots asparagus zucchini eggplant cabbage cauliflower spinach mushroom '
          'mushrooms squash pumpkin peppers tomato tomatoes beets kale peas lentils lentil chickpeas celery '
          'cucumber bean beans'.split())
# A similar-name photo may not add a FAMILY or VEG word; both count against category photos.
FAMILY = DRINK | SWEET | BAKED | FORM | MEATS | FRUIT | {'tofu', 'tempeh'}
# What each category photo shows (looked at by Claude); other FAMILY words in the name conflict with it.
CATEGORY_SHOWS = {
    'category-main-dish': set('rice beans bean vegetables vegetable veggies veggie broccoli carrot carrots'.split()),
    'category-dessert': set('cake cakes chocolate dessert'.split()),
    'category-condiment': set('jam jelly preserves marmalade relish chutney'.split()),
    'category-appetizer': set('dip dips vegetables vegetable veggies veggie sausage sausages carrot carrots '
                              'celery cucumber'.split()),
    'category-beverage': set('drink drinks juice smoothie smoothies cooler coolers punch shake shakes'.split()) | FRUIT,
    'category-soup': set('soup soups vegetable vegetables carrot carrots potato potatoes'.split()),
    'category-side-dish': set('vegetables vegetable veggies veggie roast carrot carrots potato potatoes'.split()),
    'category-breakfast': set('pancakes pancake'.split()),
    'category-salad': set('salad salads peas tomato tomatoes spinach corn'.split()),
    'category-bread': set('bread breads loaf'.split()),
}
# Words left out when names are compared: they do not say what the dish looks like.
FILLER = set('a an the and of with in on for to my our your best easy easiest quick quicker simple super homemade '
             'home style ii iii iv v i recipe recipes s low fat free great good delicious yummy grandma grandmas '
             'mom moms mama nana aunt old fashioned ever perfect favorite famous ultimate really very basic '
             'classic my new copycat secret rachael rachel ray ina garten emeril paula deen crock pot slow '
             'cooker skinny light lite healthy healthier minute minutes no ala la de'.split())
# The pork tenderloin photo for "beef tenderloin" (found while writing ch.92).
AVOID['pork-tenderloin'] = AVOID.get('pork-tenderloin', set()) | {'beef', 'venison', 'elk', 'tuna', 'ahi', 'lamb'}
# Cosine of the name TF-IDF vectors (ch.92); below it a category photo stays. PHOTO_SIMILAR_MIN to try others.
SIMILAR_MIN = float(os.environ.get('PHOTO_SIMILAR_MIN', '0.5'))
# ch.92 (user chose option A): look for a similar name for every recipe left, not only the ones whose
# name conflicts with the category photo; PHOTO_SIMILAR_FOR=conflict rebuilds the first ch.92 file (v1).
SIMILAR_FOR_ALL = os.environ.get('PHOTO_SIMILAR_FOR', 'all') == 'all'


def dish_type_anywhere(key: str, phrases: dict[str, dict], nouns: set[str]) -> dict | None:
    """ch.92: a dish type named anywhere in the name ("chicken salad ala low fat").

    Longer phrases first, then the later one. The words before it must pass the same
    checks as dish_type; the words after it must not have a word the type's photo
    contradicts, and, up to a "with"/"for"..., no other dish word ("salmon and feta salad").
    """
    words = key.split()
    for size in range(min(MAX_WORDS, len(words)), 0, -1):
        for start in range(len(words) - size, -1, -1):
            found = phrases.get(' '.join(words[start:start + size]))
            if not found:
                continue
            before, after = set(words[:start]), words[start + size:]
            head = []
            for word in after:
                if word in SOMETHING_ELSE:
                    break
                head.append(word)
            avoid = AVOID.get(found['slug'], set())
            if before & (avoid | SOMETHING_ELSE) or set(after) & avoid or set(head) & nouns:
                continue
            return found
    return None


def category_fits(key: str, slug: str) -> bool:
    """ch.92: False when the name has a dish word the category photo does not show."""
    return not (set(key.split()) & (FAMILY | VEG)) - CATEGORY_SHOWS.get(slug, set())


def content_words(key: str) -> list[str]:
    return [word for word in key.split() if word not in FILLER and len(word) > 1]


def similar_ok(query: list[str], donor: list[str]) -> bool:
    """ch.92: the donor photo may not show a dish form or a meat the name lacks, and keeps its last dish word."""
    query_set, donor_set = set(query), set(donor)
    if (donor_set & ((FAMILY | VEG) - {'tofu', 'tempeh'})) - query_set:
        return False
    named = [word for word in query if word in FAMILY]
    return not named or named[-1] in donor_set


def dish_type(key: str, phrases: dict[str, dict]) -> dict | None:
    """The type of the longest matching ending whose photo is not misleading for the name."""
    words = key.split()
    for size in range(min(MAX_WORDS, len(words)), 0, -1):
        ending = words[-size:]
        found = phrases.get(' '.join(ending))
        # Words of the matched phrase itself say what the dish is ("potato salad").
        before = set(words[:-size])
        if found and not before & (AVOID.get(found['slug'], set()) | SOMETHING_ELSE):
            return found
    return None


TIERS = ('dishType', 'dishTypeAnywhere', 'categoryPhoto', 'categoryConflictKept')
# PHOTO_STEPS=ch90 rebuilds the ch.90 file (no ch.92 steps).
CH90 = os.environ.get('PHOTO_STEPS', 'ch92') == 'ch90'


def _quantiles(values):
    ordered = sorted(values)
    return [ordered[int(q * (len(ordered) - 1))] for q in (0, 0.1, 0.5, 0.9)]


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    stats_path = Path(sys.argv[1])
    if stats_path.exists():
        raise SystemExit(f'{stats_path} exists; choose another name')
    start = time.time()

    catalogue, _copies = load_catalogue()
    own = {}
    for name in ('recipe_enrichment.csv', 'recipes_extended.csv'):
        frame = pd.read_csv(PROCESSED / name, usecols=['id', 'image_url']).dropna()
        own.update({int(i): url for i, url in zip(frame['id'], frame['image_url']) if url.startswith('https://')})
    rated = pd.read_csv(PROCESSED / 'recipes_extended.csv', usecols=['id', 'n_ratings'])
    ratings = Counter({int(i): int(n) for i, n in zip(rated['id'], rated['n_ratings'])})
    interactions = pd.read_csv(PROCESSED / 'interactions_processed.csv', usecols=['recipe_id'])
    ratings.update({int(i): int(n) for i, n in interactions['recipe_id'].value_counts().items()
                    if int(i) not in ratings})
    del rated, interactions

    dishes = json.loads(DISHES.read_text(encoding='utf-8')) if DISHES.exists() else []
    unknown = sorted(set(AVOID) - {dish['slug'] for dish in dishes})
    assert not dishes or not unknown, unknown
    phrases: dict[str, dict] = {}
    for dish in dishes:
        for phrase in dish['phrases']:
            assert normalized_name(phrase) == phrase and len(phrase.split()) <= MAX_WORDS, phrase
            assert phrase not in phrases, phrase
            phrases[phrase] = dish

    by_category = {dish['category']: dish for dish in dishes if dish.get('category')}
    recipes = [(int(i), display_name(n), normalized_name(display_name(n)), bool(k), str(c))
               for i, n, k, c in zip(catalogue['id'], catalogue['name'], catalogue['kaggle'], catalogue['category'])]
    donors: dict[str, tuple[int, int, str]] = {}
    for recipe_id, name, key, _kaggle, _category in recipes:
        if key and recipe_id in own:
            rank = (-ratings[recipe_id], recipe_id, name)
            if key not in donors or rank < donors[key]:
                donors[key] = rank

    rows = []
    pending: list = []
    similar_pairs: list = []
    nouns = FAMILY | {phrase for phrase in phrases if ' ' not in phrase}

    def add_dish(recipe_id, name, dish, count, tier):
        rows.append((recipe_id, dish['file'], 'dish_type', dish['title'], dish['author'], dish['license'],
                     dish['licenseUrl'] or None, dish['pageUrl']))
        count[tier] += 1
        by_dish[dish['slug']] += 1
        tier_dish[tier][dish['slug']] += 1
        samples.setdefault(dish['slug'], []).append(name)
    counts = {'raw': Counter(), 'kaggle': Counter()}
    by_dish: Counter = Counter()
    tier_dish: dict[str, Counter] = {tier: Counter() for tier in TIERS}
    samples: dict[str, list[str]] = {}
    for recipe_id, name, key, kaggle, category in recipes:
        count = counts['kaggle' if kaggle else 'raw']
        count['recipes'] += 1
        if recipe_id in own:
            count['ownPhoto'] += 1
            continue
        donor = donors.get(key)
        if donor:
            _rank, donor_id, donor_name = donor
            rows.append((recipe_id, own[donor_id], 'same_name', donor_name, None, None, None,
                         f'/recipes/{donor_id}'))
            count['sameName'] += 1
            continue
        dish = dish_type(key, phrases)
        if dish:
            add_dish(recipe_id, name, dish, count, 'dishType')
            continue
        dish = None if CH90 else dish_type_anywhere(key, phrases, nouns)
        if dish:
            add_dish(recipe_id, name, dish, count, 'dishTypeAnywhere')
            continue
        dish = by_category.get(category) or by_category.get('main_dish')
        if dish and (CH90 or (not SIMILAR_FOR_ALL and category_fits(key, dish['slug']))):
            add_dish(recipe_id, name, dish, count, 'categoryPhoto')
            continue
        if dish:
            pending.append((recipe_id, name, key, dish, count))
            continue
        count['noPhoto'] += 1

    # ch.92: the name conflicts with its category photo: the photo of the recipe with the most
    # similar name (TF-IDF of words and word pairs, names with an own photo), else the category photo.
    similar_scores = []
    if pending:
        from sklearn.feature_extraction.text import TfidfVectorizer
        donor_keys = sorted(donors)
        donor_words = [content_words(key) for key in donor_keys]
        vectorizer = TfidfVectorizer(analyzer=lambda words: words + [' '.join(pair) for pair in zip(words, words[1:])],
                                     sublinear_tf=True, dtype='float32')
        # Fitted on the query names too, so a word no donor has still counts ("apple cartwheels").
        vectorizer.fit(donor_words + [content_words(key) for _id, _name, key, _dish, _count in pending])
        donor_matrix = vectorizer.transform(donor_words).T.tocsr()
        for begin in range(0, len(pending), 500):
            chunk = pending[begin:begin + 500]
            query_words = [content_words(key) for _id, _name, key, _dish, _count in chunk]
            scores = (vectorizer.transform(query_words) @ donor_matrix).tocsr()
            for row, (recipe_id, name, key, dish, count) in enumerate(chunk):
                first, last = scores.indptr[row], scores.indptr[row + 1]
                order = scores.indices[first:last][(-scores.data[first:last]).argsort(kind='stable')]
                values = sorted(scores.data[first:last], reverse=True)
                picked = None
                for column, value in zip(order[:50], values[:50]):
                    if value < SIMILAR_MIN:
                        break
                    if similar_ok(query_words[row], donor_words[column]):
                        picked = (donor_keys[column], float(value))
                        break
                if picked:
                    _rank, donor_id, donor_name = donors[picked[0]]
                    rows.append((recipe_id, own[donor_id], 'similar_name', donor_name, None, None, None,
                                 f'/recipes/{donor_id}'))
                    count['similarName'] += 1
                    similar_scores.append(picked[1])
                    if len(similar_pairs) < 4000:
                        similar_pairs.append([name, donor_name, round(picked[1], 3)])
                elif category_fits(key, dish['slug']):
                    add_dish(recipe_id, name, dish, count, 'categoryPhoto')
                else:
                    add_dish(recipe_id, name, dish, count, 'categoryConflictKept')

    temp = OUT.with_suffix('.tmp')
    temp.unlink(missing_ok=True)
    database = sqlite3.connect(temp)
    database.execute('CREATE TABLE photos (id INTEGER PRIMARY KEY, url TEXT NOT NULL, kind TEXT NOT NULL, '
                     'title TEXT, author TEXT, license TEXT, license_url TEXT, page_url TEXT)')
    database.executemany('INSERT INTO photos VALUES (?, ?, ?, ?, ?, ?, ?, ?)', rows)
    database.commit()
    database.close()
    os.replace(temp, OUT)

    total = sum(counts.values(), Counter())

    def describe(count: Counter) -> dict:
        result = {}
        for key in ('recipes', 'ownPhoto', 'sameName') + TIERS + ('similarName', 'noPhoto'):
            result[key] = count[key]
            if key != 'recipes':
                result[key + 'Share'] = share(count[key], count['recipes'])
        return result

    rng = random.Random(42)
    stats = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/preprocessing/build_photo_fallbacks.py',
        'outputBytes': OUT.stat().st_size,
        'note': 'sameName, dishType and categoryPhoto (served as kind dish_type) photos do not show the recipe '
                'itself; whether a dish photo suits each name was '
                'not labelled. dishSamples has up to 8 random names per dish type (seed 42) to read through.',
        'dishTypes': len(dishes) - len(by_category),
        'categoryPhotos': len(by_category),
        'typesWithAvoidedWords': len(AVOID),
        'dishLicences': dict(Counter(dish['license'] for dish in dishes)),
        'all': describe(total),
        'raw': describe(counts['raw']),
        'kaggle': describe(counts['kaggle']),
        'steps': 'ch90' if CH90 else 'ch92',
        'similarMinCosine': None if CH90 else SIMILAR_MIN,
        'similarFor': None if CH90 else ('all' if SIMILAR_FOR_ALL else 'conflict'),
        'similarCosine': {q: round(float(v), 3) for q, v in zip(
            ('min', 'p10', 'median', 'p90'), _quantiles(similar_scores))} if similar_scores else None,
        'recipesByDishType': dict(by_dish.most_common()),
        'recipesByTierAndDish': {tier: dict(c.most_common()) for tier, c in tier_dish.items()},
        'similarNameSamples': random.Random(7).sample(similar_pairs, min(60, len(similar_pairs))),
        'dishSamples': {slug: rng.sample(names, min(8, len(names))) for slug, names in sorted(samples.items())},
        'seconds': round(time.time() - start, 1),
    }
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: v for k, v in stats.items() if k != 'dishSamples'}, ensure_ascii=False, indent=1))
    for slug, names in stats['dishSamples'].items():
        print(slug, '|', ' ; '.join(names))


if __name__ == '__main__':
    main()
