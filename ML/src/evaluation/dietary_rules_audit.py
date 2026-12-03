"""Step 4: measure and apply the ingredient-based dietary flags (rules v2).

Measures, over the whole recipes_processed.csv:
  * tag-based flags stored by the old pipeline (fuzzy tag matching),
  * ingredient rules v1 (used by the ML service until step 4),
  * ingredient rules v2 (recommendation/dietary.py),
and writes per-flag counts, v1 -> v2 transitions, the ingredient strings
responsible for the changes, and random samples for a manual audit.

With --apply it also rewrites the six flag columns of recipes_processed.csv
(vegetarian, vegan, gluten_free, dairy_free, nut_free, non_vegetarian) with
v2 values after backing the file up, and verifies every other column is
byte-identical as text.

Outputs (Report/report_assets/): dietary_rules_audit.json,
dietary_audit_sample.csv. Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\dietary_rules_audit.py [--apply]
"""

import argparse
import ast
import json
import shutil
import sys
import time
from collections import Counter
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
for import_path in (PROJECT_ROOT / 'data' / 'Scripts', PROJECT_ROOT / 'ML' / 'src'):
    if str(import_path) not in sys.path:
        sys.path.insert(0, str(import_path))

from recommendation import dietary as d  # noqa: E402

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
BACKUP = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'backup_before_dietary_v2' / 'recipes_processed.csv'
ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'
OUTPUT = ASSETS / 'dietary_rules_audit.json'
SAMPLE = ASSETS / 'dietary_audit_sample.csv'
FLAG_COLUMNS = list(d.DIETARY_FLAGS) + ['non_vegetarian']
# Seed 42 = development sample (its review led to rule additions); the final
# check uses a fresh sample drawn with AUDIT_SEED after the rules were frozen.
SEED = 42
AUDIT_SEED = 2026
PASS_SAMPLE = 25
FAIL_SAMPLE = 15
# Food.com tags whose meaning is "satisfies the flag" ("nuts" is the opposite
# and is reported separately in top_tags_in_tag_true_v2_false).
EXPLICIT_TAGS = {'vegetarian': 'vegetarian', 'vegan': 'vegan',
                 'gluten_free': 'gluten-free', 'dairy_free': 'lactose'}


def parse_list(value):
    try:
        parsed = ast.literal_eval(value) if isinstance(value, str) else value
    except (ValueError, SyntaxError):
        return []
    return parsed if isinstance(parsed, list) else []


