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
Neither shows the recipe itself, so clients must label them as illustrations.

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

    recipes = [(int(i), display_name(n), normalized_name(display_name(n)), bool(k))
               for i, n, k in zip(catalogue['id'], catalogue['name'], catalogue['kaggle'])]
    donors: dict[str, tuple[int, int, str]] = {}
    for recipe_id, name, key, _kaggle in recipes:
        if key and recipe_id in own:
            rank = (-ratings[recipe_id], recipe_id, name)
            if key not in donors or rank < donors[key]:
                donors[key] = rank

    rows = []
    counts = {'raw': Counter(), 'kaggle': Counter()}
    by_dish: Counter = Counter()
    samples: dict[str, list[str]] = {}
    for recipe_id, name, key, kaggle in recipes:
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
            rows.append((recipe_id, dish['file'], 'dish_type', dish['title'], dish['author'], dish['license'],
                         dish['licenseUrl'] or None, dish['pageUrl']))
            count['dishType'] += 1
            by_dish[dish['slug']] += 1
            samples.setdefault(dish['slug'], []).append(name)
            continue
        count['noPhoto'] += 1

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
        for key in ('recipes', 'ownPhoto', 'sameName', 'dishType', 'noPhoto'):
            result[key] = count[key]
            if key != 'recipes':
                result[key + 'Share'] = share(count[key], count['recipes'])
        return result

    rng = random.Random(42)
    stats = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/preprocessing/build_photo_fallbacks.py',
        'outputBytes': OUT.stat().st_size,
        'note': 'sameName and dishType photos do not show the recipe itself; whether a dish photo suits each name was '
                'not labelled. dishSamples has up to 8 random names per dish type (seed 42) to read through.',
        'dishTypes': len(dishes),
        'typesWithAvoidedWords': len(AVOID),
        'dishLicences': dict(Counter(dish['license'] for dish in dishes)),
        'all': describe(total),
        'raw': describe(counts['raw']),
        'kaggle': describe(counts['kaggle']),
        'recipesByDishType': dict(by_dish.most_common()),
        'dishSamples': {slug: rng.sample(names, min(8, len(names))) for slug, names in sorted(samples.items())},
        'seconds': round(time.time() - start, 1),
    }
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: v for k, v in stats.items() if k != 'dishSamples'}, ensure_ascii=False, indent=1))
    for slug, names in stats['dishSamples'].items():
        print(slug, '|', ' ; '.join(names))


if __name__ == '__main__':
    main()
