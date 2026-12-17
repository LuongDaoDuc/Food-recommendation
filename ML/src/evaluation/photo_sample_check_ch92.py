"""Ch.92: how often does a stand-in photo of the new ch.92 steps fit its recipe? A labelled random sample.

Same labels as ch.75/ch.91 (photo_sample_check.py). The ML service is not needed: recipes are read
from the catalogue files and the tier of each photo is worked out again with the functions of
build_photo_fallbacks.py (ch.92 steps). Strata (only the photos the ch.92 steps decide):
  dish_type_anywhere  a dish type named inside the name, not at its end
  category            the category photo, the name has no dish word the photo does not show
  category_conflict   the category photo although the name conflicts with it (no similar name found)
  similar_name        the Food.com photo of the recipe with the most similar name

  sample    python -I photo_sample_check_ch92.py sample <work folder>
  summarise python -I photo_sample_check_ch92.py summarise <work folder> <labels.json> <output.json>
            labels.json: {"1": "wrong", ..., "notes": {"1": "why"}}; a number not listed is "fits".
Existing output files are never overwritten.
"""
import io
import json
import os
import random
import sqlite3
import sys
from collections import Counter

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(__file__)
sys.path[:0] = [HERE, os.path.join(HERE, '..', 'preprocessing'), os.path.join(HERE, '..'),
                os.path.join(HERE, '..', '..', '..', 'data', 'Scripts')]
import photo_sample_check as ch75  # noqa: E402
import photo_sample_check_ch91 as ch91  # noqa: E402
from build_photo_fallbacks import DISHES, MAX_WORDS, category_fits, dish_type  # noqa: E402
from catalogue_gap_audit import load_catalogue  # noqa: E402
from recommendation.dedup import normalized_name  # noqa: E402
from recommendation.kaggle_catalogue import display_name  # noqa: E402

# 20261211: first ch.92 file (similar names only for conflicting recipes), photo_sample_ch92.json.
# 20261212: option A (similar names for every recipe left), PHOTO_SAMPLE_SEED=20261212,
# PHOTO_SAMPLE_STRATA=similar_name,category,category_conflict PHOTO_SAMPLE_PER=34.
# Already used before: 20261201 (ch75), 20261209 (ch90), 20261210 (ch91) and 42.
SEED = int(os.environ.get('PHOTO_SAMPLE_SEED', '20261211'))
PER_STRATUM = int(os.environ.get('PHOTO_SAMPLE_PER', '50'))
ALL_STRATA = ('dish_type_anywhere', 'category', 'category_conflict', 'similar_name')
STRATA = tuple(os.environ.get('PHOTO_SAMPLE_STRATA', ','.join(ALL_STRATA)).split(','))
assert set(STRATA) <= set(ALL_STRATA), STRATA
COLUMNS, ROWS, CELL = ch75.COLUMNS, ch75.ROWS, ch75.CELL


def tier(kind, url, key, phrases):
    if kind == 'similar_name':
        return 'similar_name'
    if kind != 'dish_type':
        return kind
    if url.startswith('/dish-photos/category-'):
        return 'category' if category_fits(key, ch91.slug(url)) else 'category_conflict'
    found = dish_type(key, phrases)
    return 'dish_type' if found and found['file'] == url else 'dish_type_anywhere'


