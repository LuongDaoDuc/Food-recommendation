"""Find and store openly licensed dish photos from Wikimedia Commons (ch.74) or Openverse (ch.90).

Two steps, with a person (or Claude) looking at the pictures in between:

  search  asks the Commons API (default) or, with --openverse, the Openverse API
          (api.openverse.org: Flickr, Commons and other open collections; no key)
          for each dish type and downloads up to 4 (Openverse: 8) small
          candidates whose licence is CC0, public domain, CC BY or CC BY-SA and
          whose author is given, plus contact sheets to look at
  select  stores the chosen ones in Frontend/public/dish-photos/ and writes
          dish_photos.json (phrases, file, title, author, licence, page)

Only the dish words are sent. A dish type matches a recipe when its name ENDS
with one of the type's phrases; build_photo_fallbacks.py uses the longest one.
Types that look too different from recipe to recipe (sauce, dip, chicken,
salad, pie, pasta, noodles, ...) are left out on purpose, and so are types
without a fitting photo (jam, salsa, casserole).

Usage (repo root):
  venv\\Scripts\\python ML/src/preprocessing/fetch_dish_photos.py search <work folder> [--openverse] [slug ...]
  venv\\Scripts\\python ML/src/preprocessing/fetch_dish_photos.py select <work folder> <choices.json>
choices.json: {"slug": candidate number (0-3, Openverse 0-7)}; a type that is left out gets no photo.
"keep" keeps the type's current entry and file in dish_photos.json (ch.90: only some types
are searched again). Each work folder holds one search: do not mix Commons and Openverse candidates in it.
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
from io import BytesIO
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[3]
PHOTO_DIR = ROOT / 'Frontend' / 'public' / 'dish-photos'
RESULT = Path(__file__).with_name('dish_photos.json')
API = 'https://commons.wikimedia.org/w/api.php'
OPENVERSE = 'https://api.openverse.org/v1/images/'
AGENT = 'dish-photo-search/1.0'
ALLOWED = re.compile(r'^(?:CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)? \d\.\d(?: [a-z]{2})?)$', re.I)
CANDIDATES = 4
OPENVERSE_CANDIDATES = 8
# Openverse licence codes -> the short names Commons uses (and dish_photos.json keeps).
OPENVERSE_LICENCES = {'cc0': 'CC0 1.0', 'pdm': 'Public domain', 'by': 'CC BY', 'by-sa': 'CC BY-SA'}
PAUSE = 1.0
SIZE = (640, 480)

# slug: (search words, name endings)
TYPES: dict[str, tuple[str, list[str]]] = {
    'potato-salad': ('potato salad', ['potato salad']),
    'pasta-salad': ('pasta salad', ['pasta salad', 'macaroni salad']),
    'fruit-salad': ('fruit salad', ['fruit salad']),
    'chicken-salad': ('chicken salad lettuce', ['chicken salad']),
    'bean-salad': ('bean salad', ['bean salad']),
    'coleslaw': ('coleslaw', ['coleslaw', 'slaw', 'cole slaw']),
    'soup': ('vegetable soup bowl', ['soup', 'soups', 'vegetable soup']),
    'chicken-soup': ('chicken soup', ['chicken soup', 'chicken noodle soup']),
    'noodle-soup': ('noodle soup bowl', ['noodle soup']),
    'tomato-soup': ('tomato soup bowl', ['tomato soup']),
    'potato-soup': ('cream of potato soup', ['potato soup']),
    'bean-soup': ('white bean soup', ['bean soup']),
    'chowder': ('clam chowder bowl', ['chowder']),
    'stew': ('beef stew', ['stew', 'beef stew']),
    'chili': ('chili con carne bowl', ['chili', 'chilli']),
    'curry': ('curry dish bowl', ['curry', 'curries']),
    'cake': ('cake slice plate', ['cake', 'cakes']),
    'chocolate-cake': ('chocolate cake dessert', ['chocolate cake']),
    'carrot-cake': ('carrot cake', ['carrot cake']),
    'pound-cake': ('pound cake sliced', ['pound cake']),
    'coffee-cake': ('streusel coffee cake', ['coffee cake']),
    'cheesecake': ('cheesecake slice', ['cheesecake', 'cheesecakes']),
    'cupcakes': ('cupcakes frosting', ['cupcakes', 'cupcake']),
    'muffins': ('muffins baked', ['muffins', 'muffin']),
    'apple-pie': ('apple pie', ['apple pie']),
    'pumpkin-pie': ('pumpkin pie slice', ['pumpkin pie']),
    'pecan-pie': ('pecan pie', ['pecan pie']),
    'pot-pie': ('chicken pot pie', ['pot pie', 'pot pies']),
    'shepherds-pie': ("shepherd's pie", ['shepherd s pie', 'shepherds pie', 'cottage pie']),
    'cookies': ('cookies plate baked', ['cookies', 'cookie']),
    'chocolate-chip-cookies': ('chocolate chip cookies', ['chocolate chip cookies', 'chip cookies']),
    'oatmeal-cookies': ('oatmeal cookies', ['oatmeal cookies']),
    'biscotti': ('biscotti almond cantucci', ['biscotti']),
    'brownies': ('brownie dessert', ['brownies', 'brownie']),
    'fudge': ('chocolate fudge squares', ['fudge']),
    'cobbler': ('peach cobbler dessert', ['cobbler']),
    'trifle': ('english trifle', ['trifle']),
    'mousse': ('chocolate mousse dessert', ['mousse']),
    'bread-pudding': ('bread pudding dessert', ['bread pudding']),
    'rice-pudding': ('arroz con leche', ['rice pudding']),
    'ice-cream': ('vanilla ice cream dessert', ['ice cream']),
    'sorbet': ('sorbet scoops', ['sorbet']),
    'bread': ('homemade bread loaf', ['bread', 'breads']),
    'banana-bread': ('banana bread', ['banana bread']),
    'cornbread': ('cornbread', ['cornbread', 'corn bread']),
    'biscuits': ('buttermilk biscuits', ['biscuits']),
    'scones': ('scones', ['scones', 'scone']),
    'pancakes': ('pancakes maple syrup breakfast', ['pancakes', 'pancake']),
    'waffles': ('waffles plate', ['waffles', 'waffle']),
    'crepes': ('crêpes plate', ['crepes', 'crepe']),
    'french-toast': ('french toast plate', ['french toast']),
    'granola': ('granola bowl', ['granola']),
    'omelet': ('omelette plate', ['omelet', 'omelette', 'omelets']),
    'frittata': ('frittata', ['frittata']),
    'quiche': ('quiche', ['quiche', 'quiches']),
    'macaroni-and-cheese': ('macaroni and cheese', ['macaroni and cheese', 'mac and cheese', 'macaroni cheese', 'mac n cheese']),
    'lasagna': ('lasagne plate', ['lasagna', 'lasagne', 'lasagnas']),
    'spaghetti': ('spaghetti tomato sauce plate', ['spaghetti']),
    'risotto': ('risotto plate', ['risotto']),
    'fried-rice': ('fried rice plate', ['fried rice']),
    'pilaf': ('pilaf', ['pilaf']),
    'couscous': ('couscous vegetables', ['couscous']),
    'stir-fry': ('stir fry vegetables wok', ['stir fry']),
    'pizza': ('pizza whole baked', ['pizza', 'pizzas']),
    'sandwich': ('sandwich plate', ['sandwich', 'sandwiches']),
    'burger': ('hamburger plate', ['burger', 'burgers', 'hamburgers']),
    'wraps': ('tortilla wrap sandwich', ['wraps', 'wrap']),
    'tacos': ('tacos plate', ['tacos', 'taco']),
    'burritos': ('burrito plate', ['burritos', 'burrito']),
    'quesadillas': ('quesadilla plate', ['quesadillas', 'quesadilla']),
    'enchiladas': ('enchiladas plate', ['enchiladas']),
    'meatballs': ('meatballs dish', ['meatballs']),
    'meatloaf': ('meatloaf slices', ['meatloaf', 'meat loaf']),
    'pork-chops': ('grilled pork chop', ['pork chops', 'pork chop']),
    'steak': ('grilled steak plate', ['steak', 'steaks']),
    'ribs': ('barbecue pork ribs', ['ribs']),
    'pot-roast': ('pot roast beef', ['pot roast']),
    'fried-chicken': ('fried chicken pieces', ['fried chicken']),
    'chicken-wings': ('buffalo wings plate', ['chicken wings', 'wings']),
    'kabobs': ('shish kebab skewers grilled', ['kabobs', 'kebabs', 'skewers', 'kabob']),
    'mashed-potatoes': ('mashed potatoes bowl', ['mashed potatoes']),
    'baked-beans': ('baked beans dish', ['baked beans']),
    'hummus': ('hummus plate', ['hummus']),
    'guacamole': ('guacamole bowl', ['guacamole']),
    'pesto': ('pesto genovese', ['pesto']),
    'smoothie': ('fruit smoothie glass', ['smoothie', 'smoothies']),
}

# ch.90 (user: every recipe without a photo must get an illustration): broad types left out in
# ch.74 and the most common name endings of recipes still without a photo, searched on Openverse.
TYPES_CH90: dict[str, tuple[str, list[str]]] = {
    'sauce': ('sauce bowl', ['sauce', 'sauces']),
    'tomato-sauce': ('tomato sauce', ['tomato sauce', 'spaghetti sauce', 'pasta sauce', 'marinara sauce', 'marinara']),
    'bbq-sauce': ('barbecue sauce', ['barbecue sauce', 'bbq sauce', 'barbeque sauce']),
    'salad': ('green salad bowl', ['salad', 'salads']),
    'casserole': ('casserole dish baked', ['casserole', 'casseroles', 'bake', 'hotdish']),
    'chicken': ('baked chicken dinner', ['chicken', 'chicken breasts', 'chicken breast', 'chicken thighs']),
    'pie': ('fruit pie slice', ['pie', 'pies']),
    'dip': ('dip bowl chips', ['dip', 'dips']),
    'dressing': ('salad dressing', ['dressing', 'salad dressing', 'vinaigrette']),
    'bars': ('dessert bars squares', ['bars', 'squares', 'bar']),
    'rice': ('rice bowl', ['rice']),
    'potatoes': ('roasted potatoes', ['potatoes']),
    'sweet-potatoes': ('sweet potatoes baked', ['sweet potatoes', 'yams']),
    'pasta': ('pasta dish', ['pasta']),
    'salsa': ('salsa bowl', ['salsa']),
    'pudding': ('pudding dessert', ['pudding', 'puddings']),
    'rolls': ('dinner rolls', ['rolls', 'buns', 'dinner rolls']),
    'green-beans': ('green beans', ['green beans', 'string beans']),
    'spread': ('spread bread', ['spread']),
    'frosting': ('frosting', ['frosting', 'icing']),
    'punch': ('punch bowl drink', ['punch']),
    'tart': ('fruit tart', ['tart', 'tarts']),
    'stuffing': ('stuffing thanksgiving', ['stuffing']),
    'mushrooms': ('sauteed mushrooms', ['mushrooms']),
    'shrimp': ('shrimp dish', ['shrimp', 'prawns']),
    'salmon': ('salmon fillet', ['salmon']),
    'fish': ('fish fillet plate', ['fish', 'tilapia', 'halibut', 'cod']),
    'vegetables': ('roasted vegetables', ['vegetables', 'veggies']),
    'eggs': ('scrambled eggs', ['eggs', 'scrambled eggs']),
    'deviled-eggs': ('deviled eggs', ['deviled eggs']),
    'roast': ('roast beef sliced', ['roast', 'beef roast', 'prime rib']),
    'pork-tenderloin': ('pork tenderloin', ['pork tenderloin', 'tenderloin']),
    'gratin': ('potato gratin', ['gratin', 'au gratin', 'scalloped potatoes']),
    'crisp': ('apple crisp', ['crisp', 'crumble']),
    'jam': ('jam jar', ['jam', 'jelly', 'preserves', 'marmalade']),
    'tea': ('iced tea glass', ['tea', 'iced tea']),
    'stroganoff': ('beef stroganoff', ['stroganoff']),
    'sloppy-joes': ('sloppy joe sandwich', ['sloppy joes', 'sloppy joe']),
    'souffle': ('souffle', ['souffle', 'souffles']),
    'fudge-candy': ('homemade candy', ['candy', 'truffles', 'toffee', 'brittle']),
}
# Searched but left out, no fitting photo found on Commons or Openverse (their recipes get the
# category photo): beans, gravy, cocktail, noodles, dumplings, shake, lemonade, cheese ball,
# fritters, corn.
TYPES.update(TYPES_CH90)

# ch.90: last resort, one photo per recipe category (the catalogue's category column); no name
# phrases. build_photo_fallbacks.py uses these for recipes that got nothing else.
CATEGORY_TYPES: dict[str, tuple[str, str]] = {
    # category: (slug, search words)
    'main_dish': ('category-main-dish', 'dinner plate meal'),
    'dessert': ('category-dessert', 'dessert plate'),
    'condiment': ('category-condiment', 'condiments jars'),
    'appetizer': ('category-appetizer', 'appetizers platter'),
    'beverage': ('category-beverage', 'fruit juice glasses'),
    'soup': ('category-soup', 'bowl of vegetable soup'),
    'side_dish': ('category-side-dish', 'side dish vegetables'),
    'breakfast': ('category-breakfast', 'breakfast plate'),
    'salad': ('category-salad', 'mixed salad'),
    'bread': ('category-bread', 'sliced bread loaf'),
}
# 'other' (81,346 recipes without a photo in ch.90) has no photo of its own: no general one was
# found, so build_photo_fallbacks.py gives it the main_dish photo.
TYPES.update({slug: (words, []) for slug, words in CATEGORY_TYPES.values()})

# ch.90: plainer words for Openverse, whose Flickr tags are loose; other types use TYPES.
OPENVERSE_WORDS = {
    'cake': 'vanilla cake', 'cheesecake': 'new york cheesecake', 'pizza': 'pizza',
    'cookies': 'cookies',
}


def fetch(url: str, attempts: int = 4, timeout: int = 40) -> bytes:
    for attempt in range(attempts):
        time.sleep(PAUSE * (1 + 4 * attempt))
        try:
            with urlopen(Request(url, headers={'User-Agent': AGENT}), timeout=timeout) as response:
                return response.read()
        except OSError as error:
            # HTTP 429/5xx and network errors are OSError too; wait longer, then give up.
            if attempt == attempts - 1:
                raise
            print('  retry', error)
    raise AssertionError('unreachable')


def plain(value) -> str:
    """Commons metadata is HTML; keep its text."""
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', value or ''))).strip()


def openverse_candidates(folder: Path, slug: str, words: str) -> list[dict]:
    """Up to OPENVERSE_CANDIDATES photos for one dish type, under the same rules as Commons."""
    query = urlencode({
        'q': words, 'license': ','.join(OPENVERSE_LICENCES), 'extension': 'jpg', 'aspect_ratio': 'wide',
        'page_size': 20,  # anonymous clients may ask for at most 20
    })
    found = []
    for item in json.loads(fetch(f'{OPENVERSE}?{query}')).get('results', []):
        code, version = item.get('license', ''), item.get('license_version') or ''
        licence = OPENVERSE_LICENCES.get(code, '')
        if code in ('by', 'by-sa'):
            licence = f'{licence} {version}'.strip()
        author = plain(item.get('creator'))
        width, height = item.get('width') or 0, item.get('height') or 0
        if (not ALLOWED.match(licence) or not author or len(author) > 120 or not item.get('foreign_landing_url')
                or width < 800 or not height or not 1.1 <= width / height <= 1.9):
            continue
        number = len(found)
        # Openverse links to photos on other sites, some gone or refusing (Flickr 502): then the copy
        # Openverse itself serves, at full size. Each is tried once.
        data = None
        for url in (item['url'], item.get('thumbnail') and f"{item['thumbnail']}?full_size=true"):
            if not url:
                continue
            try:
                data = fetch(url, attempts=1, timeout=15)
                break
            except OSError as error:
                print('  failed', item.get('title'), error)
        if data is None:
            continue
        try:
            with Image.open(BytesIO(data)) as image:
                image = ImageOps.exif_transpose(image).convert('RGB')
                # The sizes Openverse gives are not always the file's: check the file too.
                if image.width < 800 or not 1.1 <= image.width / image.height <= 1.9:
                    print('  skipped', item.get('title'), image.size)
                    continue
                # Only a small copy is kept for looking at; select() makes the final 640x480 one.
                ImageOps.contain(image, SIZE).save(folder / f'{slug}-{number}.jpg', quality=90)
        except (OSError, ValueError) as error:
            print('  skipped', item.get('title'), error)
            continue
        found.append({
            'title': plain(item.get('title')) or 'Untitled', 'author': author, 'license': licence,
            'licenseUrl': (item.get('license_url') or '').rstrip('/'), 'pageUrl': item['foreign_landing_url'],
            'source': item.get('source') or item.get('provider') or '',
        })
        if len(found) == OPENVERSE_CANDIDATES:
            break
    return found


def search(folder: Path, only: list[str], openverse: bool = False) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    index_path = folder / 'candidates.json'
    index = json.loads(index_path.read_text(encoding='utf-8')) if index_path.exists() else {}
    for slug, (words, _phrases) in TYPES.items():
        if (only and slug not in only) or (not only and slug in index):
            continue
        if openverse:
            index[slug] = openverse_candidates(folder, slug, OPENVERSE_WORDS.get(slug, words))
            index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8')
            print(slug, len(index[slug]), flush=True)
            continue
        query = urlencode({
            'action': 'query', 'format': 'json', 'generator': 'search', 'gsrnamespace': 6, 'gsrlimit': 20,
            'gsrsearch': f'{words} filetype:bitmap', 'prop': 'imageinfo',
            'iiprop': 'url|size|mime|extmetadata', 'iiurlwidth': 640,
        })
        pages = json.loads(fetch(f'{API}?{query}')).get('query', {}).get('pages', {}).values()
        found = []
        for page in sorted(pages, key=lambda p: p['index']):
            info = (page.get('imageinfo') or [{}])[0]
            meta = {key: plain(str(value.get('value', ''))) for key, value in info.get('extmetadata', {}).items()}
            licence, author = meta.get('LicenseShortName', ''), meta.get('Artist', '')
            if (info.get('mime') != 'image/jpeg' or not ALLOWED.match(licence) or not author or len(author) > 120
                    or info['width'] < 800 or not 1.1 <= info['width'] / info['height'] <= 1.9):
                continue
            number = len(found)
            try:
                (folder / f'{slug}-{number}.jpg').write_bytes(fetch(info['thumburl']))
            except OSError as error:
                print('  skipped', page['title'], error)
                continue
            found.append({
                'title': page['title'].removeprefix('File:').rsplit('.', 1)[0], 'author': author,
                'license': licence, 'licenseUrl': meta.get('LicenseUrl', ''), 'pageUrl': info['descriptionurl'],
            })
            if len(found) == CANDIDATES:
                break
        index[slug] = found
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8')
        print(slug, len(found), flush=True)
    sheets(folder, index, only)


def sheets(folder: Path, index: dict, only: list[str]) -> None:
    """Contact sheets: one row per dish type, its candidates from 0 up."""
    slugs = [slug for slug in TYPES if index.get(slug) and (not only or slug in only)]
    width, height, per_sheet = 240, 180, 8
    columns = max((len(index[slug]) for slug in slugs), default=CANDIDATES)
    for start in range(0, len(slugs), per_sheet):
        rows = slugs[start:start + per_sheet]
        sheet = Image.new('RGB', (columns * width, len(rows) * (height + 16)), 'white')
        draw = ImageDraw.Draw(sheet)
        for row, slug in enumerate(rows):
            top = row * (height + 16)
            draw.text((4, top + 2), slug, fill='black')
            for number in range(len(index[slug])):
                with Image.open(folder / f'{slug}-{number}.jpg') as image:
                    tile = ImageOps.fit(image.convert('RGB'), (width - 4, height - 4))
                sheet.paste(tile, (number * width, top + 16))
                draw.text((number * width + 110, top + 2), str(number), fill='red')
        sheet.save(folder / f'sheet-{start // per_sheet:02d}{"-again" if only else ""}.png')


def select(folder: Path, choices_path: Path) -> None:
    index = json.loads((folder / 'candidates.json').read_text(encoding='utf-8'))
    choices = json.loads(choices_path.read_text(encoding='utf-8'))
    unknown = sorted(set(choices) - set(TYPES))
    if unknown:
        raise SystemExit(f'unknown dish types: {unknown}')
    current = {item['slug']: item for item in json.loads(RESULT.read_text(encoding='utf-8'))} if RESULT.exists() else {}
    missing = sorted(slug for slug, choice in choices.items() if choice == 'keep' and slug not in current)
    if missing:
        raise SystemExit(f'nothing to keep for: {missing}')
    PHOTO_DIR.mkdir(parents=True, exist_ok=True)
    result = []
    for slug, (_words, phrases) in TYPES.items():
        if slug not in choices:
            continue
        if choices[slug] == 'keep':
            result.append({**current[slug], 'phrases': phrases})  # a kept category entry keeps 'category'
            continue
        chosen = index[slug][choices[slug]]
        with Image.open(BytesIO((folder / f'{slug}-{choices[slug]}.jpg').read_bytes())) as image:
            # Cropped and resized: CC licences ask to say so (the web page does).
            # Saving the new image also leaves out the original's EXIF data.
            ImageOps.fit(ImageOps.exif_transpose(image).convert('RGB'), SIZE).save(
                PHOTO_DIR / f'{slug}.jpg', quality=82, optimize=True, progressive=True)
        category = {cat_slug: cat for cat, (cat_slug, _words) in CATEGORY_TYPES.items()}.get(slug)
        result.append({'slug': slug, 'phrases': phrases, **({'category': category} if category else {}),
                       'file': f'/dish-photos/{slug}.jpg', **chosen})
    RESULT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    size = sum((PHOTO_DIR / f'{item["slug"]}.jpg').stat().st_size for item in result)
    print(len(result), 'photos,', size // 1024, 'KB')


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    command, folder = sys.argv[1], Path(sys.argv[2])
    if command == 'search':
        rest = sys.argv[3:]
        search(folder, [slug for slug in rest if slug != '--openverse'], '--openverse' in rest)
    elif command == 'select':
        select(folder, Path(sys.argv[3]))
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main()
