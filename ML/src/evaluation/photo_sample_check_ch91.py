"""Ch.91: how often does a ch.90 stand-in photo fit its recipe? A labelled random sample.

Same method and labels as ch.75 (photo_sample_check.py), on the photos shown since ch.90 and a
new seed. The SQLite table stores both ch.90 tiers as kind dish_type; they are split here:
  dish_type  a photo of the dish type found in the name (ch.74 types and the 40 broad ch.90 types)
  category   a photo of the recipe's category (/dish-photos/category-*.jpg, ch.90)

  sample    python -I photo_sample_check_ch91.py sample <work folder>
            100 random recipes of each stratum, read from the running ML service (:8001, the
            Backend passes the illustration on unchanged). Writes sample.json and contact sheets.
  summarise python -I photo_sample_check_ch91.py summarise <work folder> <labels.json> <output.json>
            labels.json: {"1": "wrong", ..., "notes": {"1": "why"}}; a number not listed is "fits".

Labels: see photo_sample_check.py (fits / partly / wrong / missing).
Nothing is written next to the data; existing output files are never overwritten.
"""
import io
import json
import os
import random
import sqlite3
import sys
from collections import Counter

from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'preprocessing'))
import photo_sample_check as ch75  # noqa: E402
from fetch_dish_photos import TYPES_CH90  # noqa: E402

API = os.environ.get('SAMPLE_API', 'http://127.0.0.1:8001')
SEED = 20261210  # new: 20261201 (ch75), 20261209 (ch90) and 42 were already used
PER_STRATUM = 100
STRATA = ('dish_type', 'category')
COLUMNS, ROWS, CELL = ch75.COLUMNS, ch75.ROWS, ch75.CELL


def stratum(url):
    return 'category' if url.startswith('/dish-photos/category-') else 'dish_type'


def slug(url):
    return url.rsplit('/', 1)[-1].rsplit('.', 1)[0]


