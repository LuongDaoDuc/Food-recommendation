import pandas as pd

from .config import logger
from .database import (
    load_user_profile_db, save_rating_db, save_user_profile_db
)


DIETARY_OPTIONS = {
    'vegetarian': 'Vegetarian',
    'vegan': 'Vegan',
    'gluten_free': 'Gluten-free',
    'dairy_free': 'Dairy-free',
    'nut_free': 'Nut-free',
}
CUISINE_OPTIONS = [
    'italian', 'mexican', 'chinese', 'indian', 'french', 'japanese', 'thai',
    'mediterranean', 'american', 'middle_eastern', 'spanish', 'greek',
]


def create_user_profile_interaction(username=None):
    """Prompt for and save a user's recipe preferences."""
    print("\n===== NEW USER PROFILE CREATION =====")
    if username is None:
        while True:
            username = input("Enter username: ").strip()
            if username:
                break
            print("Username cannot be empty.")
    else:
        username = str(username).strip()
        if not username:
            raise ValueError("Username cannot be empty.")

    profile_data = load_user_profile_db(username)
    if profile_data:
        logger.info("Updating profile for %s.", username)
    else:
        logger.info("Creating new profile for %s.", username)

    profile = {
        'username': username,
        'dietary_preferences': {},
        'preferred_cuisines': [],
        'favorite_ingredients': [],
    }

    print("\n--- Dietary Preferences ---")
    for key, description in DIETARY_OPTIONS.items():
        profile['dietary_preferences'][key] = (
            input(
                "Are you {}? (y/n, default n): ".format(description)
            ).strip().lower() == 'y'
        )

    print("\n--- Cuisine Preferences ---")
    for index, cuisine in enumerate(CUISINE_OPTIONS, 1):
        print("{}. {}".format(index, cuisine.title()))
    while True:
        choices = input(
            "Preferred cuisines (nums comma-separated, e.g. 1,3 or blank): "
        ).strip()
        if not choices:
            break
        try:
            indices = [
                int(value.strip()) - 1
                for value in choices.split(',')
                if value.strip().isdigit()
            ]
            if all(0 <= index < len(CUISINE_OPTIONS) for index in indices):
                profile['preferred_cuisines'] = [
                    CUISINE_OPTIONS[index] for index in indices
                ]
                break
            print("Invalid selection number.")
        except ValueError:
            print("Invalid format.")

    favorite_ingredients = input(
        "Favorite ingredients (comma-separated or blank): "
    ).strip()
    if favorite_ingredients:
        profile['favorite_ingredients'] = [
            item.strip().lower()
            for item in favorite_ingredients.split(',')
            if item.strip()
        ]

    while True:
        cook_time = input("Max cooking time in minutes (blank for any): ").strip()
        if not cook_time:
            profile['max_cook_time'] = None
            break
        if cook_time.isdigit() and int(cook_time) > 0:
            profile['max_cook_time'] = int(cook_time)
            break
        print("Enter a positive number or leave blank.")

    save_user_profile_db(profile)
    return profile


def _display_selected_recipe(recipe_id, recipes_df):
    """Display details from the unique matching row in the recipe dataset."""
    if recipes_df is None or 'id' not in recipes_df.columns:
        print("Recipe details unavailable: recipe dataset is not available.")
        return None

    matching_rows = recipes_df[recipes_df['id'] == recipe_id]
    if len(matching_rows) != 1:
        logger.warning(
            "Cannot display recipe ID %s: found %d matching dataset rows.",
            recipe_id, len(matching_rows)
        )
        print("Recipe details unavailable: dataset record was not found.")
        return None

    recipe = matching_rows.iloc[0]
    name = recipe.get('name')
    print("\n===== SELECTED RECIPE =====")
    print(
        "Recipe Name: {}".format(
            name if isinstance(name, str) and name.strip()
            else "Not available"
        )
    )

    ingredients = recipe.get('ingredients')
    if isinstance(ingredients, (list, tuple)) and ingredients:
        print("Ingredients:")
        for ingredient in ingredients:
            if ingredient is not None and not pd.isna(ingredient):
                print("  - {}".format(ingredient))
    elif isinstance(ingredients, str) and ingredients.strip():
        print("Ingredients:\n  - {}".format(ingredients))
    else:
        print("Ingredients: Not available")

    nutrient_markers = (
        'calor', 'protein', 'fat', 'carb', 'sugar', 'sodium', 'fiber',
        'cholesterol', 'vitamin', 'calcium', 'iron', 'potassium',
    )
    nutrition_columns = [
        column for column in recipes_df.columns
        if column.lower() != 'nutrition'
        and any(marker in column.lower() for marker in nutrient_markers)
    ]
    print("Nutrition:")
    if not nutrition_columns:
        print("  Not available")
    for column in nutrition_columns:
        value = recipe[column]
        value_text = (
            "Not available"
            if value is None or pd.isna(value) else str(value)
        )
        print("  {}: {}".format(column.replace('_', ' ').title(), value_text))
    print("=" * 28)
    return recipe


def rate_recipe_ui(user_identifier, displayed_recs, is_new_user,
                   recipes_df=None):
    """Display the selected dataset row, then prompt for and store a rating."""
    if not displayed_recs:
        print("No recommendations to rate.")
        return
    print("\n--- Rate a Recipe ---")
    for index, recipe in enumerate(displayed_recs, 1):
        print("{}. {}".format(index, recipe['name']))

    while True:
        try:
            choice = int(input(
                "Recipe number (1-{} or 0 to skip): ".format(
                    len(displayed_recs)
                )
            ).strip())
            if 0 <= choice <= len(displayed_recs):
                break
            print("Enter a number from 0 to {}.".format(len(displayed_recs)))
        except ValueError:
            print("Invalid input.")
    if choice == 0:
        return

    selected_rec = displayed_recs[choice - 1]
    recipe = _display_selected_recipe(selected_rec['id'], recipes_df)
    recipe_name = (
        recipe.get('name')
        if recipe is not None
        and isinstance(recipe.get('name'), str)
        and recipe.get('name').strip()
        else "Recipe ID {}".format(selected_rec['id'])
    )
    while True:
        try:
            rating = int(input(
                "Your rating for '{}' (1-5): ".format(recipe_name)
            ).strip())
            if 1 <= rating <= 5:
                break
            print("Rating must be from 1 to 5.")
        except ValueError:
            print("Invalid input.")

    user_id = (
        user_identifier['username']
        if is_new_user else str(user_identifier)
    )
    save_rating_db(user_id, selected_rec['id'], rating)
    print("Rating saved. Thank you!")


def display_recs_ui(recs_list, title):
    """Display recommended recipes and their available details."""
    print("\n===== {} =====".format(title))
    if not recs_list:
        print("No recommendations to display.")
        return

    for index, recipe in enumerate(recs_list, 1):
        name = recipe.get('name')
        if not isinstance(name, str) or not name.strip():
            name = "Recipe name unavailable"
        ingredients = recipe.get('ingredients')
        if isinstance(ingredients, list):
            ingredient_text = ', '.join(
                str(item) for item in ingredients if item is not None
            )
            if not ingredient_text:
                ingredient_text = "Ingredients unavailable"
        else:
            ingredient_text = "Ingredients unavailable"
        minutes = recipe.get('minutes')
        if minutes is None or pd.isna(minutes):
            minutes = "not listed"
        print(
            "{}. {} (Score: {:.2f})".format(
                index, name, recipe.get('score', 0)
            )
        )
        print(
            "   Cook: {} mins | Ingredients: {}...".format(
                minutes, ingredient_text
            )
        )
        print("-" * 20)
