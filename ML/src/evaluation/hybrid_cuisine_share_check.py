"""Ch.83-84: what places reserved for favourite cuisines cost and give.

Same users, splits, candidate sources and synthetic preferences (one cuisine per
user: "own" or "random", see hybrid_taste_tuning.py) as ch.76, with the ch.83
whole-tag rule (recommendation/cuisines.py), so the numbers at share 0 differ
from ch.76. The base list is re-ranked with the production taste weight (0.05).
The reserved picks follow engine._cuisine_picks: Item-CF and TF-IDF lists
limited to the cuisine, fused, then placed by reserve_places.

Nothing is selected here: the user chose 5 of 10 (share 0.5) beforehand; the
other shares are for comparison. Not covered: a calorie target, name
duplicates, several cuisines, diet/ingredient filters.

Stage "dev" (default, ch.83) uses the validation split. Stage "test" (ch.84)
uses the outer test split once, only for share 0 (control) and 0.5 (the user's
choice), with a paired bootstrap; nothing may be selected from its result.

    venv\\Scripts\\python -I ML\\src\\evaluation\\hybrid_cuisine_share_check.py <out.json> [users] [dev|test]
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

import hybrid_taste_tuning as ht  # noqa: E402
import retrieval_tuning as rt  # noqa: E402
from recommendation.cuisines import CUISINE_TAGS, cuisines_of, reserve_places  # noqa: E402
from recommendation.item_cf import reciprocal_rank_fusion  # noqa: E402
from recommendation.taste_rerank import rerank_by_taste  # noqa: E402

SHARES = (0.0, 0.2, 0.3, 0.5)
TASTE_WEIGHT = 0.05
B = ht.BLEND
OF_RECIPE = {}
CUISINES = tuple(CUISINE_TAGS)


def load_tfidf():
    """retrieval_tuning.load_tfidf, also keeping the cuisines of each recipe."""
    from recommendation.data_loader import load_and_prepare_data
    cache = load_and_prepare_data()
    recipes = cache['recipes_df']
    for recipe_id, tags in zip(recipes['id'], recipes['tags']):
        found = cuisines_of(tags)
        if found:
            OF_RECIPE[int(recipe_id)] = found
    matrix = cache['tfidf_matrix'].tocsr().astype(np.float32)
    ids = recipes['id'].to_numpy(dtype=np.int64)
    kaggle = set(recipes.loc[recipes['source'] == 'kaggle', 'id'].astype(int))
    del cache, recipes
    return matrix, ids, kaggle, {'rows': int(matrix.shape[0]), 'kaggle_rows': len(kaggle),
                                 'recipes_with_a_cuisine': len(OF_RECIPE)}


rt.load_tfidf = load_tfidf


class Reserved:
    """Cuisine picks per user, as engine._cuisine_picks makes them."""

    def __init__(self, sources, users):
        self.sources, self.users = sources, users
        self.rows = {
            c: np.array([n for n, rid in enumerate(sources.tfidf_ids)
                         if c in OF_RECIPE.get(int(rid), ())], dtype=np.int64)
            for c in CUISINES
        }
        self.matrix = {c: sources.matrix[rows].tocsr() for c, rows in self.rows.items()}

    def picks(self, uid, cuisine, count):
        sources = self.sources
        seeds = self.users.seeds[uid][:B['seeds']]
        blocked = self.users.seen[uid] | set(seeds)
        scores = sources.cf.scores(seeds, B['a'], B['u'], B['b'])
        ranked = sources.cf.top(scores, len(sources.cf.item_ids), blocked)
        cf = [r for r in ranked if cuisine in OF_RECIPE.get(r, ())][:rt.N_PER_SOURCE]
        content = []
        seed_rows = [sources.row_of[s] for s in seeds if s in sources.row_of]
        if seed_rows and len(self.rows[cuisine]):
            sims = (sources.matrix[seed_rows] @ self.matrix[cuisine].T).toarray().max(axis=0)
            for n in np.argsort(-sims, kind='stable'):
                rid = int(sources.tfidf_ids[self.rows[cuisine][n]])
                if rid not in blocked:
                    content.append(rid)
                    if len(content) >= rt.N_PER_SOURCE:
                        break
        fused = reciprocal_rank_fusion([cf, content], k=B['rrf_k'],
                                       weights=[B['w_cf'], B['w_content']])
        return list(fused)[:count]


def main(out_path, n_users, stage='dev'):
    shares = SHARES if stage == 'dev' else (0.0, 0.5)
    if Path(out_path).exists():
        sys.exit('{} already exists.'.format(out_path))
    started = time.time()
    train, held_out, split_info = rt.splits(stage)
    users = rt.Users(train, held_out, n_users)
    sources = rt.Sources(train, users)
    reserved = Reserved(sources, users)
    pools = {}
    for uid in users.ids:
        fused = reciprocal_rank_fusion(
            [sources.cf_list(uid, B['seeds'], B['a'], B['u'], B['b']),
             sources.content(uid, B['seeds']), []],
            k=B['rrf_k'], weights=[B['w_cf'], B['w_content'], B['w_pop']])
        pools[uid] = [{'id': int(r), 'score': float(s)} for r, s in fused.items()]
    print('users', len(users.ids), 'pools ready', round(time.time() - started), 's', flush=True)

    own = {}
    for uid in users.ids:
        counts = Counter(c for rid in users.seeds[uid] for c in OF_RECIPE.get(rid, ()))
        if counts and max(counts.values()) >= 2:
            best = max(counts.values())
            own[uid] = min(c for c, n in counts.items() if n == best)
    rng = np.random.default_rng(rt.SEED)
    chosen = rng.choice(CUISINES, size=len(users.ids))
    scenarios = {'own': own, 'random': dict(zip(users.ids, (str(c) for c in chosen)))}

    result = {}
    for name, cuisine_of in scenarios.items():
        ids = [uid for uid in users.ids if uid in cuisine_of]
        rows = {share: {'metrics': [], 'matched': []} for share in shares}
        for uid in ids:
            cuisine = cuisine_of[uid]
            base = [item['id'] for item in rerank_by_taste(
                pools[uid], lambda r: float(cuisine in OF_RECIPE.get(r, ())), TASTE_WEIGHT)]
            picks = reserved.picks(uid, cuisine, int(rt.K * max(shares)))
            for share in shares:
                ranked = reserve_places(base, picks[:int(rt.K * share)], rt.K, lambda r: (r,))
                rows[share]['metrics'].append(rt.metrics(ranked, users.liked[uid]))
                rows[share]['matched'].append(
                    sum(cuisine in OF_RECIPE.get(r, ()) for r in ranked))
        grid = []
        for share, row in rows.items():
            entry = {m: float(np.mean([x[m] for x in row['metrics']]))
                     for m in ('hit', 'precision', 'recall', 'ndcg')}
            entry.update(share=share, mean_matched_of_10=float(np.mean(row['matched'])),
                         users_without_a_match=int(sum(n == 0 for n in row['matched'])))
            grid.append(entry)
            print(name, {k: round(v, 4) for k, v in entry.items()}, flush=True)
        result[name] = {'users': len(ids), 'grid': grid,
                        'cuisines': Counter(cuisine_of.values()).most_common()}
        if stage == 'test':
            off, on = (dict(zip(ids, rows[share]['metrics'])) for share in shares)
            result[name]['bootstrap_0.5_minus_0'] = {
                'resamples': rt.BOOTSTRAP,
                **{m: rt.paired_bootstrap(off, on, ids, m) for m in ('hit', 'ndcg')},
            }
            print(name, result[name]['bootstrap_0.5_minus_0'], flush=True)

    Path(out_path).write_text(json.dumps({
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'script': 'ML/src/evaluation/hybrid_cuisine_share_check.py',
        'stage': 'dev (validation)' if stage == 'dev' else 'test', 'seed': rt.SEED, 'k': rt.K, 'blend': B,
        'taste_weight': TASTE_WEIGHT, 'split': split_info,
        'evaluated_users': len(users.ids), 'tfidf': sources.tfidf_info,
        'note': 'one synthetic cuisine per user; share 0.5 was chosen by the user beforehand',
        'scenarios': result, 'runtime_seconds': round(time.time() - started, 1),
    }, indent=1), encoding='utf-8')
    print('saved', out_path)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if len(sys.argv) < 2 or sys.argv[3:4] not in ([], ['dev'], ['test']):
        sys.exit(__doc__)
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 2000, *sys.argv[3:4])
