# Dataset Directory

This directory should contain the Food.com Recipe and Interaction Dataset files.

> The current app uses four files here: `RAW_recipes.csv`, `RAW_interactions.csv`,
> `recipes.csv` and `recipes_w_search_terms.csv`. Where to download each one and
> how to rebuild everything from them: [`ML/DATA_AND_MODELS.md`](../../DATA_AND_MODELS.md).

## Required Dataset Files

### Download Instructions
1. Visit [Food.com Recipes and Interactions on Kaggle](https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions)
2. Download the dataset (requires Kaggle account)
3. Extract and place the following files in this directory:
   - `RAW_recipes.csv` (180,000+ recipes)
   - `RAW_interactions.csv` (700,000+ user interactions)

### Dataset Overview
This dataset is derived from Food.com and contains:
- **Recipe Data**: Ingredients, cooking instructions, nutritional information, tags, and cooking time
- **User Interactions**: Ratings (1-5 stars) and text reviews from users
- **Time Range**: Data collected over several years of Food.com activity

## Data Format Specifications

### RAW_recipes.csv (Expected columns)
- `id`: Unique recipe identifier (integer)
- `name`: Recipe name (string)
- `minutes`: Cooking time in minutes (integer)
- `contributor_id`: User who submitted the recipe (integer)
- `submitted`: Date recipe was submitted (date)
- `tags`: Recipe tags/categories as string representation of list
- `nutrition`: Nutritional information as string representation of list [calories, total fat (%DV), sugar (%DV), sodium (%DV), protein (%DV), saturated fat (%DV), carbohydrates (%DV)]
- `n_steps`: Number of cooking steps (integer)
- `steps`: Cooking instructions as string representation of list
- `description`: Recipe description (string)
- `ingredients`: List of ingredients as string representation of list
- `n_ingredients`: Number of ingredients (integer)

### RAW_interactions.csv (Expected columns)
- `user_id`: Unique user identifier (integer)
- `recipe_id`: Recipe identifier matching recipes.csv (integer)
- `date`: Interaction date (date)
- `rating`: User rating 0-5 (0 means no rating, review only) (integer)
- `review`: User review text (string, can be empty)

## Dataset Attribution

**Original Source**: Food.com
**Kaggle Dataset**: [Food.com Recipes and Interactions](https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions)
**Related Research**: Recipe1M+ Dataset
**License**: Please check the dataset license on Kaggle before use

### Academic Citation
If you use this dataset in academic work, please cite:
```
@misc{food_com_dataset,
  title={Food.com Recipes and User Interactions Dataset},
  author={Various Contributors},
  year={2019},
  publisher={Kaggle},
  url={https://www.kaggle.com/datasets/shuyangli94/food-com-recipes-and-user-interactions}
}
```

## File Size Information
- `RAW_recipes.csv`: ~500MB
- `RAW_interactions.csv`: ~300MB
- **Total**: ~800MB

These files are not included in the Git repository due to their large size.
