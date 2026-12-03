"""Chapter 51: same-name recipes inside held-out meal plans.

For each holdout JSON (holdout-plan-experiment.ts output with planRecipeIds),
counts the plan items whose normalized name (recommendation/dedup) already
appeared earlier in the same 7-day plan, and how many plan recipes are in the
Kaggle-copy list (recipes_extended_duplicates.csv). Names come from
recipes_processed.csv + recipes_extended.csv.

    venv\\Scripts\\python -I ML/src/evaluation/plan_name_repeats.py <out.json> <label>=<holdout.json> ...
"""
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

from recommendation.dedup import normalized_name  # noqa: E402

PROCESSED = PROJECT_ROOT / 'ML' / 'data' / 'processed'
ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'


def main(out_path, *runs):
    sys.stdout.reconfigure(encoding='utf-8')
    names = pd.concat([
        pd.read_csv(PROCESSED / 'recipes_processed.csv', usecols=['id', 'name']),
        pd.read_csv(PROCESSED / 'recipes_extended.csv', usecols=['id', 'name']),
    ]).drop_duplicates('id').set_index('id')['name']
    copies = set(pd.read_csv(PROCESSED / 'recipes_extended_duplicates.csv')['kaggle_id'])
    result = {'generated_at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
              'script': 'ML/src/evaluation/plan_name_repeats.py', 'runs': {}}
    for run in runs:
        label, path = run.split('=', 1)
        data = json.loads((ASSETS / path).read_text(encoding='utf-8'))
        plans, repeats, examples, copy_items = 0, 0, Counter(), 0
        for profile in data['profiles']:
            keys = [normalized_name(names.get(rid)) for rid in profile['planRecipeIds']]
            extra = len(keys) - len(set(keys))
            repeats += extra
            plans += int(extra > 0)
            copy_items += sum(rid in copies for rid in profile['planRecipeIds'])
            for key, n in Counter(keys).items():
                if n > 1:
                    examples[key] += 1
        items = sum(len(p['planRecipeIds']) for p in data['profiles'])
        result['runs'][label] = {
            'file': path, 'summary': data.get('summary', {}).get('macroAware'),
            'plans': len(data['profiles']), 'items': items,
            'plans_with_same_name_repeat': plans, 'same_name_repeat_items': repeats,
            'same_name_repeat_share_of_items': round(repeats / items, 4),
            'items_that_are_listed_kaggle_copies': copy_items,
            'repeated_names_top': examples.most_common(10),
        }
    Path(out_path).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main(*sys.argv[1:])
