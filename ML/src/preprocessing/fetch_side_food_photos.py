"""Openly licensed photos for the side foods (ch.114, user choice: Wikimedia Commons, with credits).

The side foods (USDA SR Legacy, Backend/src/meal-plans/side-foods.data.ts) are plain foods, so one
photo of the food stands for every side food of its group (five kinds of milk share a glass of
milk). The photo shows the food, not the portion or the exact product: the web labels it
"Illustration" and gives its credit.

Same two steps and the same rules as fetch_dish_photos.py (ch.74): Commons only, JPEG, CC0,
public domain, CC BY or CC BY-SA with an author, landscape, at least 800 px wide.

  search  downloads up to 4 candidates per group into <work folder> with contact sheets
  select  stores the chosen ones in Frontend/public/side-food-photos/ and writes
          Frontend/src/sideFoodPhotos.json ({"photos": {group: photo and credit},
          "foods": {side food key: group}})

Usage (repo root):
  venv\\Scripts\\python ML/src/preprocessing/fetch_side_food_photos.py search <work folder> [slug ...]
  venv\\Scripts\\python ML/src/preprocessing/fetch_side_food_photos.py select <work folder> <choices.json>
  venv\\Scripts\\python ML/src/preprocessing/fetch_side_food_photos.py edit <work folder> <edits.json>   (ch.116)
choices.json: {"slug": candidate number (0-3)}; a group left out gets no photo (the web shows none).
Only the food words are sent.
"""
from __future__ import annotations

import json
import re
import sys
import time
from io import BytesIO
from urllib.parse import unquote, urlencode
from pathlib import Path

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_dish_photos as dish  # noqa: E402  (same search and contact sheets)

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / 'Backend' / 'src' / 'meal-plans' / 'side-foods.data.ts'
PHOTO_DIR = ROOT / 'Frontend' / 'public' / 'side-food-photos'
RESULT = ROOT / 'Frontend' / 'src' / 'sideFoodPhotos.json'
SIZE = (320, 240)

