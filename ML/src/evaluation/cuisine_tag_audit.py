"""Ch.83: which catalogue tags the cuisine choices match (read only).

Reads id, name, tags and category of recipes_processed.csv (RAW) and
recipes_extended.csv (Kaggle) in chunks; copies dropped by the engine (ch.51)
are left out and RAW categories are derived as the engine does. Counts, per
source, every tag with its recipes, the tags each web choice matches with the
current rule (the choice is a substring of the tag), and the recipes per meal
slot. Also lists every tag used by at least MIN_TAG recipes, for review.

    venv\\Scripts\\python -I ML\\src\\evaluation\\cuisine_tag_audit.py <out.json>
"""

import ast
import json
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation.categories import derive_category  # noqa: E402

PROCESSED = PROJECT_ROOT / 'ML' / 'data' / 'processed'
CUISINES = ('italian', 'mexican', 'chinese', 'indian', 'french', 'japanese', 'thai',
            'mediterranean', 'american', 'middle-eastern', 'spanish', 'greek',
            'vietnamese', 'korean')
SLOTS = {'breakfast': {'breakfast'},
         'lunch_dinner': {'main_dish', 'soup', 'salad'},
         'snack': {'appetizer', 'side_dish', 'salad', 'dessert'}}
MIN_TAG = 20


def parse(value):
    try:
        tags = ast.literal_eval(value) if isinstance(value, str) else []
    except (ValueError, SyntaxError):
        return None
    return [str(t).lower() for t in tags] if isinstance(tags, (list, tuple)) else None


def scan(path, kaggle, skip):
    tags_count = Counter()
    by_choice = {c: Counter() for c in CUISINES}
    recipes = Counter()
    slots = defaultdict(Counter)
    rows = unparsed = 0
    for chunk in pd.read_csv(path, usecols=['id', 'name', 'tags', 'category'], chunksize=20_000):
        chunk = chunk[~chunk['id'].isin(skip)]
        for name, value, category in zip(chunk['name'], chunk['tags'], chunk['category']):
            rows += 1
            tags = parse(value)
            if tags is None:
                unparsed += 1
                continue
            if not kaggle:
                category = derive_category(tags, name)
            unique = set(tags)
            tags_count.update(unique)
            for choice in CUISINES:
                found = [t for t in unique if choice in t]
                if found:
                    recipes[choice] += 1
                    by_choice[choice].update(found)
                    for slot, categories in SLOTS.items():
                        if category in categories:
                            slots[choice][slot] += 1
    return {
        'recipes': rows, 'unparsed_tags': unparsed,
        'choices': {c: {'recipes': recipes[c], 'slots': dict(slots[c]),
                        'tags': by_choice[c].most_common()} for c in CUISINES},
        'tags': [(t, n) for t, n in tags_count.most_common() if n >= MIN_TAG],
    }


def main(out_path):
    out = Path(out_path)
    if out.exists():
        sys.exit('{} already exists.'.format(out))
    started = time.time()
    copies = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv',
                             usecols=['kaggle_id'])['kaggle_id'])
    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'script': 'ML/src/evaluation/cuisine_tag_audit.py', 'min_tag_recipes': MIN_TAG,
        'raw': scan(PROCESSED / 'recipes_processed.csv', False, set()),
        'kaggle': scan(PROCESSED / 'recipes_extended.csv', True, copies),
    }
    output['runtime_seconds'] = round(time.time() - started, 1)
    out.write_text(json.dumps(output, indent=1, ensure_ascii=False), encoding='utf-8')
    for source in ('raw', 'kaggle'):
        part = output[source]
        print(source, part['recipes'], 'unparsed', part['unparsed_tags'], 'tags', len(part['tags']))
        for choice, row in part['choices'].items():
            print(' ', choice, row['recipes'], row['slots'], row['tags'][:8])


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
