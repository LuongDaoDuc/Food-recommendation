-- Type of kidney stone (chapter 127): one more allowed value. Stored lists are
-- not changed. The allowed values are those of HEALTH_CONDITIONS in
-- src/nutrition/health-conditions.ts.

ALTER TABLE "app"."health_profiles"
  DROP CONSTRAINT "health_profiles_conditions_check",
  ADD CONSTRAINT "health_profiles_conditions_check"
    CHECK ("conditions" <@ ARRAY[
      'hypertension', 'high_blood_lipids', 'cardiovascular', 'type2_diabetes',
      'iron_deficiency', 'osteoporosis', 'lactose_intolerance', 'chronic_kidney_disease',
      'gout', 'fatty_liver', 'reflux_gastritis', 'kidney_stones', 'calcium_oxalate_stones'
    ]::VARCHAR(32)[]);
