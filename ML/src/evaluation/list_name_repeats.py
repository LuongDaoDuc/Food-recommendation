"""Chapter 51: same-name recipes inside recommendation lists, before/after.

    before: ML_DEDUP_EXTENDED=0 (Kaggle copies kept) and the per-list name
            de-duplication switched off by patching the name key (each name
            becomes unique), i.e. the ch.50 behaviour;
    after:  the shipped code (copies dropped, one recipe per name per list).

    set ML_DEDUP_EXTENDED=0 & venv\\Scripts\\python -I ML/src/evaluation/list_name_repeats.py before <before.json>
    venv\\Scripts\\python -I ML/src/evaluation/list_name_repeats.py after <after.json>
    venv\\Scripts\\python -I ML/src/evaluation/list_name_repeats.py compare <before.json> <after.json> <out.json>

Requests (fixed, no tuning on them): profile lists for the three slot
category sets x 4 calorie targets x limits 10/200; similar and hybrid lists
(limit 10) for 30 seeds = 15 most-rated RAW recipes + 15 Kaggle recipes drawn
with seed 20261127 among those with >= 5 reviews.
"""
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation.dedup import normalized_name  # noqa: E402

SLOTS = {
    'breakfast': ['breakfast'],
    'main': ['main_dish', 'soup', 'salad'],
    'snack': ['appetizer', 'side_dish', 'salad', 'dessert'],
}
CALORIES = [300, 500, 700, 900]
SEED = 20261127


def repeats(items):
    keys = [normalized_name(item['name']) for item in items]
    return len(keys) - len(set(keys))


def run(mode, out_path):
    import recommendation.recommendations as recs
    import service.engine as engine_module
    if mode == 'before':
        if os.environ.get('ML_DEDUP_EXTENDED') != '0':
            raise SystemExit('before needs ML_DEDUP_EXTENDED=0')
        counter = iter(range(10 ** 12))
        recs.normalized_name = lambda name: next(counter)   # every name unique
        engine_module.normalized_name = lambda name: ''      # never skipped
    from recommendation.data_loader import load_and_prepare_data
    engine = engine_module.RecommendationEngine(load_and_prepare_data())
    frame = engine.recipes_df
    raw = frame[frame['source'] != 'kaggle']
    top_raw = engine.n_ratings_map.loc[raw['id']].sort_values(ascending=False).index[:15].tolist()
    kaggle = frame[(frame['source'] == 'kaggle') & (frame['n_ratings'] >= 5)]
    rng = np.random.default_rng(SEED)
    # Drawn from the ids present in BOTH runs (copies are not eligible).
    copies = set()
    dup_file = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_extended_duplicates.csv'
    if dup_file.exists():
        import pandas as pd
        copies = set(pd.read_csv(dup_file)['kaggle_id'])
    pool = sorted(set(kaggle['id']) - copies)
    seeds = [int(i) for i in top_raw] + [int(i) for i in rng.choice(pool, size=15, replace=False)]

    lists = []
    t0 = time.time()
    for slot, categories in SLOTS.items():
        for kcal in CALORIES:
            for limit in (10, 200):
                items = engine.profile_recommendations({
                    'categories': categories, 'targetCaloriesPerMeal': kcal,
                    'strict': True, 'limit': limit,
                })
                lists.append({'kind': 'profile', 'key': f'{slot}-{kcal}-{limit}', 'limit': limit,
                              'ids': [i['id'] for i in items], 'names': [i['name'] for i in items],
                              'repeats': repeats(items)})
    for seed in seeds:
        for kind, call in (
            ('similar', lambda s: engine.similar_recipes({'recipeIds': [s], 'limit': 10})),
            ('hybrid', lambda s: engine.hybrid_recommendations({'userId': 'eval-ch51', 'seedRecipeIds': [s], 'limit': 10})),
        ):
            items = call(seed)
            lists.append({'kind': kind, 'key': str(seed), 'limit': 10,
                          'ids': [i['id'] for i in items], 'names': [i['name'] for i in items],
                          'repeats': repeats(items)})
    out = {'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'mode': mode,
           'catalogue_recipes': int(len(frame)),
           'extended_duplicates_dropped': engine.data_cache.get('extended_duplicates_dropped', 0),
           'seeds': seeds, 'seconds': round(time.time() - t0, 1), 'lists': lists}
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summarize(out), ensure_ascii=False, indent=2))


def summarize(data):
    by_kind = {}
    for item in data['lists']:
        key = f"{item['kind']}@{item['limit']}"
        row = by_kind.setdefault(key, {'lists': 0, 'lists_with_repeat': 0, 'repeat_items': 0, 'items': 0})
        row['lists'] += 1
        row['items'] += len(item['ids'])
        row['repeat_items'] += item['repeats']
        row['lists_with_repeat'] += int(item['repeats'] > 0)
    return by_kind


def compare(before_path, after_path, out_path):
    before = json.loads(Path(before_path).read_text(encoding='utf-8'))
    after = json.loads(Path(after_path).read_text(encoding='utf-8'))
    assert before['seeds'] == after['seeds'], 'seed lists differ'
    pairs = []
    for b, a in zip(before['lists'], after['lists']):
        assert (b['kind'], b['key']) == (a['kind'], a['key'])
        sb, sa = set(b['ids']), set(a['ids'])
        pairs.append({'kind': b['kind'], 'key': b['key'], 'limit': b['limit'],
                      'repeats_before': b['repeats'], 'repeats_after': a['repeats'],
                      'len_before': len(b['ids']), 'len_after': len(a['ids']),
                      'id_overlap': round(len(sb & sa) / max(1, len(sb | sa)), 3),
                      'identical': b['ids'] == a['ids']})
    examples = []
    for b in before['lists']:
        if b['repeats'] and len(examples) < 8:
            keys = [normalized_name(n) for n in b['names']]
            dup = sorted({k for k in keys if keys.count(k) > 1})
            examples.append({'kind': b['kind'], 'key': b['key'], 'repeated_names': dup[:5]})
    kinds = sorted({(p['kind'], p['limit']) for p in pairs})
    out = {
        'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/list_name_repeats.py',
        'before': {'file': Path(before_path).name, 'catalogue_recipes': before['catalogue_recipes'],
                   'summary': summarize(before)},
        'after': {'file': Path(after_path).name, 'catalogue_recipes': after['catalogue_recipes'],
                  'extended_duplicates_dropped': after['extended_duplicates_dropped'],
                  'summary': summarize(after)},
        'per_kind': {
            f'{k}@{l}': {
                'lists': sum(1 for p in pairs if (p['kind'], p['limit']) == (k, l)),
                'identical_lists': sum(p['identical'] for p in pairs if (p['kind'], p['limit']) == (k, l)),
                'mean_id_overlap': round(float(np.mean([p['id_overlap'] for p in pairs if (p['kind'], p['limit']) == (k, l)])), 3),
                'shorter_after': sum(p['len_after'] < p['len_before'] for p in pairs if (p['kind'], p['limit']) == (k, l)),
            } for k, l in kinds
        },
        'examples_before': examples,
        'pairs': pairs,
    }
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in out.items() if k != 'pairs'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if sys.argv[1] == 'compare':
        compare(*sys.argv[2:5])
    else:
        run(sys.argv[1], sys.argv[2])
