"""Health calculations for the legacy Python app.

Same rules as the Backend (Backend/src/nutrition/nutrition.calculator.ts,
sources in Report/nguon_tham_khao_calo_dinh_duong.txt):
  - BMI with WHO categories; age 18-45;
  - Mifflin-St Jeor BMR x activity multiplier = TDEE;
  - goal adjustment -500 / -250 / 0 / +250 / +500 kcal, goals allowed by BMI
    category, never below 1200 kcal (female) / 1500 kcal (male);
  - macro ranges: protein = max(g/kg minimum, goal energy share) .. g/kg
    maximum (limit 35 % of energy); obese users losing weight: 1.0-1.5 g/kg
    adjusted body weight, at least 60 g and 10 % (chapter 87), checked up to
    2 g/kg adjusted weight (chapter 88); fat 20-30 %, carbohydrate = the rest
    within 45-65 %; saturated fat < 10 %, sodium < 2000 mg.
The function names and the keys returned before are unchanged; new keys are
added.
"""

import json
import math
from pathlib import Path
from typing import Any, Union


_GENDERS = {"male", "female"}
# Chapter 86: sedentary and light raised to 1.40 (FAO/WHO/UNU 2004), as in the Backend.
_ACTIVITY_MULTIPLIERS = {
    "sedentary": 1.4,
    "light": 1.4,
    "moderate": 1.55,
    "active": 1.725,
    "very_active": 1.9,
}
_GOAL_ADJUSTMENTS = {
    "lose_weight": -500,
    "lose_weight_mild": -250,
    "maintain": 0,
    "gain_weight_mild": 250,
    "gain_weight": 500,
}
ALLOWED_GOALS = {
    "Underweight": ("maintain", "gain_weight_mild", "gain_weight"),
    "Normal": ("lose_weight_mild", "maintain", "gain_weight_mild", "gain_weight"),
    "Overweight": ("lose_weight", "lose_weight_mild", "maintain"),
    "Obese": ("lose_weight", "lose_weight_mild", "maintain"),
}
MIN_AGE, MAX_AGE = 18, 45
MINIMUM_DAILY_CALORIES = {"male": 1500, "female": 1200}
PROTEIN_G_PER_KG = {
    "lose_weight": (1.2, 1.6),
    "lose_weight_mild": (1.2, 1.6),
    "maintain": (0.83, 1.6),
    "gain_weight_mild": (1.2, 1.6),
    "gain_weight": (1.2, 1.6),
}
PROTEIN_MIN_ENERGY_SHARE = {
    "lose_weight": 0.25,
    "lose_weight_mild": 0.25,
    "maintain": 0.10,
    "gain_weight_mild": 0.15,
    "gain_weight": 0.15,
}
# Chapter 87 (as OBESE_LOSS_PROTEIN in the Backend): obese users (BMI >= 30) with a
# loss goal get 1.0-1.5 g/kg adjusted body weight, at least 60 g and 10 % of energy
# (EASO/EFAD/ECPO 2026; adjusted = weight at BMI 25 + 0.33 x the excess).
OBESE_LOSS_PROTEIN = {
    "min_bmi": 30,
    "reference_bmi": 25,
    "excess_share": 0.33,
    "g_per_adjusted_kg": (1.0, 1.5),
    "minimum_g": 60,
    # Chapter 88: the upper limit used to check a plan is also at most 2 g/kg adjusted weight.
    "advise_against_above_g_per_adjusted_kg": 2.0,
}


def adjusted_body_weight_kg(weight_kg: float, height_cm: float) -> float:
    """Adjusted body weight of the EASO/EFAD/ECPO statement (chapter 87)."""
    height_m = height_cm / 100
    reference = OBESE_LOSS_PROTEIN["reference_bmi"] * height_m * height_m
    if weight_kg <= reference:
        return weight_kg
    return reference + OBESE_LOSS_PROTEIN["excess_share"] * (weight_kg - reference)


def _positive_number(value: Any, name: str) -> float:
    """Convert a positive finite number or numeric string, with a clear error."""
    if isinstance(value, bool):
        raise ValueError("{} must be a positive number.".format(name))

    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError("{} must be a valid number.".format(name)) from None

    if not math.isfinite(number) or number <= 0:
        raise ValueError("{} must be a positive finite number.".format(name))
    return number


