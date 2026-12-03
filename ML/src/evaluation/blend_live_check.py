"""Ch.57: call a running ML service's /recommendations/hybrid and record latency.

Seeds: 50 Food.com users (random_state=42) with >= 20 liked recipes in
cf_interactions.csv; their liked recipes sorted by rating desc (file order on
ties), first N (3 or 20) sent as seeds, every rated recipe as ratedRecipeIds.
The service's Item-CF is fitted on ALL interactions, so hits are NOT scored
here (that would leak); offline quality is in retrieval_tuning_test_ch57.json.

Usage (repository root, ML service running):
    venv\\Scripts\\python -I ML\\src\\evaluation\\blend_live_check.py <base_url> <label> <n_seeds> <out.json>
Env ML_SERVICE_TOKEN is sent as X-Service-Token when set.
"""

import json
import os
import statistics
import sys
import time
import urllib.request
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
INTERACTIONS = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'cf_interactions.csv'


def post(base, path, body, token):
    request = urllib.request.Request(
        base + path, data=json.dumps(body).encode(), method='POST',
        headers={'Content-Type': 'application/json',
                 **({'X-Service-Token': token} if token else {})})
    started = time.perf_counter()
    with urllib.request.urlopen(request, timeout=60) as response:
        payload = json.loads(response.read())
    return payload, (time.perf_counter() - started) * 1000


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    base, label, n_seeds, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
    token = os.environ.get('ML_SERVICE_TOKEN')
    with urllib.request.urlopen(base + '/health', timeout=10) as response:
        health = json.loads(response.read())
    frame = pd.read_csv(INTERACTIONS, usecols=['user_id', 'recipe_id', 'rating'])
    liked_counts = frame[frame['rating'] >= 4].groupby('user_id').size()
    users = liked_counts[liked_counts >= 20].sample(n=50, random_state=42).index
    rows, latencies = [], []
    for user in users:
        history = frame[frame['user_id'] == user]
        ordered = history.sort_values('rating', ascending=False, kind='stable')
        seeds = [int(r) for r in ordered.loc[ordered['rating'] >= 4, 'recipe_id']][:n_seeds]
        body = {'userId': 'live-check-{}'.format(user), 'limit': 10,
                'seedRecipeIds': seeds,
                'ratedRecipeIds': [int(r) for r in history['recipe_id']][:2000]}
        items, ms = post(base, '/recommendations/hybrid', body, token)
        items = items.get('items', items) if isinstance(items, dict) else items
        latencies.append(ms)
        rows.append({'user': str(user), 'ids': [int(i['id']) for i in items],
                     'kaggle': sum(i.get('catalogue') == 'foodcom_kaggle' for i in items)})
    ids = [i for r in rows for i in r['ids']]
    result = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'label': label, 'seeds': n_seeds, 'requests': len(rows),
        'health_blendProfile': health.get('models', {}).get('blendProfile'),
        'latency_ms': {'median': statistics.median(latencies),
                       'p95': sorted(latencies)[int(0.95 * len(latencies)) - 1],
                       'max': max(latencies)},
        'items_returned': len(ids), 'distinct_items': len(set(ids)),
        'short_lists': sum(len(r['ids']) < 10 for r in rows),
        'kaggle_items': sum(r['kaggle'] for r in rows),
        'lists': rows,
    }
    Path(out).write_text(json.dumps(result, indent=2), encoding='utf-8')
    print({k: v for k, v in result.items() if k != 'lists'})


if __name__ == '__main__':
    main()