# slug: (search words, side food keys). Words changed after the first search gave no fitting
# photo (ch.114): canned-salmon, spinach, herring, grapes (pubs named "Grapes"), yogurt, tilapia; then almonds
# (pecans), amaranth-leaves (other greens), canned-salmon again. Ch.116: two more rounds for the four groups
# without a photo (words below are the last round); only a conch salad came close.
GROUPS: dict[str, tuple[str, list[str]]] = {
    'almond-milk': ('almond milk glass', ['almond_milk']),
    'almonds': ('almond kernels', ['almonds']),
    'amaranth-leaves': ('Amaranthus tricolor leaves', ['amaranth_leaves_cooked']),
    'apple': ('red apple fruit', ['apple']),
    'avocado': ('avocado halved', ['avocado']),
    'butternut-squash': ('roasted butternut squash', ['baked_butternut_squash']),
    'banana': ('bananas fruit', ['banana']),
    'blueberries': ('blueberries', ['blueberries']),
    'broccoli': ('broccoli florets', ['broccoli']),
    'canned-salmon': ('salmon can opened', [
        'canned_chum_salmon_with_bones', 'canned_pink_salmon_boneless', 'canned_pink_salmon_with_bones',
        'canned_sockeye_salmon', 'canned_sockeye_salmon_boneless', 'canned_sockeye_salmon_with_bones', 'salmon',
    ]),
    'peas-and-carrots': ('peas and carrots', ['canned_peas_and_carrots']),
    'spinach': ('boiled spinach', ['canned_spinach', 'frozen_spinach_cooked', 'spinach_cooked']),
    'turnip-greens': ('turnip greens', [
        'canned_turnip_greens', 'fresh_turnip_greens_cooked', 'turnip_greens_cooked', 'turnip_greens_and_turnips_cooked',
    ]),
    'cantaloupe': ('cantaloupe melon sliced', ['cantaloupe']),
    'carrot-sticks': ('carrots', ['carrot']),
    'cashews': ('cashew nuts', ['cashews']),
    'cowpeas': ('cowpeas cooked', ['catjang_cowpeas_cooked']),
    'chia-seeds': ('chia seeds', ['chia_seeds']),
    'salmon-fillet': ('cooked salmon fillet', [
        'atlantic_salmon_cooked', 'coho_salmon_cooked', 'pink_salmon_cooked', 'sockeye_salmon_cooked',
    ]),
    'herring': ('fried herring', ['atlantic_herring_cooked']),
    'collard-greens': ('collard greens', ['collard_greens_cooked', 'fresh_collard_greens_cooked']),
    'conch': ('conch salad', ['conch_cooked']),
    'cottage-cheese': ('cottage cheese bowl', ['cottage_cheese']),
    'cranberry-juice': ('cranberry juice', ['cranberry_juice_unsweetened']),
    'dried-apricots': ('dried apricots', ['dried_apricots']),
    'dried-figs': ('dried figs', ['dried_figs']),
    'edamame': ('edamame', ['edamame']),
    'boiled-egg': ('hard boiled egg', ['egg']),
    'chrysanthemum-greens': ('shungiku', ['garland_chrysanthemum_cooked']),
    'grapes': ('Vitis vinifera grapes fruit', ['grapes']),
    'yogurt': ('plain yogurt', ['greek_yogurt', 'yogurt_lowfat', 'yogurt_d']),
    'guava': ('guava fruit', ['guava']),
    'hazelnuts': ('hazelnuts', ['hazelnuts']),
    'hummus': ('hummus', ['hummus']),
    'kiwifruit': ('kiwifruit sliced', ['kiwi']),
    'lambsquarters': ('Chenopodium album leaves', ['lambsquarters_cooked']),
    'milk': ('cow milk drink', ['low_sodium_milk', 'milk_1pct', 'milk_2', 'milk_skim', 'skim_milk_calcium_added']),
    'mackerel': ('canned mackerel', ['mackerel_canned']),
    'mango': ('mango fruit', ['mango']),
    'mozzarella': ('mozzarella cheese', ['mozzarella']),
    'komatsuna': ('komatsuna', ['mustard_spinach_tendergreen']),
    'orange': ('orange fruit', ['orange']),
    'orange-juice': ('fresh orange juice', ['orange_juice_ade', 'orange_juice_d']),
    'rockfish': ('grilled rockfish', ['pacific_rockfish_cooked']),
    'papaya': ('papaya fruit', ['papaya']),
    'peach': ('peach fruit', ['peach']),
    'peanuts': ('peanuts', ['peanuts']),
    'pear': ('pear fruit', ['pear']),
    'pineapple': ('pineapple sliced', ['pineapple']),
    'portobello': ('portobello mushroom', ['portabella_uv', 'portabella_uv_grilled']),
    'prunes': ('prunes dried plums', ['prunes']),
    'pumpkin-seeds': ('pumpkin seeds pepitas', ['pumpkin_seeds']),
    'red-pepper': ('red bell pepper', ['red_pepper']),
    'sardines': ('canned sardines', ['sardines']),
    'smoked-salmon': ('smoked salmon', ['smoked_salmon']),
    'soy-milk': ('soy milk glass', ['soy_milk_enhanced', 'soymilk']),
    'strawberries': ('strawberries', ['strawberries']),
    'sturgeon': ('sturgeon steak', ['sturgeon_cooked']),
    'sunflower-seeds': ('sunflower seeds', ['sunflower_seeds']),
    'sweet-potato': ('baked sweet potato', ['sweet_potato']),
    'swiss-chard': ('swiss chard', ['swiss_chard_cooked']),
    'tilapia': ('fried tilapia', ['tilapia']),
    'tofu': ('firm tofu', ['tofu', 'tofu_nigari']),
    'tomato': ('tomatoes', ['tomato']),
    'trout': ('trout fillet', ['trout']),
    'tuna': ('canned tuna', ['tuna_canned']),
    'mushrooms': ('white button mushrooms', ['uv_mushrooms', 'white_mushrooms_uv']),
    'walnuts': ('walnuts', ['walnuts']),
    'watermelon': ('watermelon slice', ['watermelon']),
    # ch.128: low-potassium foods, offered only when a doctor advised less potassium.
    'applesauce': ('applesauce bowl', ['applesauce']),
    'pasta': ('cooked pasta', ['pasta']),
    'rice-noodles': ('rice vermicelli noodles', ['rice_noodles']),
    'white-bread': ('sliced white bread', ['white_bread']),
    'white-rice': ('cooked white rice bowl', ['white_rice']),
}


def side_food_keys() -> list[str]:
    return re.findall(r'"key":\s*"([^"]+)"', DATA.read_text(encoding='utf-8'))


def check_groups() -> None:
    """Every side food in exactly one group, no unknown key."""
    keys = side_food_keys()
    grouped = [key for _words, members in GROUPS.values() for key in members]
    duplicates = sorted({key for key in grouped if grouped.count(key) > 1})
    missing = sorted(set(keys) - set(grouped))
    unknown = sorted(set(grouped) - set(keys))
    if duplicates or missing or unknown:
        raise SystemExit(f'groups: duplicates {duplicates}, missing {missing}, unknown {unknown}')


_fetch = dish.fetch
BUSY_WAIT = 30
BUSY_ATTEMPTS = 6


def fetch_until_answered(url: str, attempts: int = 4, timeout: int = 40) -> bytes:
    """dish.fetch, but a search that Commons answers with "too busy" (an error in the JSON, not an
    HTTP error, which fetch_dish_photos.py took for 0 results) is asked again later."""
    for attempt in range(BUSY_ATTEMPTS):
        data = _fetch(url, attempts, timeout)
        if not url.startswith(dish.API) or b'cirrussearch-too-busy' not in data[:300]:
            return data
        print('  search too busy, waiting', BUSY_WAIT * (attempt + 1), 's', flush=True)
        time.sleep(BUSY_WAIT * (attempt + 1))
    raise SystemExit('Commons search stayed too busy; run the search again later')


def search(folder: Path, only: list[str]) -> None:
    check_groups()
    dish.fetch = fetch_until_answered
    dish.PAUSE = 3.0
    dish.TYPES = {slug: (words, []) for slug, (words, _keys) in GROUPS.items()}
    dish.search(folder, only)


