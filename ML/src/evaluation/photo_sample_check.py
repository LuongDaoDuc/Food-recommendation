"""Ch.75: how often does a stand-in photo fit its recipe? A labelled random sample.

  sample    python photo_sample_check.py sample <work folder>
            100 random recipes of each kind (seed below), read from the running
            Backend so they are what the site shows. Writes sample.json and
            contact sheets (sheet_*.jpg) to look at.
  summarise python photo_sample_check.py summarise <work folder> <labels.json> <output.json>
            labels.json: {"1": "wrong", ...}; a number not listed is "fits".

Labels (one per photo; judged from the photo, the recipe name and its ingredients):
  fits     the photo can be of the dish in the name, and nothing in it contradicts the ingredients
  partly   the right kind of dish, but an ingredient or its form clearly differs, or it is hard to see
  wrong    another dish, or not the food
  missing  the photo could not be loaded; left out of the percentages

Nothing is written next to the data; existing output files are never overwritten.
"""
import io
import json
import math
import os
import random
import sqlite3
import sys
import urllib.parse
import urllib.request
from collections import Counter

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
PHOTOS = os.path.join(ROOT, 'ML', 'data', 'processed', 'recipe_photo_fallbacks.sqlite')
PUBLIC = os.path.join(ROOT, 'Frontend', 'public')
API = os.environ.get('SAMPLE_API', 'http://127.0.0.1:3100/api/v1')
SEED = 20261201
PER_KIND = 100
KINDS = ('same_name', 'dish_type')
LABELS = ('fits', 'partly', 'wrong', 'missing')
COLUMNS, ROWS, CELL, TEXT = 5, 4, 230, 74


def fetch(url):
    # Some Food.com addresses have spaces; browsers encode them too.
    url = urllib.parse.quote(url, safe="%/:?=&,;+@!$'()*~#")
    request = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read()


def wrap(text, width=36, rows=2):
    out = ['']
    for word in text.split():
        if len(out[-1]) + len(word) + 1 <= width:
            out[-1] = (out[-1] + ' ' + word).strip()
        elif len(out) < rows:
            out.append(word)
        else:
            break
    return out