def _normalize_choice(value: Any, name: str, choices) -> str:
    if not isinstance(value, str):
        raise ValueError("{} must be one of: {}.".format(
            name, ", ".join(sorted(choices))
        ))

    choice = value.strip().lower()
    if choice not in choices:
        raise ValueError("{} must be one of: {}.".format(
            name, ", ".join(sorted(choices))
        ))
    return choice


def _age(value: Any) -> float:
    age = _positive_number(value, "age")
    if not MIN_AGE <= age <= MAX_AGE:
        raise ValueError("age must be from {} to {}.".format(MIN_AGE, MAX_AGE))
    return age


def _bmi(weight_kg: float, height_cm: float) -> float:
    height_m = height_cm / 100
    return weight_kg / (height_m * height_m)


def _bmi_category(bmi: float) -> str:
    if bmi < 18.5:
        return "Underweight"
    if bmi < 25:
        return "Normal"
    if bmi < 30:
        return "Overweight"
    return "Obese"


def _body_fat_category(body_fat_percentage: float, gender: str) -> str:
    # Common adult body-fat ranges; the upper end of each category is inclusive.
    ranges = {
        "male": (5, 13, 17, 24),
        "female": (13, 20, 24, 31),
    }
    essential, athletes, fitness, average = ranges[gender]
    if body_fat_percentage <= essential:
        return "Essential fat"
    if body_fat_percentage <= athletes:
        return "Athletes"
    if body_fat_percentage <= fitness:
        return "Fitness"
    if body_fat_percentage <= average:
        return "Average"
    return "Obese"


def calculate_body_fat(
    gender: str, age: Any, height_cm: Any, weight_kg: Any
) -> dict:
    """Estimate BMI and body-fat percentage using the Deurenberg formula."""
    normalized_gender = _normalize_choice(gender, "gender", _GENDERS)
    age_years = _age(age)
    height = _positive_number(height_cm, "height_cm")
    weight = _positive_number(weight_kg, "weight_kg")

    bmi = _bmi(weight, height)
    gender_offset = -16.2 if normalized_gender == "male" else -5.4
    body_fat_percentage = 1.20 * bmi + 0.23 * age_years + gender_offset

    return {
        "bmi": round(bmi, 2),
        "body_fat_percentage": round(body_fat_percentage, 1),
        "category": _body_fat_category(body_fat_percentage, normalized_gender),
    }


def macro_targets(
    daily_calories: float, goal: str, weight_kg: float, height_cm: float = None
) -> dict:
    """Daily macro ranges in grams (same rules as the Backend).

    Without height_cm the rule before chapter 87 is used.
    """
    adjusted = None
    if height_cm is not None and _GOAL_ADJUSTMENTS[goal] < 0 and (
        _bmi(weight_kg, height_cm) >= OBESE_LOSS_PROTEIN["min_bmi"]
    ):
        adjusted = adjusted_body_weight_kg(weight_kg, height_cm)
    if adjusted is not None:
        per_kg_min, per_kg_max = OBESE_LOSS_PROTEIN["g_per_adjusted_kg"]
        min_g, max_g = per_kg_min * adjusted, per_kg_max * adjusted
        floor_g = max(OBESE_LOSS_PROTEIN["minimum_g"], 0.10 * daily_calories / 4)
    else:
        per_kg_min, per_kg_max = PROTEIN_G_PER_KG[goal]
        min_g, max_g = per_kg_min * weight_kg, per_kg_max * weight_kg
        floor_g = PROTEIN_MIN_ENERGY_SHARE[goal] * daily_calories / 4
    ceiling_g = 0.35 * daily_calories / 4
    protein_min = min(max(min_g, floor_g), ceiling_g)
    protein_max = min(max(max_g, protein_min), ceiling_g)
    upper_g = ceiling_g
    if adjusted is not None:
        upper_g = max(protein_max, min(
            ceiling_g, OBESE_LOSS_PROTEIN["advise_against_above_g_per_adjusted_kg"] * adjusted))
    fat_min, fat_max = 0.20 * daily_calories / 9, 0.30 * daily_calories / 9
    carb_min = max(0.45 * daily_calories, daily_calories - protein_max * 4 - fat_max * 9) / 4
    carb_max = min(0.65 * daily_calories, daily_calories - protein_min * 4 - fat_min * 9) / 4
    return {
        "protein_g": {"min": round(protein_min), "max": round(protein_max)},
        "protein_upper_limit_g": round(upper_g),
        "fat_g": {"min": round(fat_min), "max": round(fat_max)},
        "carbohydrate_g": {"min": round(carb_min), "max": round(carb_max)},
        "saturated_fat_max_g": round(0.10 * daily_calories / 9),
        "sodium_max_mg": 2000,
        "protein_basis": "adjusted_body_weight" if adjusted is not None else "body_weight",
        "adjusted_body_weight_kg": round(adjusted, 1) if adjusted is not None else None,
    }


