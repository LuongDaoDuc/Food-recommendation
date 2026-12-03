"""Chapter 50: recipes in held-out plans that were kept only thanks to the
reviewed word lists of recommendation/ingredient_exclusion.py.

For every recipe of the plans in <holdout.json> (run with EXCLUDED_INGREDIENTS),
lists the words of its search text (ingredients; + name + steps for Kaggle
recipes) that contain an excluded term. Each such word must be on that term's
reviewed list, otherwise the filter failed; the words are written out for a
manual check.

    venv\\Scripts\\python -I ML/src/evaluation/excluded_plan_audit.py <holdout.json> <out.json>
"""

import json
import re
import sys
from collections import Counter
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation.ingredient_exclusion import _COMPILED  # noqa: E402


def main(holdout_path, out_path):
    from recommendation.data_loader import load_and_prepare_data
    from service.engine import RecommendationEngine
    holdout = json.loads(Path(holdout_path).read_text(encoding='utf-8'))
    terms = holdout.get('excludedIngredients') or []
    ids = [rid for profile in holdout['profiles'] for rid in profile['planRecipeIds']]
    engine = RecommendationEngine(load_and_prepare_data())
    frame = engine.ranking_df.set_index('id')
    rows, failures, words_total = [], [], Counter()
    for rid in sorted(set(ids)):
        text = frame.at[rid, '_search_text']
        found = {}
        for term in terms:
            words = sorted(set(re.findall(r'[^\W_]*' + re.escape(term) + r'[^\W_]*', text)))
            if not words:
                continue
            found[term] = words
            for word in words:
                listed = term in _COMPILED and _COMPILED[term].fullmatch(word)
                words_total[(term, word, bool(listed))] += 1
                if not listed:
                    failures.append({'id': int(rid), 'term': term, 'word': word})
        if found:
            rows.append({'id': int(rid), 'name': engine.recipe_summary(rid)['name'],
                         'source': frame.at[rid, 'source'] if 'source' in frame.columns else None,
                         'words': found})
    output = {
        'holdout': Path(holdout_path).name,
        'excludedIngredients': terms,
        'planItems': len(ids),
        'distinctRecipes': len(set(ids)),
        'recipesWithTermSubstring': len(rows),
        'failures': failures,
        'wordCounts': [
            {'term': t, 'word': w, 'onReviewedList': listed, 'recipes': n}
            for (t, w, listed), n in words_total.most_common()
        ],
        'recipes': rows,
        'note': 'A failure would be a word containing an excluded term that is not on the reviewed list (the filter should have removed that recipe).',
    }
    Path(out_path).write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding='utf-8')
    print(len(set(ids)), 'recipes,', len(rows), 'with a term substring,', len(failures), 'failures')
    for item in output['wordCounts']:
        print(item)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
