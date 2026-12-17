"""Helper (ch109c): search SR Legacy / FNDDS descriptions to choose hand-table entries.

Input file: one query per line, "key<TAB>words" (every word must occur in the description, case ignored;
several alternatives separated by " | "). Output: up to 8 descriptions per query with data type and
number of portions (0 = only weight units convert to grams).

    <venv_usda>\\Scripts\\python -I ML/src/evaluation/fdc_search.py <queries.tsv> <out.txt>
"""
import os
import sys
from pathlib import Path

os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import usda_estimate_trial as base  # noqa: E402


def main(queries, out):
    fdc = base.Fdc()
    pool = [(i, d) for i, d in fdc.descriptions.items() if fdc.types[i] in ('sr_legacy_food', 'survey_fndds_food')]
    lines = []
    for row in Path(queries).read_text(encoding='utf-8').splitlines():
        if not row.strip():
            continue
        key, _, query = row.partition('\t')
        hits = []
        for alt in query.split(' | '):
            words = alt.lower().split()
            hits += [(len(d), d, fdc.types[i][:3], len(fdc.portions.get(i, []))) for i, d in pool
                     if all(w in d.lower() for w in words)]
        hits = sorted(set(hits))[:8]
        lines.append(f'## {key}: ' + ' ; '.join(f'{d} [{t},{p}]' for _, d, t, p in hits))
    Path(out).write_text('\n'.join(lines), encoding='utf-8')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
