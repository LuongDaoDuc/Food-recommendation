"""ch109c (measure only): would a bigger hand table (usda_name_table.py) unlock the recipes stopped by ONE line?

ch109a: 87,863 eligible recipes are not trusted because a line with an amount has no FDC match; 71,741 of them
have exactly one such line. For a random sample of those (ch101f build: trusted = 0, unmatched_lines = 1), the
unmatched line is parsed again (ch101f settings) and its parser name recorded.
Honest coverage curve: names are ranked on half A of the sample; the share of half B recipes whose name is among
the top K of A is the share a K-name table could reach (an upper bound: the recipe still has to pass the
15 % trust test after the line is matched). Then the same with A and B swapped, and the mean is reported.

    <venv_usda>\\Scripts\\python -I ML/src/evaluation/unmatched_name_coverage.py <seed> <n> <out.json>
"""
import collections
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

os.environ.update({'FDC_MATCH': 'sr_fndds', 'FDC_TABLE': '1', 'FDC_MISSING_MAX': '0.05'})
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np  # noqa: E402
import usda_estimate_trial as base  # noqa: E402

PROCESSED = base.PROCESSED
KS = [25, 50, 100, 200, 500, 1000]


def ro(name):
    return sqlite3.connect(PROCESSED.joinpath(name).resolve().as_uri() + '?mode=ro', uri=True)


def main(seed, n, out_path):
    from ingredient_parser import parse_ingredient
    started = time.time()
    base.restrict_match(('sr_legacy_food', 'survey_fndds_food'))
    fdc = base.Fdc()
    ids = sorted(r[0] for r in ro('recipe_micronutrients.sqlite').execute(
        'SELECT id FROM micros WHERE trusted = 0 AND unmatched_lines = 1'))
    rng = np.random.default_rng(seed)
    picked = [ids[i] for i in np.sort(rng.choice(len(ids), size=n, replace=False))]
    lines_db = ro('recipe_ingredient_lines.sqlite')
    names, examples = [], collections.defaultdict(list)
    for rid in picked:
        lines = json.loads(lines_db.execute('SELECT lines FROM lines WHERE id = ?', (rid,)).fetchone()[0])
        found = None
        for line in lines:
            try:
                parsed = parse_ingredient(line, foundation_foods=True)
            except Exception:
                found = '<parse error>'
                break
            if base.first_food(parsed, fdc) is None and parsed.amount:
                found = parsed.name[0].text.lower().strip() if parsed.name else '<no name>'
                if len(examples[found]) < 3:
                    examples[found].append(line)
                break
        names.append(found or '<not reproduced>')
    order = rng.permutation(len(names))
    halves = [[names[i] for i in order[: len(order) // 2]], [names[i] for i in order[len(order) // 2:]]]
    curve = {}
    for k in KS:
        shares = []
        for a, b in ((0, 1), (1, 0)):
            top = {name for name, _ in collections.Counter(halves[a]).most_common(k)}
            shares.append(np.mean([name in top for name in halves[b]]))
        curve[str(k)] = round(float(np.mean(shares)), 4)
    counts = collections.Counter(names)
    out = {
        'chapter': 'ch109c', 'role': 'dev sample, measurement only', 'seed': seed, 'n': n,
        'population': len(ids), 'distinctNames': len(counts),
        'namesSeenOnce': sum(1 for v in counts.values() if v == 1),
        'heldOutHalfCoverageByTopK': curve,
        'topNames': [{'name': k, 'recipes': v, 'lines': examples.get(k, [])} for k, v in counts.most_common(120)],
        'seconds': round(time.time() - started),
    }
    Path(out_path).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps({k: out[k] for k in ('population', 'distinctNames', 'namesSeenOnce',
                                          'heldOutHalfCoverageByTopK', 'seconds')}))
    print([(t['name'], t['recipes']) for t in out['topNames'][:40]])


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3])