def sample(folder):
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, 'sample.json')
    if os.path.exists(target):
        sys.exit(target + ' already exists.')
    db = sqlite3.connect('file:%s?mode=ro' % ch75.PHOTOS.replace('\\', '/'), uri=True)
    rows = db.execute("SELECT id, url FROM photos WHERE kind = 'dish_type' ORDER BY id").fetchall()
    db.close()
    by_stratum = {name: [i for i, url in rows if stratum(url) == name] for name in STRATA}
    population = {name: len(ids) for name, ids in by_stratum.items()}
    photo_counts = Counter(url for _, url in rows)
    items = []
    for name in STRATA:
        for recipe_id in random.Random(SEED).sample(by_stratum[name], PER_STRATUM):
            items.append({'n': len(items) + 1, 'stratum': name, 'id': recipe_id})
    font = ImageFont.truetype('arial.ttf', 13)
    for start in range(0, len(items), COLUMNS * ROWS):
        sheet = Image.new('RGB', (COLUMNS * CELL, ROWS * (CELL + ch75.TEXT)), 'white')
        draw = ImageDraw.Draw(sheet)
        for at, item in enumerate(items[start:start + COLUMNS * ROWS]):
            recipe = json.loads(ch75.fetch('%s/recipes/%d' % (API, item['id'])))
            photo = recipe.get('illustration')
            if recipe.get('imageUrl') or not photo or photo['kind'] != 'dish_type' or stratum(photo['url']) != item['stratum']:
                sys.exit('Recipe %d is not shown with this photo.' % item['id'])
            item.update(name=recipe['name'], category=recipe.get('category'), ingredients=recipe['ingredients'],
                        url=photo['url'], photo=slug(photo['url']), photoTitle=photo['title'],
                        addedCh90=item['stratum'] == 'category' or slug(photo['url']) in TYPES_CH90, loaded=True)
            x, y = (at % COLUMNS) * CELL, (at // COLUMNS) * (CELL + ch75.TEXT)
            try:
                with open(ch75.PUBLIC + photo['url'], 'rb') as handle:
                    image = Image.open(io.BytesIO(handle.read())).convert('RGB')
                image.thumbnail((CELL - 8, CELL - 8))
                sheet.paste(image, (x + 4, y + 4))
            except OSError as error:
                item['loaded'] = False
                item['error'] = type(error).__name__
                draw.text((x + 8, y + 90), 'not loaded', font=font, fill='red')
            lines = ch75.wrap('%d. %s' % (item['n'], item['name']))
            lines += ch75.wrap(', '.join(recipe['ingredients']), 40, 2)
            for row, line in enumerate(lines):
                draw.text((x + 4, y + CELL + row * 17), line, font=font,
                          fill='black' if row < len(lines) - 2 else '#555')
        sheet.save(os.path.join(folder, 'sheet_%02d.jpg' % (start // (COLUMNS * ROWS) + 1)), quality=82)
        print('sheet', start // (COLUMNS * ROWS) + 1, flush=True)
    with open(target, 'w', encoding='utf-8') as handle:
        json.dump({'seed': SEED, 'population': population, 'recipesPerPhoto': dict(photo_counts),
                   'items': items}, handle, ensure_ascii=False, indent=1)


def counts_of(items):
    counts = Counter(item['label'] for item in items)
    judged = sum(counts.values()) - counts['missing']
    out = {'sampled': len(items), 'judged': judged, **{label: counts[label] for label in ch75.LABELS}}
    if judged:
        out.update(fitsPct=round(100 * counts['fits'] / judged, 1), fitsCi95=ch75.wilson(counts['fits'], judged),
                   wrongPct=round(100 * counts['wrong'] / judged, 1), wrongCi95=ch75.wilson(counts['wrong'], judged))
    return out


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
        'generatedFrom': 'recipe_photo_fallbacks.sqlite (ch.90), shown by the running ML service',
        'labelledBy': 'Claude (AI), one rater, one pass, from contact sheets; not checked by a person',
        'definitions': ch75.__doc__.split('Labels')[1].split('Nothing is written')[0].strip(),
        'seed': data['seed'], 'population': data['population'], 'strata': {},
        'note': 'Sub-groups (by photo, ch.74 vs ch.90 types) are small samples: descriptive only.',
    }
    total = sum(data['population'].values())
    weighted = Counter()
    for name in STRATA:
        members = [item for item in data['items'] if item['stratum'] == name]
        result['strata'][name] = counts_of(members)
        judged = result['strata'][name]['judged']
        for label in ('fits', 'partly', 'wrong'):
            weighted[label] += data['population'][name] / total * result['strata'][name][label] / judged
    result['weightedByStratumPct'] = {label: round(100 * value, 1) for label, value in weighted.items()}
    types = [item for item in data['items'] if item['stratum'] == 'dish_type']
    result['dishTypeBySource'] = {
        'ch74Types': counts_of([item for item in types if not item['addedCh90']]),
        'ch90Types': counts_of([item for item in types if item['addedCh90']]),
    }
    result['byPhoto'] = {}
    for photo in sorted({item['photo'] for item in data['items']}):
        members = [item for item in data['items'] if item['photo'] == photo]
        result['byPhoto'][photo] = {'recipesWithPhoto': data['recipesPerPhoto'].get(
            next(item['url'] for item in members), 0),
            **{key: value for key, value in counts_of(members).items() if not key.endswith('Ci95')}}
    result['items'] = [
        {key: item[key] for key in ('n', 'stratum', 'id', 'name', 'category', 'photo', 'photoTitle', 'addedCh90',
                                     'label', 'note', 'error') if key in item}
        for item in data['items']]
    with open(output, 'w', encoding='utf-8') as handle:
        json.dump(result, handle, ensure_ascii=False, indent=1)
    print(json.dumps({key: result[key] for key in ('strata', 'weightedByStratumPct', 'dishTypeBySource')}, indent=1))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) == 3 and sys.argv[1] == 'sample':
        sample(sys.argv[2])
    elif len(sys.argv) == 5 and sys.argv[1] == 'summarise':
        summarise(*sys.argv[2:])
    else:
        sys.exit(__doc__)