def sample(folder):
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, 'sample.json')
    if os.path.exists(target):
        sys.exit(target + ' already exists.')
    db = sqlite3.connect('file:%s?mode=ro' % PHOTOS.replace('\\', '/'), uri=True)
    items, population = [], {}
    for kind in KINDS:
        ids = [row[0] for row in db.execute('SELECT id FROM photos WHERE kind = ? ORDER BY id', (kind,))]
        population[kind] = len(ids)
        for recipe_id in random.Random(SEED).sample(ids, PER_KIND):
            items.append({'n': len(items) + 1, 'kind': kind, 'id': recipe_id})
    db.close()
    font = ImageFont.truetype('arial.ttf', 13)
    for start in range(0, len(items), COLUMNS * ROWS):
        sheet = Image.new('RGB', (COLUMNS * CELL, ROWS * (CELL + TEXT)), 'white')
        draw = ImageDraw.Draw(sheet)
        for at, item in enumerate(items[start:start + COLUMNS * ROWS]):
            recipe = json.loads(fetch('%s/recipes/%d' % (API, item['id'])))
            photo = recipe['illustration']
            if recipe['imageUrl'] or not photo or photo['kind'] != item['kind']:
                sys.exit('Recipe %d is not shown with this photo.' % item['id'])
            item.update(name=recipe['name'], ingredients=recipe['ingredients'], url=photo['url'],
                        photoTitle=photo['title'], loaded=True)
            x, y = (at % COLUMNS) * CELL, (at // COLUMNS) * (CELL + TEXT)
            try:
                if photo['url'].startswith('/'):
                    with open(PUBLIC + photo['url'], 'rb') as handle:
                        data = handle.read()
                else:
                    data = fetch(photo['url'])
                image = Image.open(io.BytesIO(data)).convert('RGB')
                image.thumbnail((CELL - 8, CELL - 8))
                sheet.paste(image, (x + 4, y + 4))
            except OSError as error:
                item['loaded'] = False
                item['error'] = type(error).__name__
                draw.text((x + 8, y + 90), 'not loaded', font=font, fill='red')
            lines = wrap('%d. %s' % (item['n'], item['name']))
            lines += wrap(', '.join(recipe['ingredients']), 40, 2)
            for row, line in enumerate(lines):
                draw.text((x + 4, y + CELL + row * 17), line, font=font, fill='black' if row < len(lines) - 2 else '#555')
        sheet.save(os.path.join(folder, 'sheet_%02d.jpg' % (start // (COLUMNS * ROWS) + 1)), quality=82)
        print('sheet', start // (COLUMNS * ROWS) + 1, flush=True)
    with open(target, 'w', encoding='utf-8') as handle:
        json.dump({'seed': SEED, 'population': population, 'items': items}, handle, ensure_ascii=False, indent=1)


def wilson(hits, total, z=1.959964):
    """95 % Wilson interval of a proportion, in percent."""
    p = hits / total
    centre = (p + z * z / (2 * total)) / (1 + z * z / total)
    half = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / (1 + z * z / total)
    return [round(100 * (centre - half), 1), round(100 * (centre + half), 1)]


def summarise(folder, labels_path, output):
    if os.path.exists(output):
        sys.exit(output + ' already exists.')
    with open(os.path.join(folder, 'sample.json'), encoding='utf-8') as handle:
        data = json.load(handle)
    with open(labels_path, encoding='utf-8') as handle:
        labels = json.load(handle)
    notes = labels.pop('notes', {})
    numbers = {str(item['n']) for item in data['items']}
    if set(labels) - numbers or set(notes) - numbers or set(labels.values()) - set(LABELS):
        sys.exit('Unknown number or label.')
    for item in data['items']:
        item['label'] = labels.get(str(item['n']), 'fits') if item['loaded'] else 'missing'
        if str(item['n']) in notes:
            item['note'] = notes[str(item['n'])]
    result = {
        'generatedFrom': 'recipe_photo_fallbacks.sqlite, shown by the running Backend',
        'labelledBy': 'Claude (AI), one rater, one pass, from contact sheets; not checked by a person',
        'definitions': __doc__.split('Labels')[1].split('Nothing is written')[0].strip(),
        'seed': data['seed'], 'population': data['population'], 'kinds': {},
    }
    total = sum(data['population'].values())
    weighted = Counter()
    for kind in KINDS:
        counts = Counter(item['label'] for item in data['items'] if item['kind'] == kind)
        judged = sum(counts.values()) - counts['missing']
        result['kinds'][kind] = {
            'sampled': sum(counts.values()), 'judged': judged,
            **{label: counts[label] for label in LABELS},
            'fitsPct': round(100 * counts['fits'] / judged, 1), 'fitsCi95': wilson(counts['fits'], judged),
            'wrongPct': round(100 * counts['wrong'] / judged, 1), 'wrongCi95': wilson(counts['wrong'], judged),
        }
        for label in ('fits', 'partly', 'wrong'):
            weighted[label] += data['population'][kind] / total * counts[label] / judged
    result['weightedByKindPct'] = {label: round(100 * value, 1) for label, value in weighted.items()}
    result['items'] = [
        {key: item[key] for key in ('n', 'kind', 'id', 'name', 'photoTitle', 'url', 'label', 'note', 'error') if key in item}
        for item in data['items']]
    with open(output, 'w', encoding='utf-8') as handle:
        json.dump(result, handle, ensure_ascii=False, indent=1)
    print(json.dumps({key: result[key] for key in ('kinds', 'weightedByKindPct')}, indent=1))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) == 3 and sys.argv[1] == 'sample':
        sample(sys.argv[2])
    elif len(sys.argv) == 5 and sys.argv[1] == 'summarise':
        summarise(*sys.argv[2:])
    else:
        sys.exit(__doc__)
