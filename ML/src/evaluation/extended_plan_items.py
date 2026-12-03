"""List the Kaggle-only recipes chosen by the held-out planner (for a manual review).

Reads holdout_plan_catalogue_extended_ch49.json (planRecipeIds per profile,
order = day x [breakfast, lunch, dinner]), looks the recipes up on a running
ML service (/recipes/batch) and writes one row per distinct Kaggle-only recipe:
id, name, predicted category, slots it was used in, times used, ReviewCount,
description start. A label column is left empty for the reviewer.

Usage: python -I ML/src/evaluation/extended_plan_items.py <plan.json> <out.csv>
       (ML service on ML_SERVICE_URL, default http://127.0.0.1:8001)
"""
from __future__ import annotations

import csv
import json
import os
import sys
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

SLOTS = ('breakfast', 'lunch', 'dinner')


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    plan_path, out = Path(sys.argv[1]), Path(sys.argv[2])
    base = os.environ.get('ML_SERVICE_URL', 'http://127.0.0.1:8001')
    plan = json.loads(plan_path.read_text(encoding='utf-8'))
    uses = Counter()
    slots = defaultdict(set)
    for profile in plan['profiles']:
        for k, rid in enumerate(profile['planRecipeIds']):
            uses[rid] += 1
            slots[rid].add(SLOTS[k % 3])
    ids = sorted(uses)
    found = {}
    for k in range(0, len(ids), 200):
        body = json.dumps({'recipeIds': ids[k:k + 200]}).encode()
        req = urllib.request.Request(base + '/recipes/batch', data=body,
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=120) as res:
            payload = json.loads(res.read())
            for item in payload['items'] if isinstance(payload, dict) else payload:
                found[item['id']] = item
    rows = []
    for rid in ids:
        item = found.get(rid)
        if not item or item.get('catalogue') != 'foodcom_kaggle':
            continue
        with urllib.request.urlopen('{}/recipes/{}'.format(base, rid), timeout=60) as res:
            detail = json.loads(res.read())
        rows.append({
            'id': rid, 'name': item['name'], 'category': item['category'],
            'slots': '+'.join(s for s in SLOTS if s in slots[rid]), 'uses': uses[rid],
            'review_count': item['ratingsCount'], 'calories': item['calories'],
            'ingredients': '; '.join(item['ingredients'][:8]),
            'first_step': (detail.get('steps') or [''])[0][:160],
            'label': '', 'note': '',
        })
    with out.open('w', newline='', encoding='utf-8') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps({'distinct_recipes': len(ids), 'kaggle_recipes': len(rows),
                      'kaggle_uses': sum(r['uses'] for r in rows)}, indent=2))


if __name__ == '__main__':
    main()
