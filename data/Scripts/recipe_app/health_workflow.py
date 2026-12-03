import numpy as np

from health_calculator import (
    calculate_body_fat, calculate_daily_calorie_target
)

from .config import logger
from .database import save_health_plan_db, save_weekly_meal_plan_db
from recommendation.data_loader import load_and_prepare_data
from recommendation.recommendations import recommend_for_new_user
from .ui import (
    create_user_profile_interaction, display_recs_ui, rate_recipe_ui
)


def run_health_calculator_ui(user_id=None):
    """Prompt for health metrics, display estimates, and save the selected plan."""
    print("\n===== HEALTH & CALORIE CALCULATOR =====")
    gender = input("Gender (male/female): ").strip()
    age = input("Age (years): ").strip()
    height_cm = input("Height (cm): ").strip()
    weight_kg = input("Weight (kg): ").strip()

    print("Activity levels: sedentary, light, moderate, active, very_active")
    activity_level = input("Activity level: ").strip()
    print("Goals: lose_weight, lose_weight_mild, maintain, gain_weight_mild, gain_weight "
          "(allowed goals depend on BMI; age 18-45)")
    goal = input("Goal: ").strip()

    try:
        body_fat = calculate_body_fat(gender, age, height_cm, weight_kg)
        calorie_results = calculate_daily_calorie_target(
            gender, age, height_cm, weight_kg, activity_level, goal
        )
    except ValueError as error:
        print("Invalid health-calculator input: {}".format(error))
        return

    if calorie_results['target_daily_calories'] <= 0:
        print(
            "The calculated calorie target must be positive; "
            "check the entered metrics."
        )
        return

    print("\n===== CALCULATED RESULTS =====")
    print("BMI: {:.2f} ({})".format(
        calorie_results['bmi'], calorie_results['bmi_category']
    ))
    print("Estimated body fat: {:.1f}% ({})".format(
        body_fat['body_fat_percentage'], body_fat['category']
    ))
    print("BMR: {} kcal/day".format(calorie_results['bmr_kcal']))
    print("TDEE: {} kcal/day".format(calorie_results['tdee_kcal']))
    print("Target daily calories: {} kcal/day".format(
        calorie_results['target_daily_calories']
    ))

    if user_id is None:
        user_id = input("\nUser ID or username to save this plan: ").strip()
    else:
        user_id = str(user_id).strip()
    if not user_id:
        print("A user ID or username is required to save the plan.")
        return

    try:
        save_health_plan_db(
            user_id, gender.strip().lower(), float(age), float(height_cm),
            float(weight_kg), activity_level.strip().lower(),
            goal.strip().lower(), body_fat, calorie_results
        )
    except RuntimeError as error:
        logger.error(
            "Health-plan database save failed: %s", error, exc_info=True
        )
        print(str(error))
        return
    print("Health plan saved for {}.".format(user_id))
    return {
        "user_id": user_id,
        "gender": gender.strip().lower(),
        "age": float(age),
        "height_cm": float(height_cm),
        "weight_kg": float(weight_kg),
        "activity_level": activity_level.strip().lower(),
        "goal": goal.strip().lower(),
        "body_fat": body_fat,
        "calorie_results": calorie_results,
    }


def build_weekly_meal_plan(recommendations, meals_per_day,
                           target_daily_calories, days=7):
    """Organize unique recipe recommendations into a meal schedule."""
    if (
        isinstance(meals_per_day, bool)
        or not isinstance(meals_per_day, int)
        or not 3 <= meals_per_day <= 8
    ):
        raise ValueError("meals_per_day must be a whole number from 3 to 8.")
    if isinstance(days, bool) or not isinstance(days, int) or days <= 0:
        raise ValueError("days must be a positive whole number.")
    if isinstance(target_daily_calories, bool):
        raise ValueError("target_daily_calories must be positive and finite.")
    try:
        target_daily_calories = float(target_daily_calories)
    except (TypeError, ValueError):
        raise ValueError(
            "target_daily_calories must be a positive number."
        ) from None
    if not np.isfinite(target_daily_calories) or target_daily_calories <= 0:
        raise ValueError("target_daily_calories must be positive and finite.")

    required_recipes = meals_per_day * days
    if len(recommendations) < required_recipes:
        raise ValueError(
            "The active dietary filters produced {} recipes; {} are needed "
            "for a {}-day plan.".format(
                len(recommendations), required_recipes, days
            )
        )

    meal_names = ["Breakfast", "Lunch", "Dinner"]
    meal_names.extend(
        "Snack {}".format(index)
        for index in range(1, meals_per_day - len(meal_names) + 1)
    )
    scheduled_days = []
    for day_index in range(days):
        daily_recipes = recommendations[
            day_index * meals_per_day:(day_index + 1) * meals_per_day
        ]
        calories_known = all(
            recipe.get("calories") is not None for recipe in daily_recipes
        )
        meals = [
            {
                "meal": meal_names[index],
                "recipe_id": str(recipe["id"]),
                "name": str(recipe["name"]),
                "calories": recipe.get("calories"),
            }
            for index, recipe in enumerate(daily_recipes)
        ]
        daily_calories = (
            round(sum(recipe["calories"] for recipe in daily_recipes))
            if calories_known else None
        )
        scheduled_days.append({
            "day": "Day {}".format(day_index + 1),
            "meals": meals,
            "estimated_calories": daily_calories,
        })

    return {
        "days": scheduled_days,
        "meals_per_day": meals_per_day,
        "target_daily_calories": target_daily_calories,
        "calorie_matching": "ranked by per-meal calorie relevance",
    }