def sample(folder):
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, 'sample.json')
    if os.path.exists(target):
        sys.exit(target + ' already exists.')
    dishes = json.loads(DISHES.read_text(encoding='utf-8'))
    phrases = {phrase: dish for dish in dishes for phrase in dish['phrases']}
    assert all(len(phrase.split()) <= MAX_WORDS for phrase in phrases)
    catalogue, _copies = load_catalogue()
    recipes = {int(i): (display_name(n), str(c)) for i, n, c in
               zip(catalogue['id'], catalogue['name'], catalogue['category'])}
    db = sqlite3.connect('file:%s?mode=ro' % ch75.PHOTOS.replace('\\', '/'), uri=True)
    rows = db.execute('SELECT id, url, kind, title FROM photos ORDER BY id').fetchall()
    db.close()
    by_stratum = {name: [] for name in STRATA}
    population = Counter()
    for recipe_id, url, kind, title in rows:
        if recipe_id not in recipes:
            continue
        name, category = recipes[recipe_id]
        found = tier(kind, url, normalized_name(name), phrases)
        population[found] += 1
        if found in by_stratum:
            by_stratum[found].append((recipe_id, name, category, url, title))
    items = []
    for name in STRATA:
        for recipe_id, recipe_name, category, url, title in random.Random(SEED).sample(by_stratum[name], PER_STRATUM):
            items.append({'n': len(items) + 1, 'stratum': name, 'id': recipe_id, 'name': recipe_name,
                          'category': category, 'url': url, 'photo': ch91.slug(url) if url.startswith('/') else
                          'food.com', 'photoTitle': title, 'loaded': True})
    font = ImageFont.truetype('arial.ttf', 13)
    for start in range(0, len(items), COLUMNS * ROWS):
        sheet = Image.new('RGB', (COLUMNS * CELL, ROWS * (CELL + ch75.TEXT)), 'white')
        draw = ImageDraw.Draw(sheet)
        for at, item in enumerate(items[start:start + COLUMNS * ROWS]):
            x, y = (at % COLUMNS) * CELL, (at // COLUMNS) * (CELL + ch75.TEXT)
            try:
                if item['url'].startswith('/'):
                    with open(ch75.PUBLIC + item['url'], 'rb') as handle:
                        data = handle.read()
                else:
                    data = ch75.fetch(item['url'])
                image = Image.open(io.BytesIO(data)).convert('RGB')
                image.thumbnail((CELL - 8, CELL - 8))
                sheet.paste(image, (x + 4, y + 4))
            except OSError as error:
                item['loaded'] = False
                item['error'] = type(error).__name__
                draw.text((x + 8, y + 90), 'not loaded', font=font, fill='red')
            lines = ch75.wrap('%d. %s' % (item['n'], item['name']))
            lines += ch75.wrap('photo: ' + str(item['photoTitle']), 40, 2)
            for row, line in enumerate(lines):
                draw.text((x + 4, y + CELL + row * 17), line, font=font,
                          fill='black' if row < len(lines) - 2 else '#555')
        sheet.save(os.path.join(folder, 'sheet_%02d.jpg' % (start // (COLUMNS * ROWS) + 1)), quality=82)
        print('sheet', start // (COLUMNS * ROWS) + 1, flush=True)
    with open(target, 'w', encoding='utf-8') as handle:
        json.dump({'seed': SEED, 'population': dict(population), 'items': items}, handle,
                  ensure_ascii=False, indent=1)
    print(json.dumps(dict(population), indent=1))


def summarise(folder, labels_path, output):
    if os.path.exists(output):
        sys.exit(output + ' already exists.')
    with open(os.path.join(folder, 'sample.json'), encoding='utf-8') as handle:
        data = json.load(handle)
    with open(labels_path, encoding='utf-8') as handle:
        labels = json.load(handle)
    notes = labels.pop('notes', {})
    numbers = {str(item['n']) for item in data['items']}
    if set(labels) - numbers or set(notes) - numbers or set(labels.values()) - set(ch75.LABELS):
        sys.exit('Unknown number or label.')
    for item in data['items']:
        item['label'] = labels.get(str(item['n']), 'fits') if item['loaded'] else 'missing'
        if str(item['n']) in notes:
            item['note'] = notes[str(item['n'])]
    result = {
        'generatedFrom': 'recipe_photo_fallbacks.sqlite (ch.92), tiers worked out again from the names',
        'stepsSampled': 'see the seed comment in photo_sample_check_ch92.py',
        'labelledBy': 'Claude (AI), one rater, one pass, from contact sheets (name and photo title, '
                      'no ingredients); not checked by a person',
        'definitions': ch75.__doc__.split('Labels')[1].split('Nothing is written')[0].strip(),
        'seed': data['seed'], 'population': data['population'], 'strata': {},
    }
    strata = [name for name in ALL_STRATA if any(item['stratum'] == name for item in data['items'])]
    total = sum(data['population'][name] for name in strata)
    weighted = Counter()
    for name in strata:
        members = [item for item in data['items'] if item['stratum'] == name]
        result['strata'][name] = ch91.counts_of(members)
        judged = result['strata'][name]['judged']
        for label in ('fits', 'partly', 'wrong'):
            weighted[label] += data['population'][name] / total * result['strata'][name][label] / judged
    result['weightedOverCh92StrataPct'] = {label: round(100 * value, 1) for label, value in weighted.items()}
    result['items'] = [
        {key: item[key] for key in ('n', 'stratum', 'id', 'name', 'category', 'photo', 'photoTitle', 'label',
                                     'note', 'error') if key in item}
        for item in data['items']]
    with open(output, 'w', encoding='utf-8') as handle:
        json.dump(result, handle, ensure_ascii=False, indent=1)
    print(json.dumps({key: result[key] for key in ('strata', 'weightedOverCh92StrataPct')}, indent=1))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) == 3 and sys.argv[1] == 'sample':
        sample(sys.argv[2])
    elif len(sys.argv) == 5 and sys.argv[1] == 'summarise':
        summarise(*sys.argv[2:])
    else:
        sys.exit(__doc__)
