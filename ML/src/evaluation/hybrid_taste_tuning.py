"""Ch.76 (audit M4): weight of favourite cuisines when re-ranking hybrid candidates.

recommendation/taste_rerank.py re-orders the fused blend_rrf candidates by
(1 - w) * score / max + w * taste. This script measures, for a grid of w, the
accuracy on held-out likes and the share of the top 10 in the favourite cuisine,
with the production ch57 blend and the splits, users and candidate lists of
retrieval_tuning.py (stage dev: inner train / validation; the test split is not
used).

Food.com users state no preferences, so each user gets ONE synthetic cuisine:

* own:    the cuisine most frequent among the user's liked TRAIN recipes (users
          with at least 2 such recipes). Someone stating what they already
          cook: optimistic, the likes and the preference come from the same
          habits;
* random: one of the 14 web cuisines at random (seed 42), unrelated to the
          user's habits: pessimistic for accuracy.

Favourite ingredients use the same formula but were not measured.

Selection rule, fixed before the first run: the largest w of the grid for which
(a) own: NDCG@10 is not below w = 0, and (b) random: HitRate@10 is at most 10 %
(relative) below w = 0. If no w > 0 qualifies, 0.1, reported as such.

    venv\\Scripts\\python -I ML\\src\\evaluation\\hybrid_taste_tuning.py <out.json> [users]
"""

import json
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[2]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src', HERE):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

import retrieval_tuning as rt  # noqa: E402
from recommendation.item_cf import reciprocal_rank_fusion  # noqa: E402
from recommendation.taste_rerank import rerank_by_taste  # noqa: E402

BLEND = {'seeds': 20, 'a': 0.25, 'u': 0.5, 'b': 0.25,
         'w_cf': 1.0, 'w_content': 0.5, 'w_pop': 0.0, 'rrf_k': 10}
WEIGHTS = (0.0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.7)
# The web options (Frontend/src/api/endpoints.ts), "_" sent as "-" by the Backend.
CUISINES = ('italian', 'mexican', 'chinese', 'indian', 'french', 'japanese', 'thai',
            'mediterranean', 'american', 'middle-eastern', 'spanish', 'greek',
            'vietnamese', 'korean')
MAX_HIT_LOSS = 0.10
OF_RECIPE = {}  # recipe id -> cuisines its tags match


def load_tfidf():
    """retrieval_tuning.load_tfidf, also keeping the cuisines of each recipe."""
    from recommendation.data_loader import load_and_prepare_data
    cache = load_and_prepare_data()
    recipes = cache['recipes_df']
    for recipe_id, tags in zip(recipes['id'], recipes['tags']):
        if isinstance(tags, list):
            lowered = [str(tag).lower() for tag in tags]
            found = frozenset(c for c in CUISINES if any(c in tag for tag in lowered))
            if found:
                OF_RECIPE[int(recipe_id)] = found
    matrix = cache['tfidf_matrix'].tocsr().astype(np.float32)
    ids = recipes['id'].to_numpy(dtype=np.int64)
    kaggle = set(recipes.loc[recipes['source'] == 'kaggle', 'id'].astype(int))
    del cache, recipes
    return matrix, ids, kaggle, {'rows': int(matrix.shape[0]), 'kaggle_rows': len(kaggle),
                                 'recipes_with_a_cuisine': len(OF_RECIPE)}


rt.load_tfidf = load_tfidf


def evaluate(ids, users, pools, cuisine_of, weight):
    per_user, shares, changed = [], [], 0
    for uid in ids:
        cuisine = cuisine_of[uid]
        ranked = [item['id'] for item in rerank_by_taste(
            pools[uid], lambda r: float(cuisine in OF_RECIPE.get(r, ())), weight)]
        per_user.append(rt.metrics(ranked, users.liked[uid]))
        top = ranked[:rt.K]
        shares.append(sum(cuisine in OF_RECIPE.get(r, ()) for r in top) / rt.K)
        changed += top != [item['id'] for item in pools[uid][:rt.K]]
    row = {name: float(np.mean([m[name] for m in per_user]))
           for name in ('hit', 'precision', 'recall', 'ndcg')}
    row.update(weight=weight, share_top10_in_cuisine=float(np.mean(shares)),
               users_without_a_match=int(sum(s == 0 for s in shares)),
               users_with_changed_top10=int(changed))
    return row


def main(out_path, n_users):
    started = time.time()
    train, held_out, split_info = rt.splits('dev')
    users = rt.Users(train, held_out, n_users)
    sources = rt.Sources(train, users)
    pools = {}
    for uid in users.ids:
        fused = reciprocal_rank_fusion(
            [sources.cf_list(uid, BLEND['seeds'], BLEND['a'], BLEND['u'], BLEND['b']),
             sources.content(uid, BLEND['seeds']), []],
            k=BLEND['rrf_k'], weights=[BLEND['w_cf'], BLEND['w_content'], BLEND['w_pop']])
        pools[uid] = [{'id': int(r), 'score': float(s)} for r, s in fused.items()]
    print('users', len(users.ids), 'pools ready', round(time.time() - started), 's', flush=True)

    own = {}
    for uid in users.ids:
        counts = Counter(c for rid in users.seeds[uid] for c in OF_RECIPE.get(rid, ()))
        if counts:
            best = max(counts.values())
            if best >= 2:
                own[uid] = min(c for c, n in counts.items() if n == best)
    rng = np.random.default_rng(rt.SEED)
    chosen = rng.choice(CUISINES, size=len(users.ids))
    scenarios = {'own': own, 'random': dict(zip(users.ids, (str(c) for c in chosen)))}

    result = {}
    for name, cuisine_of in scenarios.items():
        ids = [uid for uid in users.ids if uid in cuisine_of]
        grid = [evaluate(ids, users, pools, cuisine_of, w) for w in WEIGHTS]
        result[name] = {'users': len(ids), 'grid': grid,
                        'cuisines': Counter(cuisine_of.values()).most_common()}
        for row in grid:
            print(name, {k: round(v, 4) for k, v in row.items()}, flush=True)

    ok = [
        w for n, w in enumerate(WEIGHTS) if w > 0
        and result['own']['grid'][n]['ndcg'] >= result['own']['grid'][0]['ndcg']
        and result['random']['grid'][n]['hit']
        >= (1 - MAX_HIT_LOSS) * result['random']['grid'][0]['hit']
    ]
    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'script': 'ML/src/evaluation/hybrid_taste_tuning.py', 'stage': 'dev (validation)',
        'seed': rt.SEED, 'k': rt.K, 'relevant_rating': rt.RELEVANT, 'blend': BLEND,
        'split': split_info, 'eligible_users': users.n_eligible,
        'evaluated_users': len(users.ids), 'tfidf': sources.tfidf_info,
        'cuisines_note': 'synthetic preferences, one cuisine per user (see the script)',
        'scenarios': result,
        'selection_rule': 'largest w with own NDCG@10 >= w=0 and random HitRate@10 >= 90 % of w=0; '
                          'fixed before the run; 0.1 if none qualifies',
        'qualifying_weights': ok, 'chosen_weight': max(ok) if ok else 0.1,
        'rule_satisfied': bool(ok), 'runtime_seconds': round(time.time() - started, 1),
    }
    Path(out_path).write_text(json.dumps(output, indent=1), encoding='utf-8')
    print('qualifying', ok, 'chosen', output['chosen_weight'], 'saved', out_path)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 2000)
