"""Meal-role check of the planned menus before/after the category fix.

For the macro-aware plans in
  macro_plan_experiment_200_goalshare.json (categories v1, tags only) and
  macro_plan_experiment_200_mealrole.json  (categories v2, tags + names),
counts the planned meals whose v2 category does not fit the slot
(breakfast -> breakfast; lunch/dinner -> main_dish, soup, salad) and the
breakfasts that carry a beverage tag (a known gap of the v2 rules).
Note: "unsuitable" uses the v2 rules themselves, so the v2 plans are 0 by
construction; the beverage count is independent of them.

Output: Report/report_assets/meal_role_plan_check.json. Usage (repository root):

    venv\\Scripts\\python.exe ML\\src\\evaluation\\meal_role_plan_check.py
"""

import ast
import json
import sys
from collections import Counter
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROJECT_ROOT / 'ML' / 'src'))

# Rules v2 (the version the compared plans were made with).
from recommendation.categories import derive_category_v2 as derive_category  # noqa: E402

RECIPES = PROJECT_ROOT / 'ML' / 'data' / 'processed' / 'recipes_processed.csv'
ASSETS = PROJECT_ROOT / 'Report' / 'report_assets'
PLANS = {
    'before': 'macro_plan_experiment_200_goalshare.json',
    'after': 'macro_plan_experiment_200_mealrole.json',
}
SLOT_OK = {'breakfast': {'breakfast'}, 'lunch': {'main_dish', 'soup', 'salad'},
           'dinner': {'main_dish', 'soup', 'salad'}, 'snack': {'appetizer', 'side_dish', 'salad', 'dessert'}}
BEVERAGE_TAGS = {'beverage', 'beverages', 'drink', 'drinks', 'cocktail', 'cocktails',
                 'smoothie', 'smoothies', 'shakes'}


def main():
    recipes = pd.read_csv(RECIPES, usecols=['id', 'name', 'tags']).set_index('id')
    recipes['tags'] = recipes['tags'].apply(lambda s: ast.literal_eval(s) if isinstance(s, str) else [])
    result = {}
    for key, file in PLANS.items():
        plans = json.loads((ASSETS / file).read_text(encoding='utf-8'))
        meals = unsuitable = 0
        by_category, examples, beverages = Counter(), [], []
        for profile in plans['profiles']:
            for day in profile['macroAware']['days']:
                for meal in day['meals']:
                    meals += 1
                    row = recipes.loc[meal['recipeId']]
                    category = derive_category(row['tags'], row['name'])
                    if category not in SLOT_OK[meal['slot']]:
                        unsuitable += 1
                        by_category[category] += 1
                        if len(examples) < 12:
                            examples.append({'profile': profile['key'], 'slot': meal['slot'],
                                             'name': meal['name'], 'categoryV2': category})
                    if meal['slot'] == 'breakfast' and set(row['tags']) & BEVERAGE_TAGS:
                        beverages.append(meal['name'])
        result[key] = {
            'file': file, 'meals': meals, 'unsuitableUnderV2': unsuitable,
            'unsuitableByCategory': dict(by_category), 'examples': examples,
            'breakfasts': sum(1 for p in plans['profiles'] for d in p['macroAware']['days']
                              for m in d['meals'] if m['slot'] == 'breakfast'),
            'beverageBreakfasts': beverages,
            'daysAllOk': sum(p['macroAware']['daysOk']['all'] for p in plans['profiles']),
        }
    strong = {'breakfast', 'morning-meal'}
    result['breakfastTaggedBeveragesInData'] = int(recipes['tags'].apply(
        lambda t: bool(set(t) & strong) and bool(set(t) & BEVERAGE_TAGS)).sum())
    (ASSETS / 'meal_role_plan_check.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: (v if not isinstance(v, dict) else {x: v[x] for x in ('meals', 'unsuitableUnderV2', 'unsuitableByCategory', 'daysAllOk')})
                      for k, v in result.items()}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
