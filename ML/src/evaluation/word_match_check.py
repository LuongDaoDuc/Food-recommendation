"""Chapter 50: substring vs whole-word recipe search and excluded ingredients.

Loads the real catalogue (518,829 recipes with ML_EXTENDED_CATALOGUE=1) once,
then compares, on the same engine:

* search: the pre-chapter-50 code (plain substring on the lower-case name,
  most-rated first; reproduced verbatim in ``legacy_search_page``) with the
  current ``engine.search_page``: total, top 10 and time;
* excluded ingredients: how many recipes each term removes as a substring
  (old), as a strict whole word, right-headed (word ending; both measured
  alternatives, not shipped) and with the shipped rule (substring minus the
  reviewed word list of recommendation/ingredient_exclusion.py), plus the
  words that explain the differences.

    venv\\Scripts\\python -I ML/src/evaluation/word_match_check.py <out.json>

``--serve-legacy`` instead starts the ML HTTP service with the old substring
behaviour patched in (for the "before" held-out run of the meal planner).
"""

import json
import os
import re
import statistics
import sys
import time
from collections import Counter
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

import numpy as np  # noqa: E402

from recommendation.ingredient_exclusion import (  # noqa: E402
    _COMPILED as NOT_THE_INGREDIENT, excluded_mask,
)
from recommendation.word_match import (  # noqa: E402
    contains_word_mask, phrase_regex, query_words, substring_prefilter,
    suffix_regex,
)
from service import engine as engine_module  # noqa: E402

QUERIES = ['pho', 'ham', 'chicken', 'chicken soup', 'beef stew', 'egg']
TERMS = ['egg', 'nut', 'milk', 'ham', 'pea', 'peanut', 'fish', 'shrimp',
         'soy', 'wheat', 'corn', 'oil']
REPEATS = 5


def legacy_search_page(self, query, limit, offset=0):
    """engine.search_page as it was before chapter 50 (validation omitted)."""
    mask = self.ranking_df['_name_lower'].str.contains(query.strip().lower(), regex=False)
    matches = self.ranking_df.loc[mask, 'id']
    popularity = matches.map(self.n_ratings_map).fillna(0)
    ordered = matches.iloc[np.argsort(-popularity.to_numpy(), kind='stable')]
    page = ordered.iloc[offset:offset + limit]
    return {'items': [self.recipe_summary(rid) for rid in page], 'total': int(len(ordered))}


def legacy_exclusion_mask(text, ingredient):
    """Rows the pre-chapter-50 filter removed for one ingredient."""
    return text.str.contains(re.escape(ingredient), regex=True)


def strict_exclusion_mask(text, ingredient):
    """The alternative not shipped: whole word on both sides ("nut" keeps walnut)."""
    words = query_words(ingredient)
    return contains_word_mask(text, phrase_regex(words), substring_prefilter(words[-1]))


def suffix_exclusion_mask(text, ingredient):
    """The other alternative not shipped: word ending ("nut" -> walnut, not nutmeg)."""
    words = query_words(ingredient)
    return contains_word_mask(text, suffix_regex(words), substring_prefilter(words[-1]))


def timed(fn, repeats=REPEATS):
    values, result = [], None
    for _ in range(repeats):
        t0 = time.perf_counter()
        result = fn()
        values.append((time.perf_counter() - t0) * 1000)
    return result, round(statistics.median(values), 1), [round(v, 1) for v in values]


def words_containing(text, term):
    """Recipes per distinct word that contains ``term`` (one count per recipe)."""
    pattern = re.compile(r'[^\W_]*' + re.escape(term) + r'[^\W_]*')
    counts = Counter()
    for value in text[text.str.contains(term, regex=False)]:
        counts.update(set(pattern.findall(value)))
    return counts


def serve_legacy():
    def legacy_filtered(self, payload, _orig=engine_module.RecommendationEngine._filtered_frame):
        excluded = engine_module._string_list(payload, 'excludedIngredients')
        frame = _orig(self, {**payload, 'excludedIngredients': []})
        for ingredient in excluded:
            frame = frame[~legacy_exclusion_mask(frame['_search_text'], ingredient)]
        return frame

    engine_module.RecommendationEngine.search_page = legacy_search_page
    engine_module.RecommendationEngine._filtered_frame = legacy_filtered
    from service import server
    server.logger.warning('LEGACY substring search/exclusion patched in (chapter 50 "before").')
    server.main()


