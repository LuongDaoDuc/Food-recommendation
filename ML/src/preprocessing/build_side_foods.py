"""ch111: side foods ("món ăn kèm") from USDA FoodData Central SR Legacy (CC0).

A meal plan keeps 10 % of the day's calories for one or two of these foods,
chosen to cover vitamins and minerals the dishes lack (user decision,
2026-12-16). This script writes the food table the Backend uses.

Every food is an SR Legacy row named here by its exact description; its
portion is one of the SR Legacy `food_portion.csv` rows (gram weight as
published, never guessed), optionally a fraction of it (half an avocado).
Nutrients per portion = value per 100 g x grams / 100. A nutrient SR Legacy
does not give stays null (counted as 0 by the Backend, as for recipes).

Flags (vegetarian, vegan, dairy_free, nut_free, gluten_free) and the words an
excluded ingredient is matched against are set by hand here.

ch112 (user choice, after the ch111d diagnosis: vitamin D was the nutrient
most side foods without an alternative carried, and only 9 of the 47 foods give
any): 7 more vitamin D foods. Rule, fixed before measuring: an SR Legacy food
with no brand, not an oil, spread, powder, supplement or infant food, eaten as
it is or cooked (as the hard-boiled egg and baked sweet potato already are),
with a published portion giving at least 1.5 ug vitamin D (10 % of the adult
RDA of 15 ug), and of a kind the table does not have yet; among fish, the
common ones (picked by hand: Claude, not a dietitian). PLAN_SIDE_FOOD_TABLE=ch111
in the Backend keeps the 47 foods of ch111.

ch113 (user choice, 2026-12-16, after measuring the upper bound of the whole
SR Legacy table): 41 more foods, picked by a fixed rule
(ML/src/evaluation/side_food_table_a.py: pool rules, no sugary food, foods
chosen on >= 2 days on dev seed 20270123, 4 left out by hand) minus swordfish
(left out by the user: mercury, FDA advice for pregnancy and children). Flags
and words set by hand (Claude, not a dietitian; strict when unsure). Portions
are the pool's: the SR Legacy portion with the lowest seq_num of 20-300 g.
PLAN_SIDE_FOOD_TABLE=ch112 in the Backend keeps the 54 foods of ch112.

Run (repository root):
  venv\\Scripts\\python -I ML/src/preprocessing/build_side_foods.py
Outputs:
  Backend/src/meal-plans/side-foods.data.ts   (generated, do not edit)
  Report/report_assets/side_foods_ch128.json  (the same tables, for the report;
                                               side_foods_ch111/_ch112/_ch113.json: earlier tables)
"""
from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SR = ROOT / 'ML/data/usda_fdc/raw/FoodData_Central_sr_legacy_food_csv_2018-04/FoodData_Central_sr_legacy_food_csv_2018-04'
OUT_TS = ROOT / 'Backend/src/meal-plans/side-foods.data.ts'
OUT_JSON = ROOT / 'Report/report_assets/side_foods_ch128.json'

# key -> FDC nutrient id (SR Legacy), units as in Backend micronutrients.ts
NUTRIENTS = {
    'calories': 1008, 'proteinG': 1003, 'fatG': 1004, 'carbohydrateG': 1005,
    'saturatedFatG': 1258, 'fiberG': 1079, 'sugarG': 2000, 'sodiumMg': 1093,
    'vitaminA': 1106, 'vitaminC': 1162, 'vitaminD': 1114, 'vitaminE': 1109,
    'vitaminB6': 1175, 'folate': 1190, 'vitaminB12': 1178, 'calcium': 1087,
    'iron': 1089, 'magnesium': 1090, 'zinc': 1095, 'potassium': 1092,
}
MICRO = ['vitaminA', 'vitaminC', 'vitaminD', 'vitaminE', 'vitaminB6', 'folate', 'vitaminB12',
         'calcium', 'iron', 'magnesium', 'zinc', 'potassium']

VEGAN = {'vegetarian': True, 'vegan': True, 'dairy_free': True, 'nut_free': True, 'gluten_free': True}
DAIRY = {**VEGAN, 'vegan': False, 'dairy_free': False}
NUT = {**VEGAN, 'nut_free': False}
EGG = {**VEGAN, 'vegan': False}
FISH = {**VEGAN, 'vegetarian': False, 'vegan': False}
MILK_WORDS = ['milk', 'dairy', 'lactose']