def display_weekly_meal_plan(weekly_plan):
    """Display the weekly plan with an explicit nutrition-data caveat."""
    print("\n===== 7-DAY CALORIE-AWARE MEAL SUGGESTIONS =====")
    print(
        "Daily target: {} kcal | Meals/day: {}".format(
            weekly_plan["target_daily_calories"],
            weekly_plan["meals_per_day"]
        )
    )
    print(
        "Recipe calories guide ranking only; daily totals are estimates, "
        "not a guaranteed nutritional plan."
    )
    for day in weekly_plan["days"]:
        estimated = day["estimated_calories"]
        total = (
            "{} kcal estimated".format(estimated)
            if estimated is not None else "calorie total unavailable"
        )
        print("\n{} ({})".format(day["day"], total))
        for meal in day["meals"]:
            calories = meal["calories"]
            calorie_text = (
                "{} kcal".format(round(calories))
                if calories is not None else "calories unavailable"
            )
            print("  {}: {} ({})".format(
                meal["meal"], meal["name"], calorie_text
            ))
    print(
        "\nMacro and micronutrient targets are not enforced: the available "
        "recipe data does not provide complete per-serving nutrient values."
    )
    print(
        "Dietary tags are informational and do not guarantee allergen safety; "
        "review recipe ingredients."
    )


def run_health_guided_weekly_plan():
    """Run the health, dietary-profile, and seven-day recipe workflow."""
    user_id = input("Enter username or user ID: ").strip()
    if not user_id:
        print("Username or user ID cannot be empty.")
        return

    health_data = run_health_calculator_ui(user_id)
    if health_data is None:
        return

    while True:
        meals_text = input(
            "Meals per day (3-8; includes breakfast, lunch, and dinner): "
        ).strip()
        try:
            meals_per_day = int(meals_text)
        except ValueError:
            print("Enter a whole number from 3 to 8.")
            continue
        if 3 <= meals_per_day <= 8:
            break
        print("Meals per day must be from 3 to 8.")

    profile = create_user_profile_interaction(user_id)
    target_calories = health_data["calorie_results"]["target_daily_calories"]
    calories_per_meal = target_calories / meals_per_day
    required_recipes = 7 * meals_per_day

    try:
        data_cache = load_and_prepare_data()
    except Exception:
        logger.error(
            "Could not load recipe data for weekly planning.", exc_info=True
        )
        print("Could not load recipe data; the weekly plan was not generated.")
        return

    try:
        recommendations = recommend_for_new_user(
            profile,
            data_cache["recipes_df"],
            data_cache["n_ratings_map"],
            required_recipes,
            target_calories_per_meal=calories_per_meal,
            strict_dietary_filters=True,
        )
    except ValueError as error:
        logger.error("Could not rank health-guided recommendations: %s", error)
        print(
            "Could not generate calorie-aware recommendations: {}".format(
                error
            )
        )
        return

    if len(recommendations) < required_recipes:
        print(
            "Only {} recipes matched the active dietary filters and had "
            "calorie data; {} are required. No incomplete weekly plan was "
            "saved.".format(len(recommendations), required_recipes)
        )
        if recommendations:
            display_recs_ui(recommendations, "AVAILABLE MATCHING RECIPES")
        return

    weekly_plan = build_weekly_meal_plan(
        recommendations, meals_per_day, target_calories
    )
    try:
        save_weekly_meal_plan_db(
            user_id, target_calories, health_data["goal"],
            meals_per_day, weekly_plan
        )
    except RuntimeError as error:
        logger.error("Weekly meal-plan save failed: %s", error, exc_info=True)
        print(str(error))
        return

    display_weekly_meal_plan(weekly_plan)
    print("\nWeekly meal suggestions saved for {}.".format(user_id))
    rate_recipe_ui(
        profile, recommendations, True, data_cache["recipes_df"]
    )
