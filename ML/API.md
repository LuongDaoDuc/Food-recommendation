# ML service API

Internal JSON HTTP service (`ML/src/service/server.py`), called only by the
Backend (`Backend/src/ml/ml-client.service.ts`). The Backend owns
authentication, persistence and authorization.

```
(repository root)  venv\Scripts\python.exe ML\src\service\server.py
```

| Variable | Default | Meaning |
|---|---|---|
| `ML_SERVICE_HOST` | `127.0.0.1` | bind address |
| `ML_SERVICE_PORT` | `8001` | port |
| `ML_SERVICE_TOKEN` | unset | shared secret; when set, every request except `GET /health` must send it in `X-Service-Token` |
| `ML_MACRO_FIT_WEIGHT` | `4.0` | weight of the macro-split fit in profile ranking (only for reproducing experiments) |

Loading the artifacts takes a while; until then `GET /health` answers 503
`{"status": "loading"}` (or `"failed"`).

## Errors

`{"error": "<message>"}` with 400 (invalid input), 401 (missing/wrong token),
404 (`not_found`, `recipe_not_found`), 500 (`internal_error`), 503 (not ready).

## Recipe summary (items of every list)

| Field | Type | Notes |
|---|---|---|
| `id` | int | Food.com recipe ID |
| `name` | string | lower-case Food.com name |
| `minutes` | number \| null | cooking time |
| `category` | string \| null | `breakfast`, `appetizer`, `main_dish`, `side_dish`, `dessert`, `beverage`, `salad`, `soup`, `bread`, `condiment`, `other` (rules v3, `ML/src/recommendation/categories.py`) |
| `calories` | number \| null | kcal per serving |
| `nutritionPdv` | object | `total_fat_pdv`, `sugar_pdv`, `sodium_pdv`, `protein_pdv`, `saturated_fat_pdv`, `carbohydrates_pdv` (% Daily Value, US FDA labels before 2016: fat 65 g, carbohydrate 300 g, protein 50 g, saturated fat 20 g, sodium 2400 mg) |
| `dietary` | object | `vegetarian`, `vegan`, `gluten_free`, `dairy_free`, `nut_free` (ingredient rules v2, `dietary.py`) |
| `ingredients` | string[] | |
| `tags` | string[] | first 15 tags |
| `ratingsCount` | int | number of Food.com ratings |
| `score` | number | only in ranked lists |

`condiment` (sauces, dressings, dips, crusts, doughs, spice mixes, ...) is
never used for a meal slot by the Backend.

## Endpoints

### `GET /health`
`{"status": "ready", "recipes", "interactions", "users", "hybridStrategy", "models": {...}}`

### `GET /recipes/{id}`
Recipe summary plus `description` and `steps`.

### `POST /recipes/batch`
`{"recipeIds": [int, ...]}` (1..200 positive integers): summaries in request
order; unknown IDs are skipped. Used for "my ratings" lists. `{"items": [...]}`

### `GET /recipes?q=<text>&limit=<1..50>`
Name search (2-80 characters), most rated first. `{"items": [...]}`

### `POST /recommendations/profile` (cold start, meal-plan candidates)

| Field | Type | Notes |
|---|---|---|
| `limit` | int 1..200 | default 10 |
| `categories` | string[] | allowed categories (see above) |
| `dietary` | string[] | flags that must hold (strict) |
| `excludedIngredients` | string[] | typed string (reviewed exceptions) and its singular/plural; group words (dairy, gluten, fish, shellfish, crustaceans, molluscs, seafood, nuts, tree nuts, soy, meat, poultry) also exclude foods of the group; not an allergen guarantee |
| `excludeRecipeIds` | int[] ≤ 2000 | |
| `maxCookMinutes` | int 1..1440 | |
| `maxCaloriesPerRecipe` | number > 0 | |
| `cuisines`, `favoriteIngredients` | string[] | score bonuses; a recipe of several favourite cuisines gets the cuisine bonus once, and tags are compared whole (`recommendation/cuisines.py`). The hybrid list is re-ranked with weight ML_HYBRID_TASTE_WEIGHT (0.05; 0 = off) and keeps a share ML_HYBRID_CUISINE_SHARE (0.5; 0 = off) of its places for the cuisines, in turn |
| `balanceCuisines` | boolean | `/recommendations/profile` only: takes the recipes of each cuisine in turn, then fills up with the usual ranking |
| `perCuisineLimit` | integer | `/recommendations/profile` only: after the usual `limit` items, which then get no cuisine bonus, adds up to this many per cuisine (the list gets longer than `limit`) |
| `targetCaloriesPerMeal` | number > 0 | calorie-fit score `2 / (1 + |kcal - target| / target)` |
| `targetMacroShares` | `{protein, fat, carbohydrate}` fractions, sum ≈ 1 | macro-fit score `4 × (1 − L1 distance / 2)` between the recipe's and the target protein/fat/carbohydrate shares of energy |
| `strict` | bool | default true: no fallback when filters leave nothing |

Score = calorie fit + macro fit + cuisine (2.0) + favourite ingredient (1.0)
+ 0.1 × log(1 + ratings). `{"items": [...]}`

### `POST /recommendations/hybrid` (users with history)
`userId` (string ≤ 64), `seedRecipeIds` (liked, 1..20), `ratedRecipeIds`
(≤ 2000), `limit`, plus the filters above. Default strategy `blend_rrf`:
reciprocal rank fusion (k = 10) of Item-CF (weight 1) and TF-IDF content
similarity (weight 0.5), 100 candidates per source; topped up with the profile
ranking when filters leave fewer than `limit`. Popularity has weight 0 since
ch.57 (`ML_BLEND_PROFILE=ch19` restores the earlier blend of all three).

`targetCaloriesPerMeal` (number > 0, ch.59): the fused candidates are
re-ordered by `(1 − w) × score / max score + w / (1 + |kcal − target| / target)`
with `w = CONFIG['hybrid_calorie_weight']` (default 0.7, env
`ML_HYBRID_CALORIE_WEIGHT`; 0 keeps the hybrid order). The top-up uses the same
target.

### `POST /recommendations/similar`
`recipeIds` (1..20), `limit` (1..50): TF-IDF content similarity.