# (key, English name, SR Legacy description, portion description, fraction, portion label, kind, flags, words)
FOODS = [
    ('banana', 'Banana', 'Bananas, raw', '1 medium (7" to 7-7/8" long)', 1, '1 medium banana', 'fruit', VEGAN, ['banana']),
    ('apple', 'Apple', "Apples, raw, with skin (Includes foods for USDA's Food Distribution Program)", '1 medium (3" dia)', 1, '1 medium apple', 'fruit', VEGAN, ['apple']),
    ('orange', 'Orange', 'Oranges, raw, all commercial varieties', '1 fruit (2-5/8" dia)', 1, '1 orange', 'fruit', VEGAN, ['orange', 'citrus']),
    ('mango', 'Mango', 'Mangos, raw', '1 cup pieces', 1, '1 cup mango pieces', 'fruit', VEGAN, ['mango']),
    ('kiwi', 'Kiwifruit', 'Kiwifruit, green, raw', '1 fruit (2" dia)', 1, '1 kiwifruit', 'fruit', VEGAN, ['kiwi']),
    ('strawberries', 'Strawberries', 'Strawberries, raw', '1 cup, halves', 1, '1 cup strawberry halves', 'fruit', VEGAN, ['strawberry', 'berry']),
    ('blueberries', 'Blueberries', 'Blueberries, raw', '1 cup', 1, '1 cup blueberries', 'fruit', VEGAN, ['blueberry', 'berry']),
    ('cantaloupe', 'Cantaloupe', 'Melons, cantaloupe, raw', '1 cup, cubes', 1, '1 cup cantaloupe cubes', 'fruit', VEGAN, ['cantaloupe', 'melon']),
    ('papaya', 'Papaya', 'Papayas, raw', '1 cup 1" pieces', 1, '1 cup papaya pieces', 'fruit', VEGAN, ['papaya']),
    ('guava', 'Guava', 'Guavas, common, raw', '1 fruit, without refuse', 1, '1 guava', 'fruit', VEGAN, ['guava']),
    ('avocado', 'Avocado', 'Avocados, raw, all commercial varieties', '1 avocado, NS as to Florida or California', 0.5, '1/2 avocado', 'fruit', VEGAN, ['avocado']),
    ('grapes', 'Grapes', 'Grapes, red or green (European type, such as Thompson seedless), raw', '1 cup', 1, '1 cup grapes', 'fruit', VEGAN, ['grape']),
    ('pineapple', 'Pineapple', 'Pineapple, raw, all varieties', '1 cup, chunks', 1, '1 cup pineapple chunks', 'fruit', VEGAN, ['pineapple']),
    ('watermelon', 'Watermelon', 'Watermelon, raw', '1 cup, diced', 1, '1 cup watermelon', 'fruit', VEGAN, ['watermelon', 'melon']),
    ('peach', 'Peach', 'Peaches, yellow, raw', '1 medium (2-2/3" dia)', 1, '1 medium peach', 'fruit', VEGAN, ['peach']),
    ('pear', 'Pear', 'Pears, raw', '1 medium', 1, '1 medium pear', 'fruit', VEGAN, ['pear']),
    ('dried_apricots', 'Dried apricots', 'Apricots, dried, sulfured, uncooked', '1 half', 10, '10 dried apricot halves', 'fruit', VEGAN, ['apricot', 'dried fruit', 'sulfite']),
    ('prunes', 'Prunes', 'Plums, dried (prunes), uncooked', '1 prune, pitted', 5, '5 prunes', 'fruit', VEGAN, ['prune', 'plum', 'dried fruit']),
    ('dried_figs', 'Dried figs', 'Figs, dried, uncooked', '1 fig', 3, '3 dried figs', 'fruit', VEGAN, ['fig', 'dried fruit']),
    ('yogurt_lowfat', 'Plain low-fat yogurt', 'Yogurt, plain, low fat', '1 container (6 oz)', 1, '1 container (6 oz)', 'dairy', DAIRY, ['yogurt', 'yoghurt', *MILK_WORDS]),
    ('greek_yogurt', 'Plain nonfat Greek yogurt', "Yogurt, Greek, plain, nonfat (Includes foods for USDA's Food Distribution Program)", '1 container', 1, '1 container (170 g)', 'dairy', DAIRY, ['yogurt', 'yoghurt', 'greek yogurt', *MILK_WORDS]),
    ('milk_2', 'Milk, 2 %, vitamin D added', 'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D', '1 cup', 1, '1 cup', 'dairy', DAIRY, MILK_WORDS),
    ('milk_skim', 'Skim milk, vitamin D added', 'Milk, nonfat, fluid, with added vitamin A and vitamin D (fat free or skim)', '1 cup', 1, '1 cup', 'dairy', DAIRY, ['skim milk', *MILK_WORDS]),
    ('mozzarella', 'Part-skim mozzarella', 'Cheese, mozzarella, part skim milk', '1 oz', 1, '1 oz (28 g)', 'dairy', DAIRY, ['cheese', 'mozzarella', *MILK_WORDS]),
    ('cottage_cheese', 'Low-fat cottage cheese, no salt added', 'Cheese, cottage, lowfat, 1% milkfat, no sodium added', '4 oz', 1, '4 oz (113 g)', 'dairy', DAIRY, ['cheese', 'cottage cheese', *MILK_WORDS]),
    ('soymilk', 'Soy milk, calcium and vitamin D added', 'Soymilk, original and vanilla, with added calcium, vitamins A and D', '1 cup', 1, '1 cup', 'soy', VEGAN, ['soy', 'soya', 'soybean', 'soymilk', 'soy milk']),
    ('orange_juice_d', 'Orange juice, calcium and vitamin D added', 'Orange juice, chilled, includes from concentrate, with added calcium and vitamin D', '1 cup', 1, '1 cup', 'fruit', VEGAN, ['orange', 'orange juice', 'juice', 'citrus']),
    ('almonds', 'Almonds', 'Nuts, almonds', '1 oz (23 whole kernels)', 1, '1 oz (23 almonds)', 'nuts', NUT, ['almond', 'nut', 'tree nut']),
    ('sunflower_seeds', 'Sunflower seeds, unsalted', 'Seeds, sunflower seed kernels, dry roasted, without salt', '1 oz', 1, '1 oz (28 g)', 'seeds', VEGAN, ['sunflower', 'seed']),
    ('walnuts', 'Walnuts', 'Nuts, walnuts, english', '1 oz (14 halves)', 1, '1 oz (14 halves)', 'nuts', NUT, ['walnut', 'nut', 'tree nut']),
    ('peanuts', 'Peanuts, unsalted', 'Peanuts, all types, dry-roasted, without salt', '1 oz', 1, '1 oz (28 g)', 'nuts', NUT, ['peanut', 'nut', 'groundnut', 'legume']),
    ('cashews', 'Cashews, unsalted', 'Nuts, cashew nuts, dry roasted, without salt added', '1 oz', 1, '1 oz (28 g)', 'nuts', NUT, ['cashew', 'nut', 'tree nut']),
    ('pumpkin_seeds', 'Pumpkin seeds', 'Seeds, pumpkin and squash seed kernels, dried', '1 oz', 1, '1 oz (28 g)', 'seeds', VEGAN, ['pumpkin', 'pepita', 'seed', 'squash']),
    ('hazelnuts', 'Hazelnuts', 'Nuts, hazelnuts or filberts', '1 oz (21 whole kernels)', 1, '1 oz (21 hazelnuts)', 'nuts', NUT, ['hazelnut', 'filbert', 'nut', 'tree nut']),
    ('chia_seeds', 'Chia seeds', 'Seeds, chia seeds, dried', '1 oz', 1, '1 oz (28 g)', 'seeds', VEGAN, ['chia', 'seed']),
    ('carrot', 'Carrot sticks', 'Carrots, raw', '1 medium', 1, '1 medium carrot', 'vegetable', VEGAN, ['carrot']),
    ('red_pepper', 'Red bell pepper', 'Peppers, sweet, red, raw', '1 medium (approx 2-3/4" long, 2-1/2 dia.)', 1, '1 medium red pepper', 'vegetable', VEGAN, ['pepper', 'bell pepper', 'capsicum']),
    ('tomato', 'Tomato', 'Tomatoes, red, ripe, raw, year round average', '1 medium whole (2-3/5" dia)', 1, '1 medium tomato', 'vegetable', VEGAN, ['tomato', 'nightshade']),
    ('broccoli', 'Broccoli', 'Broccoli, raw', '1 cup chopped', 1, '1 cup chopped', 'vegetable', VEGAN, ['broccoli']),
    ('sweet_potato', 'Baked sweet potato', 'Sweet potato, cooked, baked in skin, flesh, without salt', '1 medium (2" dia, 5" long, raw)', 1, '1 medium sweet potato', 'vegetable', VEGAN, ['sweet potato', 'potato', 'yam']),
    ('uv_mushrooms', 'Mushrooms exposed to UV light', 'Mushrooms, brown, italian, or crimini, exposed to ultraviolet light, raw', '1 cup whole', 1, '1 cup whole', 'vegetable', VEGAN, ['mushroom', 'crimini', 'fungi']),
    ('edamame', 'Edamame', 'Edamame, frozen, prepared', '1 cup', 0.5, '1/2 cup', 'soy', VEGAN, ['edamame', 'soy', 'soybean', 'soya', 'legume']),
    ('tofu', 'Firm tofu (calcium set)', 'Tofu, raw, firm, prepared with calcium sulfate', '0.25 block', 1, '1/4 block (81 g)', 'soy', VEGAN, ['tofu', 'soy', 'soybean', 'soya']),
    ('hummus', 'Hummus', 'Hummus, commercial', '1 tbsp', 2, '2 tbsp', 'legume', VEGAN, ['hummus', 'chickpea', 'garbanzo', 'sesame', 'tahini', 'legume']),
    ('egg', 'Hard-boiled egg', 'Egg, whole, cooked, hard-boiled', '1 large', 1, '1 large egg', 'egg', EGG, ['egg']),
    ('salmon', 'Canned pink salmon', 'Fish, salmon, pink, canned, drained solids', '3 oz', 1, '3 oz (85 g)', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('sardines', 'Canned sardines in oil', 'Fish, sardine, Atlantic, canned in oil, drained solids with bone', '1 can (3.75 oz)', 1, '1 can (92 g)', 'fish', FISH, ['sardine', 'fish', 'seafood', 'meat']),
    # ch112: vitamin D foods (rule in the module docstring)
    ('smoked_salmon', 'Smoked salmon (chinook)', 'Fish, salmon, chinook, smoked', '1 oz, boneless', 2, '2 oz (57 g)', 'fish', FISH, ['salmon', 'smoked salmon', 'lox', 'fish', 'seafood', 'meat']),
    ('tuna_canned', 'Canned light tuna in oil', 'Fish, tuna, light, canned in oil, drained solids', '3 oz', 1, '3 oz (85 g)', 'fish', FISH, ['tuna', 'fish', 'seafood', 'meat']),
    ('mackerel_canned', 'Canned jack mackerel', 'Fish, mackerel, jack, canned, drained solids', '1 oz, boneless', 3, '3 oz (85 g)', 'fish', FISH, ['mackerel', 'fish', 'seafood', 'meat']),
    ('trout', 'Rainbow trout, cooked', 'Fish, trout, rainbow, farmed, cooked, dry heat', '1 fillet', 1, '1 fillet (71 g)', 'fish', FISH, ['trout', 'fish', 'seafood', 'meat']),
    ('tilapia', 'Tilapia, cooked', 'Fish, tilapia, cooked, dry heat', '1 fillet', 1, '1 fillet (87 g)', 'fish', FISH, ['tilapia', 'fish', 'seafood', 'meat']),
    ('almond_milk', 'Unsweetened almond milk, vitamin D added', 'Beverages, almond milk, unsweetened, shelf stable', '1 cup', 1, '1 cup', 'nuts', NUT, ['almond', 'almond milk', 'nut', 'tree nut']),
    ('yogurt_d', 'Nonfat vanilla yogurt, vitamin D added', 'Yogurt, vanilla or lemon flavor, nonfat milk, sweetened with low-calorie sweetener, fortified with vitamin D', '1 container (6 oz)', 1, '1 container (6 oz)', 'dairy', DAIRY, ['yogurt', 'yoghurt', *MILK_WORDS]),
    # ch113: foods picked from the SR Legacy pool (rule in the module docstring)
    ('turnip_greens_cooked', 'Turnip greens, cooked', 'Turnip greens, frozen, cooked, boiled, drained, without salt', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['turnip', 'turnip greens', 'leafy green']),
    ('spinach_cooked', 'Spinach, cooked', 'Spinach, cooked, boiled, drained, without salt', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['spinach', 'leafy green']),
    ('soy_milk_enhanced', 'Soy milk, enhanced', 'Soymilk (All flavors), enhanced', '1 cup', 1, '1 cup', 'soy', VEGAN, ['soy', 'soya', 'soybean', 'soymilk', 'soy milk']),
    ('lambsquarters_cooked', 'Lambsquarters, cooked', 'Lambsquarters, cooked, boiled, drained, without salt', '1 cup, chopped', 1, '1 cup, chopped', 'vegetable', VEGAN, ['lambsquarters', 'leafy green']),
    ('portabella_uv_grilled', 'Grilled portabella mushrooms (UV light)', 'Mushrooms, portabella, exposed to ultraviolet light, grilled', '1 cup sliced', 1, '1 cup sliced', 'vegetable', VEGAN, ['mushroom', 'portabella', 'portobello', 'fungi']),
    ('canned_sockeye_salmon', 'Canned sockeye salmon', 'Fish, salmon, sockeye, canned, drained solids', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('collard_greens_cooked', 'Collard greens, cooked', 'Collards, frozen, chopped, cooked, boiled, drained, without salt', '1 cup, chopped', 1, '1 cup, chopped', 'vegetable', VEGAN, ['collard', 'collards', 'leafy green']),
    ('sturgeon_cooked', 'Sturgeon, cooked', 'Fish, sturgeon, mixed species, cooked, dry heat', '3 oz', 1, '3 oz', 'fish', FISH, ['sturgeon', 'fish', 'seafood', 'meat']),
    ('orange_juice_ade', 'Orange juice, calcium and vitamins A, D, E added', 'Orange juice, chilled, includes from concentrate, with added calcium and vitamins A, D, E', '1 cup', 1, '1 cup', 'fruit', VEGAN, ['orange', 'orange juice', 'juice', 'citrus']),
    ('white_mushrooms_uv', 'White mushrooms (UV light)', 'Mushroom, white, exposed to ultraviolet light, raw', '1 cup pieces or slices', 1, '1 cup pieces or slices', 'vegetable', VEGAN, ['mushroom', 'fungi']),
    ('portabella_uv', 'Portabella mushrooms (UV light)', 'Mushrooms, portabella, exposed to ultraviolet light, raw', '1 cup diced', 1, '1 cup diced', 'vegetable', VEGAN, ['mushroom', 'portabella', 'portobello', 'fungi']),
    ('turnip_greens_and_turnips_cooked', 'Turnip greens and turnips, cooked', 'Turnip greens and turnips, frozen, cooked, boiled, drained, without salt', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['turnip', 'turnip greens', 'leafy green']),
    ('coho_salmon_cooked', 'Coho salmon, cooked', 'Fish, salmon, coho, wild, cooked, dry heat', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('sockeye_salmon_cooked', 'Sockeye salmon, cooked', 'Fish, salmon, sockeye, cooked, dry heat', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('frozen_spinach_cooked', 'Frozen spinach, cooked', 'Spinach, frozen, chopped or leaf, cooked, boiled, drained, without salt', '0.5 cup', 1, '0.5 cup', 'vegetable', VEGAN, ['spinach', 'leafy green']),
    ('fresh_turnip_greens_cooked', 'Fresh turnip greens, cooked', 'Turnip greens, cooked, boiled, drained, without salt', '1 cup, chopped', 1, '1 cup, chopped', 'vegetable', VEGAN, ['turnip', 'turnip greens', 'leafy green']),
    ('canned_spinach', 'Canned spinach, no salt added', 'Spinach, canned, no salt added, solids and liquids', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['spinach', 'leafy green']),
    ('canned_sockeye_salmon_with_bones', 'Canned sockeye salmon with bones', 'Salmon, sockeye, canned, total can contents', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('atlantic_herring_cooked', 'Atlantic herring, cooked', 'Fish, herring, Atlantic, cooked, dry heat', '1 fillet', 1, '1 fillet', 'fish', FISH, ['herring', 'fish', 'seafood', 'meat']),
    ('canned_sockeye_salmon_boneless', 'Canned sockeye salmon, skinless and boneless', 'Salmon, sockeye, canned, drained solids, without skin and bones', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('mustard_spinach_tendergreen', 'Mustard spinach (tendergreen)', 'Mustard spinach, (tendergreen), raw', '1 cup, chopped', 1, '1 cup, chopped', 'vegetable', VEGAN, ['mustard', 'mustard greens', 'spinach', 'leafy green']),
    ('atlantic_salmon_cooked', 'Atlantic salmon, cooked', 'Fish, salmon, Atlantic, farmed, cooked, dry heat', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('canned_turnip_greens', 'Canned turnip greens, no salt added', 'Turnip greens, canned, no salt added', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['turnip', 'turnip greens', 'leafy green']),
    ('canned_chum_salmon_with_bones', 'Canned chum salmon with bones', 'Fish, salmon, chum, canned, drained solids with bone', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('baked_butternut_squash', 'Baked butternut squash', 'Squash, winter, butternut, cooked, baked, without salt', '1 cup, cubes', 1, '1 cup, cubes', 'vegetable', VEGAN, ['squash', 'butternut', 'pumpkin']),
    ('pink_salmon_cooked', 'Pink salmon, cooked', 'Fish, salmon, pink, cooked, dry heat', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('conch_cooked', 'Conch, cooked', 'Mollusks, conch, baked or broiled', '1 cup, sliced', 1, '1 cup, sliced', 'fish', FISH, ['conch', 'mollusk', 'mollusc', 'shellfish', 'seafood', 'meat']),
    ('fresh_collard_greens_cooked', 'Fresh collard greens, cooked', 'Collards, cooked, boiled, drained, without salt', '1 cup, chopped', 1, '1 cup, chopped', 'vegetable', VEGAN, ['collard', 'collards', 'leafy green']),
    ('canned_pink_salmon_boneless', 'Canned pink salmon, skinless and boneless', 'Fish, Salmon, pink, canned, drained solids, without skin and bones', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('canned_pink_salmon_with_bones', 'Canned pink salmon with bones', 'Fish, salmon, pink, canned, total can contents', '3 oz', 1, '3 oz', 'fish', FISH, ['salmon', 'fish', 'seafood', 'meat']),
    ('skim_milk_calcium_added', 'Skim milk, calcium added', 'Milk, fluid, nonfat, calcium fortified (fat free or skim)', '1 cup', 1, '1 cup', 'dairy', DAIRY, ['skim milk', 'milk', 'dairy', 'lactose']),
    ('canned_peas_and_carrots', 'Canned peas and carrots, no salt added', 'Peas and carrots, canned, no salt added, solids and liquids', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['pea', 'peas', 'carrot', 'legume']),
    ('cranberry_juice_unsweetened', 'Cranberry juice, unsweetened', 'Cranberry juice, unsweetened', '1 cup', 1, '1 cup', 'fruit', VEGAN, ['cranberry', 'juice', 'berry']),
    ('garland_chrysanthemum_cooked', 'Garland chrysanthemum, cooked', 'Chrysanthemum, garland, cooked, boiled, drained, without salt', '1 cup (1" pieces)', 1, '1 cup (1" pieces)', 'vegetable', VEGAN, ['chrysanthemum', 'leafy green']),
    ('catjang_cowpeas_cooked', 'Catjang cowpeas, cooked', 'Cowpeas, catjang, mature seeds, cooked, boiled, without salt', '1 cup', 1, '1 cup', 'legume', VEGAN, ['cowpea', 'bean', 'pea', 'legume']),
    ('low_sodium_milk', 'Low-sodium milk', 'Milk, low sodium, fluid', '1 cup', 1, '1 cup', 'dairy', DAIRY, ['milk', 'dairy', 'lactose']),
    ('tofu_nigari', 'Firm tofu (calcium and nigari)', 'Tofu, firm, prepared with calcium sulfate and magnesium chloride (nigari)', '0.5 cup', 1, '0.5 cup', 'soy', VEGAN, ['tofu', 'soy', 'soybean', 'soya']),
    ('swiss_chard_cooked', 'Swiss chard, cooked', 'Chard, swiss, cooked, boiled, drained, without salt', '1 cup, chopped', 1, '1 cup, chopped', 'vegetable', VEGAN, ['chard', 'swiss chard', 'leafy green']),
    ('amaranth_leaves_cooked', 'Amaranth leaves, cooked', 'Amaranth leaves, cooked, boiled, drained, without salt', '1 cup', 1, '1 cup', 'vegetable', VEGAN, ['amaranth', 'leafy green']),
    ('milk_1pct', 'Milk, 1 %, vitamin D added', 'Milk, lowfat, fluid, 1% milkfat, with added vitamin A and vitamin D', '1 cup', 1, '1 cup', 'dairy', DAIRY, ['milk', 'dairy', 'lactose']),
    ('pacific_rockfish_cooked', 'Pacific rockfish, cooked', 'Fish, rockfish, Pacific, mixed species, cooked, dry heat', '1 fillet', 1, '1 fillet', 'fish', FISH, ['rockfish', 'fish', 'seafood', 'meat']),
]

# ch128: foods the National Kidney Foundation lists as low in potassium ("Potassium and Your CKD
# Diet", 2011) and the table lacked: rice, noodles, pasta, bread that is not wholegrain, applesauce.
# Offered ONLY to a person whose doctor advised less potassium: without them, what is left under
# 200 mg is mostly fish, egg, tofu and cheese, too much protein for kidney disease. The list's cakes,
# pies and cookies are left out (added sugar), and its drinks. Portions follow the list (1/2 cup).
# Flags and words set by hand, strict when unsure (commercial bread may hold milk, egg, soy).
STARCH = {**VEGAN, 'gluten_free': False}
LOW_POTASSIUM_FOODS = [
    ('white_rice', 'White rice, cooked', 'Rice, white, long-grain, regular, enriched, cooked', '1 cup', 0.5, '1/2 cup cooked', 'starch', VEGAN, ['rice', 'grain']),
    ('rice_noodles', 'Rice noodles, cooked', 'Rice noodles, cooked', '1 cup', 0.5, '1/2 cup cooked', 'starch', VEGAN, ['rice', 'noodle', 'grain']),
    ('pasta', 'Pasta, cooked', 'Pasta, cooked, enriched, without added salt', '1 cup spaghetti not packed', 0.5, '1/2 cup cooked', 'starch', STARCH, ['pasta', 'noodle', 'wheat', 'flour', 'gluten', 'egg', 'grain']),
    ('white_bread', 'White bread', 'Bread, white, commercially prepared (includes soft bread crumbs)', '1 slice', 1, '1 slice (25 g)', 'starch', {**STARCH, 'vegan': False, 'dairy_free': False}, ['bread', 'wheat', 'flour', 'gluten', 'yeast', 'soy', 'egg', 'grain'] + MILK_WORDS),
    ('applesauce', 'Applesauce, unsweetened', 'Applesauce, canned, unsweetened, with added ascorbic acid', '1 cup', 0.5, '1/2 cup', 'fruit', VEGAN, ['apple', 'applesauce']),
]


def read(name: str):
    with open(SR / name, encoding='utf-8', newline='') as handle:
        yield from csv.DictReader(handle)


def portion_text(row: dict, units: dict) -> str:
    unit = row['modifier'] or units.get(row['measure_unit_id'], '')
    amount = row['amount']
    if amount.endswith('.0'):
        amount = amount[:-2]
    return f"{amount} {unit} {row['portion_description']}".replace('  ', ' ').strip()


def main() -> None:
    sys.stdout.reconfigure(encoding='utf-8')
    by_description = {row['description']: row['fdc_id'] for row in read('food.csv')}
    wanted = {}
    for food in FOODS + LOW_POTASSIUM_FOODS:
        if food[2] not in by_description:
            raise SystemExit(f'SR Legacy has no food described {food[2]!r}')
        wanted[by_description[food[2]]] = food
    units = {row['id']: row['name'] for row in read('measure_unit.csv')}
    portions: dict[str, dict[str, float]] = {}
    for row in read('food_portion.csv'):
        if row['fdc_id'] in wanted:
            portions.setdefault(row['fdc_id'], {})[portion_text(row, units)] = float(row['gram_weight'])
    ids = {v: k for k, v in NUTRIENTS.items()}
    per100: dict[str, dict[str, float]] = {}
    for row in read('food_nutrient.csv'):
        if row['fdc_id'] in wanted and int(row['nutrient_id']) in ids:
            per100.setdefault(row['fdc_id'], {})[ids[int(row['nutrient_id'])]] = float(row['amount'])

    table = []
    for fdc_id, (key, name, description, portion, fraction, label, kind, flags, words) in wanted.items():
        options = portions.get(fdc_id, {})
        if portion not in options:
            raise SystemExit(f'{key}: no portion {portion!r}; SR Legacy has {sorted(options)}')
        grams = round(options[portion] * fraction, 2)
        values = per100.get(fdc_id, {})
        scaled = {k: (round(values[k] * grams / 100, 3) if k in values else None) for k in NUTRIENTS}
        for k in ('calories', 'proteinG', 'fatG', 'carbohydrateG'):
            if scaled[k] is None:
                raise SystemExit(f'{key}: SR Legacy has no {k}')
        table.append({
            'key': key, 'name': name, 'fdcId': int(fdc_id), 'description': description,
            'portion': label, 'usdaPortion': f'{portion} x {fraction}' if fraction != 1 else portion,
            'grams': grams, 'kind': kind, 'dietary': flags, 'words': words,
            'nutrition': {k: scaled[k] for k in NUTRIENTS if k not in MICRO},
            'micronutrients': {k: scaled[k] for k in MICRO},
        })
    table.sort(key=lambda food: food['key'])
    low_keys = {food[0] for food in LOW_POTASSIUM_FOODS}
    low = [food for food in table if food['key'] in low_keys]
    table = [food for food in table if food['key'] not in low_keys]

    OUT_JSON.write_text(json.dumps({
        'source': 'USDA FoodData Central SR Legacy 2018-04 (CC0)',
        'foods': len(table),
        'missingMicronutrients': {f['key']: [k for k, v in f['micronutrients'].items() if v is None] for f in table if None in f['micronutrients'].values()},
        'table': table,
        'lowPotassiumTable': low,
    }, ensure_ascii=False, indent=1), encoding='utf-8')
    body = json.dumps(table, ensure_ascii=False, indent=1)
    low_body = json.dumps(low, ensure_ascii=False, indent=1)
    OUT_TS.write_text(
        '// Generated by ML/src/preprocessing/build_side_foods.py (ch.111-113, 128) from USDA FoodData Central\n'
        '// SR Legacy 2018-04 (CC0). Do not edit: change the script and run it again.\n'
        "import type { SideFood } from './side-foods';\n\n"
        f'export const SIDE_FOODS: readonly SideFood[] = {body};\n\n'
        '/** Ch.128: only for a person advised to limit potassium (see the script). */\n'
        f'export const LOW_POTASSIUM_SIDE_FOODS: readonly SideFood[] = {low_body};\n',
        encoding='utf-8',
    )
    print(f'{len(table)} foods -> {OUT_TS.relative_to(ROOT)}, {OUT_JSON.relative_to(ROOT)}')
    for food in table + low:
        n, m = food['nutrition'], food['micronutrients']
        print(f"{food['key']:16} {food['grams']:7.1f} g {n['calories']:6.0f} kcal  D {m['vitaminD']}  E {m['vitaminE']}  Ca {m['calcium']}  A {m['vitaminA']}")


if __name__ == '__main__':
    main()