def select(folder: Path, choices_path: Path) -> None:
    check_groups()
    index = json.loads((folder / 'candidates.json').read_text(encoding='utf-8'))
    choices = json.loads(choices_path.read_text(encoding='utf-8'))
    unknown = sorted(set(choices) - set(GROUPS))
    if unknown:
        raise SystemExit(f'unknown groups: {unknown}')
    PHOTO_DIR.mkdir(parents=True, exist_ok=True)
    photos: dict[str, dict] = {}
    foods: dict[str, str] = {}
    for slug, (_words, keys) in GROUPS.items():
        if slug not in choices:
            continue
        chosen = index[slug][choices[slug]]
        with Image.open(BytesIO((folder / f'{slug}-{choices[slug]}.jpg').read_bytes())) as image:
            # Cropped and resized (the web says so); saving again leaves the EXIF data out.
            ImageOps.fit(ImageOps.exif_transpose(image).convert('RGB'), SIZE).save(
                PHOTO_DIR / f'{slug}.jpg', quality=82, optimize=True, progressive=True)
        photos[slug] = {'file': f'/side-food-photos/{slug}.jpg', **chosen}
        foods.update({key: slug for key in keys})
    RESULT.write_text(json.dumps({'photos': photos, 'foods': dict(sorted(foods.items()))}, ensure_ascii=False,
                                 indent=1) + '\n', encoding='utf-8')
    size = sum((PHOTO_DIR / f'{slug}.jpg').stat().st_size for slug in photos)
    print(len(photos), 'photos for', len(foods), 'of', len(side_food_keys()), 'side foods,', size // 1024, 'KB')


def edit(folder: Path, edits_path: Path) -> None:
    """Ch.116: change the stored result without choosing every photo again.
    edits.json: {"remove": [group, ...], "add": {group: candidate number in <folder>/candidates.json},
    "restore": {group: its earlier entry of sideFoodPhotos.json}}.
    A removed group's foods get no photo (the web shows "No photo"); its file is deleted."""
    check_groups()
    edits = json.loads(edits_path.read_text(encoding='utf-8'))
    result = json.loads(RESULT.read_text(encoding='utf-8'))
    photos, foods = result['photos'], result['foods']
    unknown = sorted((set(edits.get('remove', [])) | set(edits.get('add', {})) | set(edits.get('restore', {}))) - set(GROUPS))
    if unknown:
        raise SystemExit(f'unknown groups: {unknown}')
    for slug in edits.get('remove', []):
        if slug not in photos:
            raise SystemExit(f'{slug} has no photo')
        del photos[slug]
        (PHOTO_DIR / f'{slug}.jpg').unlink()
        for key in GROUPS[slug][1]:
            foods.pop(key, None)
    if edits.get('add'):
        index = json.loads((folder / 'candidates.json').read_text(encoding='utf-8'))
        for slug, number in edits['add'].items():
            with Image.open(BytesIO((folder / f'{slug}-{number}.jpg').read_bytes())) as image:
                ImageOps.fit(ImageOps.exif_transpose(image).convert('RGB'), SIZE).save(
                    PHOTO_DIR / f'{slug}.jpg', quality=82, optimize=True, progressive=True)
            photos[slug] = {'file': f'/side-food-photos/{slug}.jpg', **index[slug][number]}
            foods.update({key: slug for key in GROUPS[slug][1]})
    for slug, previous in edits.get('restore', {}).items():
        # A photo removed before: downloaded again from its Commons page (same 640 px thumbnail as the
        # search step) and cropped the same way; the stored credit is reused.
        title = unquote(previous['pageUrl'].rsplit('/wiki/', 1)[1])
        query = urlencode({'action': 'query', 'format': 'json', 'titles': title, 'prop': 'imageinfo',
                           'iiprop': 'url', 'iiurlwidth': 640})
        pages = json.loads(fetch_until_answered(f'{dish.API}?{query}'))['query']['pages']
        info = next(iter(pages.values()))['imageinfo'][0]
        with Image.open(BytesIO(dish.fetch(info['thumburl']))) as image:
            ImageOps.fit(ImageOps.exif_transpose(image).convert('RGB'), SIZE).save(
                PHOTO_DIR / f'{slug}.jpg', quality=82, optimize=True, progressive=True)
        photos[slug] = previous
        foods.update({key: slug for key in GROUPS[slug][1]})
        time.sleep(dish.PAUSE)
    order = list(GROUPS)
    photos = dict(sorted(photos.items(), key=lambda item: order.index(item[0])))
    RESULT.write_text(json.dumps({'photos': photos, 'foods': dict(sorted(foods.items()))},
                                 ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(len(photos), 'photos for', len(foods), 'of', len(side_food_keys()), 'side foods')


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    command, folder = sys.argv[1], Path(sys.argv[2])
    if command == 'search':
        search(folder, sys.argv[3:])
    elif command == 'select':
        select(folder, Path(sys.argv[3]))
    elif command == 'edit':
        edit(folder, Path(sys.argv[3]))
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main()
