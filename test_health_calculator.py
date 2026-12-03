"""The legacy Python calculator must match the Backend rules
(values from Backend/src/nutrition/nutrition.calculator.spec.ts)."""

import unittest

from health_calculator import calculate_daily_calorie_target


class HealthCalculatorParityTests(unittest.TestCase):
    def test_matches_backend_mild_loss_example(self):
        r = calculate_daily_calorie_target('male', 30, 180, 80, 'moderate', 'lose_weight_mild')
        self.assertEqual((r['bmr_kcal'], r['tdee_kcal'], r['target_daily_calories']), (1780, 2759, 2509))
        m = r['macro_targets']
        self.assertEqual(m['protein_g'], {'min': 157, 'max': 157})
        self.assertEqual(m['protein_upper_limit_g'], 220)
        self.assertEqual(m['fat_g'], {'min': 56, 'max': 84})
        self.assertEqual(m['carbohydrate_g'], {'min': 282, 'max': 345})

    def test_underweight_gain_uses_15_percent_protein_minimum(self):
        r = calculate_daily_calorie_target('female', 25, 165, 48, 'light', 'gain_weight')
        # ch.86: light = 1.40 (was 1.375 -> 2185 kcal, protein 82 g, carbohydrate max 355 g)
        self.assertEqual(r['target_daily_calories'], 2215)
        self.assertEqual(r['macro_targets']['protein_g'], {'min': 83, 'max': 83})
        self.assertEqual(r['macro_targets']['carbohydrate_g']['max'], 360)

    def test_obese_loss_uses_adjusted_body_weight(self):
        # ch.87, same case as the Backend spec: adjusted 92.4 kg -> 92-139 g protein.
        r = calculate_daily_calorie_target('female', 30, 160, 150, 'sedentary', 'lose_weight')
        m = r['macro_targets']
        self.assertEqual(r['target_daily_calories'], 2565)
        self.assertEqual(m['protein_g'], {'min': 92, 'max': 139})
        # ch.88: upper limit = 2 g/kg adjusted (184.8 g) instead of 35 % of energy (224 g).
        self.assertEqual(m['protein_upper_limit_g'], 185)
        self.assertEqual(m['carbohydrate_g'], {'min': 310, 'max': 417})
        self.assertEqual((m['protein_basis'], m['adjusted_body_weight_kg']), ('adjusted_body_weight', 92.4))
        kept = calculate_daily_calorie_target('female', 30, 160, 150, 'sedentary', 'maintain')
        self.assertEqual(kept['macro_targets']['protein_basis'], 'body_weight')
        self.assertEqual(kept['macro_targets']['protein_upper_limit_g'],
                         round(0.35 * kept['target_daily_calories'] / 4))

    def test_rejects_goals_outside_bmi_category_and_age_range(self):
        with self.assertRaises(ValueError):
            calculate_daily_calorie_target('male', 30, 180, 80, 'moderate', 'lose_weight')
        with self.assertRaises(ValueError):
            calculate_daily_calorie_target('male', 50, 180, 80, 'moderate', 'maintain')

    def test_calorie_floor(self):
        # ch.86: sedentary = 1.40, TDEE 1316, so 1316 - 250 is raised to the floor.
        r = calculate_daily_calorie_target('female', 45, 145, 42, 'sedentary', 'lose_weight_mild')
        self.assertEqual(r['tdee_kcal'], 1316)
        self.assertEqual(r['target_daily_calories'], 1200)
        self.assertTrue(r['calorie_floor_applied'])


if __name__ == '__main__':
    unittest.main()
