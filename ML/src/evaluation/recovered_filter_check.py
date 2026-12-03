"""Effect of the recovered ingredient lines on the excluded-ingredient filter (ch.73).

Loads the real engine once (about 3 GB of RAM: stop the ML service first) and
asks its own filter, request by request:
  * how many recipes are left, and how many of them are recovered Kaggle
    recipes (before ch.73 every one of those was left out; the search text of
    all other recipes is unchanged, so "before" = left - recovered);
  * whether a recovered recipe got through although the term is in its lines,
    names, title or steps, read again from the database and the catalogue, not
    from the filter's own text. It uses the same matching rule
    (ingredient_exclusion), so it checks the wiring, not that rule.

Usage (repo root; refuses to overwrite the output):
  venv\\Scripts\\python -I ML/src/evaluation/recovered_filter_check.py \
      Report/report_assets/recovered_filter_ch73.json
"""
from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[3]
for p in (ROOT / 'data' / 'Scripts', ROOT / 'ML' / 'src'):
    sys.path.insert(0, str(p))

from recommendation.data_loader import load_and_prepare_data  # noqa: E402
from recommendation.ingredient_exclusion import excluded_mask  # noqa: E402
from service.engine import RecommendationEngine  # noqa: E402

REQUESTS = [['egg'], ['milk'], ['nut'], ['peanut'], ['soy'], ['wheat'], ['fish'], ['shrimp'], ['egg', 'nut', 'milk']]


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    out = Path(sys.argv[1])
    if out.exists():
        raise SystemExit(f'{out} exists; choose another name')
    start = time.time()
    engine = RecommendationEngine(load_and_prepare_data())
    load_seconds = round(time.time() - start, 1)
    status = engine.status()
    recovered = engine._recovered_ids
    lines = engine.extras.recovered_lines()

    results = []
    for terms in REQUESTS:
        t0 = time.time()
        frame = engine._filtered_frame({'excludedIngredients': terms})
        first_ms = round((time.time() - t0) * 1000)
        t0 = time.time()
        engine._filtered_frame({'excludedIngredients': terms})
        cached_ms = round((time.time() - t0) * 1000)
        ids = [int(i) for i in frame['id'] if int(i) in recovered]
        detail = engine.details.loc[ids]
        text = pd.Series([
            ' | '.join([lines[i], *(str(x) for x in (names if isinstance(names, list) else [])),
                        str(name), str(steps)]).lower()
            for i, names, name, steps in zip(ids, detail['ingredients'], detail['name'], detail['steps'])
        ], index=ids)
        violations = [i for term in terms for i in text.index[excluded_mask(text, term)]]
        results.append({
            'excludedIngredients': terms,
            'recipesLeft': len(frame),
            'recoveredAmongThem': len(ids),
            'recipesLeftBefore': len(frame) - len(ids),
            'recoveredRemovedByTheTerms': len(recovered) - len(ids),
            'violations': len(violations),
            'violationExamples': violations[:5],
            'firstRequestMs': first_ms,
            'cachedRequestMs': cached_ms,
        })
        print(results[-1], flush=True)

    result = {
        'generatedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'script': 'ML/src/evaluation/recovered_filter_check.py',
        'engineLoadSeconds': load_seconds,
        'recipes': status['recipes'],
        'recovered': status['extendedRecoveredIngredients'],
        'stillIncomplete': status['extendedIncompleteIngredients'],
        'recoveredTextCharacters': int(sum(len(lines[i]) for i in recovered)),
        'results': results,
    }
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print({k: v for k, v in result.items() if k != 'results'})


if __name__ == '__main__':
    main()