def ingredient_changes(counts, flag):
    """Distinct ingredient strings whose verdict changes between v1 and v2."""
    names = pd.Series(list(counts))
    v1 = d.dietary_flags_from_text(names, d.RULES_V1)[flag]
    v2 = d.dietary_flags_from_text(names, d.RULES_V2)[flag]
    weights = names.map(counts)
    newly_flagged = names[v1 & ~v2]
    newly_cleared = names[~v1 & v2]

    def top(series):
        rows = sorted(((n, int(counts[n])) for n in series), key=lambda x: -x[1])
        return rows[:20]

    return {
        'distinct_newly_flagged': int(len(newly_flagged)),
        'distinct_newly_cleared': int(len(newly_cleared)),
        'occurrences_newly_flagged': int(weights[v1 & ~v2].sum()),
        'occurrences_newly_cleared': int(weights[~v1 & v2].sum()),
        'top_newly_flagged': top(newly_flagged),
        'top_newly_cleared': top(newly_cleared),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    started = time.time()

    raw = pd.read_csv(RECIPES, dtype=str, keep_default_na=False)
    ingredients = raw['ingredients'].apply(parse_list)
    text = d.search_text_from_ingredients(ingredients)
    # Tag-based flags must come from the ORIGINAL file: after --apply the
    # working CSV already holds v2 flags.
    original_flags = (
        pd.read_csv(BACKUP, dtype=str, keep_default_na=False, usecols=['id', *d.DIETARY_FLAGS])
        if BACKUP.exists() else raw[['id', *d.DIETARY_FLAGS]]
    )
    if not original_flags['id'].equals(raw['id']):
        raise SystemExit('Backup and working CSV are not row-aligned.')
    stored = {f: original_flags[f].str.lower().isin(['true', '1', '1.0']) for f in d.DIETARY_FLAGS}
    v1 = d.dietary_flags_from_text(text, d.RULES_V1)
    v2 = d.dietary_flags_from_text(text, d.RULES_V2)
    counts = Counter(str(i).lower() for items in ingredients for i in set(items))

    tags = raw['tags'].apply(parse_list)
    per_flag = {}
    for flag in d.DIETARY_FLAGS:
        wrong = stored[flag] & ~v2[flag]
        tag_counts = Counter(t for items in tags[wrong] for t in set(items))
        per_flag[flag] = {
            # most frequent tags among recipes whose tag-based flag is True but
            # whose ingredients violate v2 (explains the fuzzy-match errors)
            'top_tags_in_tag_true_v2_false': [
                [t, int(c)] for t, c in tag_counts.most_common(8)],
            'tag_based_true': int(stored[flag].sum()),
            'v1_true': int(v1[flag].sum()),
            'v2_true': int(v2[flag].sum()),
            'tag_true_v2_false': int((stored[flag] & ~v2[flag]).sum()),
            'tag_true_v1_false': int((stored[flag] & ~v1[flag]).sum()),
            'v1_true_v2_false': int((v1[flag] & ~v2[flag]).sum()),
            'v1_false_v2_true': int((~v1[flag] & v2[flag]).sum()),
            'ingredients': ingredient_changes(counts, flag),
        }
        print(flag, {k: v for k, v in per_flag[flag].items()
                     if k not in ('ingredients', 'top_tags_in_tag_true_v2_false')}, flush=True)

    # Agreement with explicit Food.com tags (a weak reference: tags can be wrong).
    explicit = {}
    for flag, tag in EXPLICIT_TAGS.items():
        mask = tags.apply(lambda items, t=tag: t in items)
        bad = Counter()
        for items in ingredients[mask & ~v2[flag]]:
            bad.update(s.lower() for s in d.violating_ingredients(items, flag))
        explicit[flag] = {
            'tag': tag,
            'recipes_with_tag': int(mask.sum()),
            'v1_violations': int((mask & ~v1[flag]).sum()),
            'v2_violations': int((mask & ~v2[flag]).sum()),
            'top_v2_violating_ingredients': [[i, int(c)] for i, c in bad.most_common(10)],
        }
        print('explicit', flag, {k: v for k, v in explicit[flag].items()
                                 if k != 'top_v2_violating_ingredients'}, flush=True)

    # Manual-audit samples: recipes passing v2, and recipes failing v2 with the
    # ingredient(s) responsible.
    rows = []
    for flag in d.DIETARY_FLAGS:
        passing = raw.index[v2[flag]].to_series().sample(PASS_SAMPLE, random_state=AUDIT_SEED)
        failing = raw.index[~v2[flag]].to_series().sample(FAIL_SAMPLE, random_state=AUDIT_SEED)
        for verdict, index in (('pass', passing), ('fail', failing)):
            for i in index:
                rows.append({
                    'flag': flag, 'v2_verdict': verdict, 'id': raw.at[i, 'id'],
                    'name': raw.at[i, 'name'],
                    'violating_ingredients': ' | '.join(
                        d.violating_ingredients(ingredients[i], flag)) if verdict == 'fail' else '',
                    'ingredients': ' | '.join(map(str, ingredients[i])),
                })
    pd.DataFrame(rows).to_csv(SAMPLE, index=False, encoding='utf-8')

    applied = None
    if args.apply:
        BACKUP.parent.mkdir(parents=True, exist_ok=True)
        if not BACKUP.exists():
            shutil.copy2(RECIPES, BACKUP)
        updated = raw.copy()
        for flag in d.DIETARY_FLAGS:
            updated[flag] = v2[flag].map({True: 'True', False: 'False'})
        updated['non_vegetarian'] = (~v2['vegetarian']).map({True: 'True', False: 'False'})
        updated.to_csv(RECIPES, index=False)
        check = pd.read_csv(RECIPES, dtype=str, keep_default_na=False)
        original = pd.read_csv(BACKUP, dtype=str, keep_default_na=False)
        other = [c for c in original.columns if c not in FLAG_COLUMNS]
        applied = {
            'backup': str(BACKUP.relative_to(PROJECT_ROOT)),
            'rows': int(len(check)),
            'columns_unchanged': bool(list(check.columns) == list(original.columns)),
            'other_columns_identical': bool(check[other].equals(original[other])),
            'flag_counts_after': {c: int((check[c] == 'True').sum()) for c in FLAG_COLUMNS},
        }
        print('applied', applied, flush=True)

    output = {
        'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()),
        'tag_based_source': 'backup (original pipeline output)' if BACKUP.exists() else 'working CSV',
        'recipes': int(len(raw)),
        'distinct_ingredients': int(len(counts)),
        'flags': per_flag,
        'explicit_tag_agreement': explicit,
        'rules_v2': {flag: {'exclude_terms': len(r['exclude'].split('|')),
                            'safe_phrases': len(r['safe'])}
                     for flag, r in d.RULES_V2.items()},
        'sample': {'file': SAMPLE.name, 'seed': AUDIT_SEED, 'pass_per_flag': PASS_SAMPLE,
                   'fail_per_flag': FAIL_SAMPLE,
                   'development_file': 'dietary_audit_sample_dev_seed42.csv',
                   'development_seed': SEED},
        'applied': applied,
        'runtime_seconds': round(time.time() - started, 1),
    }
    OUTPUT.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding='utf-8')
    print('Saved', OUTPUT)


if __name__ == '__main__':
    main()