def main(out_path):
    from recommendation.data_loader import load_and_prepare_data
    t0 = time.perf_counter()
    engine = engine_module.RecommendationEngine(load_and_prepare_data())
    load_s = round(time.perf_counter() - t0, 1)
    frame = engine.ranking_df
    is_kaggle = (frame['source'] == 'kaggle') if 'source' in frame.columns else None

    search = []
    for query in QUERIES:
        old, old_ms, old_runs = timed(lambda: legacy_search_page(engine, query, 10, 0))
        new, new_ms, new_runs = timed(lambda: engine.search_page(query, 10, 0))
        new_ids = {i['id'] for i in new['items']}
        search.append({
            'query': query,
            'before': {'total': old['total'], 'medianMs': old_ms, 'runsMs': old_runs,
                       'top10': [i['name'] for i in old['items']]},
            'after': {'total': new['total'], 'medianMs': new_ms, 'runsMs': new_runs,
                      'top10': [i['name'] for i in new['items']]},
            'top10Overlap': sum(1 for i in old['items'] if i['id'] in new_ids),
        })
        print(query, old['total'], '->', new['total'], old_ms, 'ms ->', new_ms, 'ms', flush=True)

    text = frame['_search_text']
    exclusion = []
    for term in TERMS:
        old_mask, old_ms, _ = timed(lambda: legacy_exclusion_mask(text, term), 3)
        new_mask, new_ms, _ = timed(lambda: excluded_mask(text, term), 3)
        strict_mask = strict_exclusion_mask(text, term)
        suffix_mask = suffix_exclusion_mask(text, term)
        words = words_containing(text, term).most_common()
        whole = re.compile(phrase_regex([term]))
        suffix = re.compile(r'[^\W_]*' + suffix_regex([term]))
        allowed = NOT_THE_INGREDIENT.get(term)
        listed = (lambda w: bool(allowed.fullmatch(w))) if allowed else (lambda w: False)
        row = {
            'term': term,
            'hasReviewedList': allowed is not None,
            'excludedBefore': int(old_mask.sum()),
            'excludedStrictWholeWord': int(strict_mask.sum()),
            'excludedSuffix': int(suffix_mask.sum()),
            'excludedAfter': int(new_mask.sum()),
            'newlyKept': int((old_mask & ~new_mask).sum()),
            'newlyExcluded': int((new_mask & ~old_mask).sum()),
            'shippedExcludesSuffixKeeps': int((new_mask & ~suffix_mask).sum()),
            'suffixExcludesShippedKeeps': int((suffix_mask & ~new_mask).sum()),
            'medianMsBefore': old_ms, 'medianMsAfterUncached': new_ms,
            # words (recipes per word) the shipped rule no longer excludes
            'listedWords': [(w, c) for w, c in words if listed(w)][:20],
            # words still excluded that the alternatives would let through
            'missedBySuffix': [(w, c) for w, c in words
                               if not listed(w) and not suffix.fullmatch(w)][:15],
            'missedByStrict': [(w, c) for w, c in words
                               if not listed(w) and not whole.fullmatch(w)][:15],
        }
        if is_kaggle is not None:
            row['excludedBeforeKaggle'] = int((old_mask & is_kaggle).sum())
            row['excludedAfterKaggle'] = int((new_mask & is_kaggle).sum())
        exclusion.append(row)
        print(term, row['excludedBefore'], row['excludedStrictWholeWord'],
              row['excludedSuffix'], row['excludedAfter'], old_ms, new_ms, flush=True)
    # A whole request: the filter with three terms, as in the held-out run.
    payload = {'excludedIngredients': ['egg', 'nut', 'milk']}
    engine._exclusion_cache.clear()
    _, cold_ms, _ = timed(lambda: engine._filtered_frame(payload), 1)
    _, filtered_ms, filtered_runs = timed(lambda: engine._filtered_frame(payload), 3)
    legacy_frame = lambda: [text[~legacy_exclusion_mask(text, t)] for t in payload['excludedIngredients']]
    _, legacy_ms, _ = timed(legacy_frame, 3)

    output = {
        'generatedUtc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'recipes': int(len(frame)),
        'kaggleRecipes': int(is_kaggle.sum()) if is_kaggle is not None else 0,
        'extendedCatalogueEnv': os.environ.get('ML_EXTENDED_CATALOGUE', '1 (default)'),
        'engineLoadSeconds': load_s,
        'repeats': REPEATS,
        'search': search,
        'exclusion': exclusion,
        'filteredFrameEggNutMilkMs': {
            'firstCallUncached': cold_ms, 'cachedMedian': filtered_ms, 'cachedRuns': filtered_runs,
            'legacyThreeSubstringPassesMedian': legacy_ms,
        },
        'notes': [
            'before = code before chapter 50 (substring), reproduced in this script; after = engine as shipped.',
            'Strict whole word and suffix (word ending) are measured alternatives, not shipped.',
            'Reviewed word lists (ingredient_exclusion.py) were labelled by Claude from the most frequent words; not by a dietitian.',
            'Kaggle-only recipes are screened on ingredients + name + steps (chapter 49); older ones on ingredients.',
            'Times are wall-clock on the development machine, single process, warm.',
        ],
    }
    Path(out_path).write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding='utf-8')
    print('Saved', out_path)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if sys.argv[1:] == ['--serve-legacy']:
        serve_legacy()
    elif len(sys.argv) == 2:
        main(sys.argv[1])
    else:
        sys.exit(__doc__)
