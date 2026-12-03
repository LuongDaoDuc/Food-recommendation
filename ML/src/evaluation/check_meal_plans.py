"""Step 5: check every meal of the meal-plan experiment against its constraints.

Reads the experiment outputs before and after the improvement steps
(Report/report_assets/meal_plan_experiment.before_step5.json and
meal_plan_experiment.json), looks each recipe up in recipes_processed.csv and
checks, with the CURRENT dietary rules (v2):

  * scenario B: vegetarian, no ingredient containing "peanut", minutes <= 45;
  * scenario C: no ingredient containing "shrimp";
  * all scenarios: category of the meal per the corrected tag map.

Writes Report/report_assets/meal_plan_constraint_check.json. Usage (root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\check_meal_plans.py
"""

import ast
import json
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
from recommendation.categories import derive_category  # noqa: E402

ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'
RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
RUNS = {'before': ASSETS / 'meal_plan_experiment.before_step5.json',
        'after': ASSETS / 'meal_plan_experiment.json'}
# Constraints copied from Backend/scripts/meal-plan-experiment.ts
CONSTRAINTS = {
    'A': {},
    'B': {'vegetarian': True, 'exclude': ['peanut'], 'max_minutes': 45},
    'C': {'exclude': ['shrimp']},
}


def parse_list(value):
    try:
        parsed = ast.literal_eval(value) if isinstance(value, str) else value
    except (ValueError, SyntaxError):
        return []
    return parsed if isinstance(parsed, list) else []


def main():
    recipes = pd.read_csv(RECIPES, usecols=['id', 'name', 'minutes', 'tags', 'ingredients'])
    recipes = recipes.set_index('id')
    output = {'generated_utc': time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime()), 'runs': {}}
    for run, path in RUNS.items():
        data = json.loads(path.read_text(encoding='utf-8'))
        scenarios = {}
        for scenario in data['scenarios']:
            key = scenario['name'].split(':')[0]
            rules = CONSTRAINTS[key]
            meals, violations, categories = 0, [], Counter()
            for day in scenario['days']:
                for meal in day['meals']:
                    meals += 1
                    row = recipes.loc[meal['recipeId']]
                    ingredients = parse_list(row['ingredients'])
                    categories[derive_category(parse_list(row['tags']))] += 1
                    problems = []
                    if rules.get('vegetarian'):
                        bad = d.violating_ingredients(ingredients, 'vegetarian')
                        if bad:
                            problems.append('not vegetarian (v2): ' + ', '.join(bad))
                    for word in rules.get('exclude', []):
                        hits = [i for i in ingredients if word in str(i).lower()]
                        if hits:
                            problems.append('contains {}: {}'.format(word, ', '.join(hits)))
                    if 'max_minutes' in rules and row['minutes'] > rules['max_minutes']:
                        problems.append('minutes {} > {}'.format(int(row['minutes']), rules['max_minutes']))
                    if problems:
                        violations.append({'day': day['day'], 'slot': meal['slot'],
                                           'recipeId': int(meal['recipeId']),
                                           'name': str(row['name']), 'problems': problems})
            scenarios[key] = {
                'name': scenario['name'], 'meals': meals, 'violating_meals': len(violations),
                'violations': violations, 'categories': dict(categories),
                'within_tolerance_days': scenario['daysWithinTolerance'],
                'mean_abs_deviation_pct': scenario['meanAbsDeviationPct'],
                'max_abs_deviation_pct': scenario['maxAbsDeviationPct'],
                'unique_recipes': scenario['uniqueRecipes'],
                'candidate_fetch_ms': scenario['candidateFetchMs'],
            }
            print(run, key, meals, 'meals,', len(violations), 'violating', flush=True)
        output['runs'][run] = {'file': path.name, 'scenarios': scenarios,
                               'latency_ms': data['latencyMs'], 'samples': data['samples']}
    (ASSETS / 'meal_plan_constraint_check.json').write_text(
        json.dumps(output, indent=2, ensure_ascii=False), encoding='utf-8')
    print('Saved meal_plan_constraint_check.json')


if __name__ == '__main__':
    main()
