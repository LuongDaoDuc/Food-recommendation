r"""ch.90 check through the running ML service: every sampled recipe has a photo or an illustration.

Needs the ML service on :8001 (no ML_SERVICE_TOKEN). 2,000 random catalogue recipes (seed 20261209),
counted by what the API gives: own photo, same-name, dish-type or category illustration, or nothing.
Usage (repo root): venv\Scripts\python -I ML/src/evaluation/photo_api_check.py <output.json>
"""
import json, random, sys
from collections import Counter
from urllib.request import Request, urlopen
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'ML/src/evaluation'))
sys.path.insert(0, str(ROOT / 'data/Scripts')); sys.path.insert(0, str(ROOT / 'ML/src'))
from catalogue_gap_audit import load_catalogue
cat, _ = load_catalogue()
ids = [int(i) for i in cat['id']]
rng = random.Random(20261209)
sample = rng.sample(ids, 2000)
kinds, missing, urls = Counter(), [], Counter()
for start in range(0, len(sample), 200):
    body = json.dumps({'recipeIds': sample[start:start + 200]}).encode()
    req = Request('http://127.0.0.1:8001/recipes/batch', data=body, headers={'Content-Type': 'application/json'})
    items = json.load(urlopen(req, timeout=120))
    items = items.get('items', items) if isinstance(items, dict) else items
    for it in items:
        ill = it.get('illustration')
        if it.get('imageUrl'):
            kinds['ownPhoto'] += 1
        elif ill:
            kinds['category' if ill['url'].startswith('/dish-photos/category-') else ill['kind']] += 1
            urls[ill['url']] += 1
            assert ill['title'] and (ill['kind'] in ('same_name', 'similar_name') or (ill['author'] and ill['license'] and ill['pageUrl'])), ill
        else:
            missing.append(it['id'])
files = [u for u in urls if u.startswith('/dish-photos/')]
absent = [u for u in files if not (ROOT / 'Frontend/public' / u.lstrip('/')).is_file()]
result = {'seed': 20261209, 'sampled': len(sample), 'returned': sum(kinds.values()) + len(missing),
          'byKind': dict(kinds), 'withoutPhotoOrIllustration': len(missing), 'missingIds': missing[:20],
          'dishPhotoFilesUsed': len(files), 'dishPhotoFilesAbsent': absent}
print(json.dumps(result, indent=1))
if len(sys.argv) > 1:
    Path(sys.argv[1]).write_text(json.dumps(result, indent=1), encoding='utf-8')
