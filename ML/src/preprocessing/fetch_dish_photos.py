"""Find and store openly licensed dish photos from Wikimedia Commons (ch.74).

Two steps, with a person (or Claude) looking at the pictures in between:

  search  asks the Commons API for each dish type and downloads up to 4 small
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
  venv\\Scripts\\python ML/src/preprocessing/fetch_dish_photos.py search <work folder> [slug ...]
  venv\\Scripts\\python ML/src/preprocessing/fetch_dish_photos.py select <work folder> <choices.json>
choices.json: {"slug": candidate number (0-3)}; a type that is left out gets no photo.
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
AGENT = 'dish-photo-search/1.0'
ALLOWED = re.compile(r'^(?:CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)? \d\.\d(?: [a-z]{2})?)$', re.I)
CANDIDATES = 4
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


def fetch(url: str) -> bytes:
    for attempt in range(4):
        time.sleep(PAUSE * (1 + 4 * attempt))
        try:
            with urlopen(Request(url, headers={'User-Agent': AGENT}), timeout=40) as response:
                return response.read()
        except OSError as error:
            # HTTP 429/5xx and network errors are OSError too; wait longer, then give up.
            if attempt == 3:
                raise
            print('  retry', error)
    raise AssertionError('unreachable')


def plain(value) -> str:
    """Commons metadata is HTML; keep its text."""
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', value or ''))).strip()


def search(folder: Path, only: list[str]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    index_path = folder / 'candidates.json'
    index = json.loads(index_path.read_text(encoding='utf-8')) if index_path.exists() else {}
    for slug, (words, _phrases) in TYPES.items():
        if (only and slug not in only) or (not only and slug in index):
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
    """Contact sheets: one row per dish type, its candidates from 0 to 3."""
    slugs = [slug for slug in TYPES if index.get(slug) and (not only or slug in only)]
    width, height, per_sheet = 240, 180, 8
    for start in range(0, len(slugs), per_sheet):
        rows = slugs[start:start + per_sheet]
        sheet = Image.new('RGB', (CANDIDATES * width, len(rows) * (height + 16)), 'white')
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
    PHOTO_DIR.mkdir(parents=True, exist_ok=True)
    result = []
    for slug, (_words, phrases) in TYPES.items():
        if slug not in choices:
            continue
        chosen = index[slug][choices[slug]]
        with Image.open(BytesIO((folder / f'{slug}-{choices[slug]}.jpg').read_bytes())) as image:
            # Cropped and resized: CC licences ask to say so (the web page does).
            # Saving the new image also leaves out the original's EXIF data.
            ImageOps.fit(ImageOps.exif_transpose(image).convert('RGB'), SIZE).save(
                PHOTO_DIR / f'{slug}.jpg', quality=82, optimize=True, progressive=True)
        result.append({'slug': slug, 'phrases': phrases, 'file': f'/dish-photos/{slug}.jpg', **chosen})
    RESULT.write_text(json.dumps(result, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    size = sum((PHOTO_DIR / f'{item["slug"]}.jpg').stat().st_size for item in result)
    print(len(result), 'photos,', size // 1024, 'KB')


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    command, folder = sys.argv[1], Path(sys.argv[2])
    if command == 'search':
        search(folder, sys.argv[3:])
    elif command == 'select':
        select(folder, Path(sys.argv[3]))
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main()