def calculate_daily_calorie_target(
    gender: str,
    age: Any,
    height_cm: Any,
    weight_kg: Any,
    activity_level: str,
    goal: str,
) -> dict:
    """Calculate BMI, Mifflin-St Jeor BMR, TDEE, target calories and macros.

    Raises ValueError when the goal is not allowed for the BMI category
    (e.g. weight loss when underweight) or the age is outside 18-45.
    """
    normalized_gender = _normalize_choice(gender, "gender", _GENDERS)
    normalized_activity = _normalize_choice(
        activity_level, "activity_level", set(_ACTIVITY_MULTIPLIERS)
    )
    normalized_goal = _normalize_choice(
        goal, "goal", set(_GOAL_ADJUSTMENTS)
    )
    age_years = _age(age)
    height = _positive_number(height_cm, "height_cm")
    weight = _positive_number(weight_kg, "weight_kg")

    bmi = _bmi(weight, height)
    category = _bmi_category(bmi)
    if normalized_goal not in ALLOWED_GOALS[category]:
        raise ValueError("goal '{}' is not available for BMI category {}; choose one of: {}.".format(
            normalized_goal, category, ", ".join(ALLOWED_GOALS[category])
        ))
    gender_offset = 5 if normalized_gender == "male" else -161
    bmr = 10 * weight + 6.25 * height - 5 * age_years + gender_offset
    tdee = bmr * _ACTIVITY_MULTIPLIERS[normalized_activity]
    raw_target = round(tdee + _GOAL_ADJUSTMENTS[normalized_goal])
    floor = MINIMUM_DAILY_CALORIES[normalized_gender]
    target_calories = max(raw_target, floor)

    return {
        "bmi": round(bmi, 2),
        "bmi_category": category,
        "bmr_kcal": round(bmr),
        "tdee_kcal": round(tdee),
        "target_daily_calories": target_calories,
        "goal": normalized_goal,
        "calorie_floor_applied": raw_target < floor,
        "macro_targets": macro_targets(target_calories, normalized_goal, weight, height),
    }


def build_diet_plan(goal: str, target_daily_calories: Any) -> dict:
    """Return a structured diet-plan object suitable for JSON serialization."""
    normalized_goal = _normalize_choice(
        goal, "goal", set(_GOAL_ADJUSTMENTS)
    )
    target = _positive_number(target_daily_calories, "target_daily_calories")
    return {
        "diet_plan": {
            "goal": normalized_goal,
            "target_daily_calories": round(target),
        }
    }


def save_diet_plan(
    goal: str, target_daily_calories: Any, file_path: Union[str, Path]
) -> dict:
    """Save a diet-plan JSON object and return the saved structure.

    Parent directories must already exist. File-system errors are allowed to
    propagate so callers can report failed saves rather than assuming success.
    """
    plan = build_diet_plan(goal, target_daily_calories)
    with Path(file_path).open("w", encoding="utf-8") as json_file:
        json.dump(plan, json_file, indent=2)
        json_file.write("\n")
    return plan


__all__ = [
    "ALLOWED_GOALS",
    "build_diet_plan",
    "calculate_body_fat",
    "calculate_daily_calorie_target",
    "macro_targets",
    "save_diet_plan",
]
