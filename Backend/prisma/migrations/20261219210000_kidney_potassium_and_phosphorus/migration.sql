-- Less potassium or phosphorus with kidney disease, when a doctor asked for it
-- (chapter 128): two more allowed values. Stored lists are not changed. The
-- allowed values are those of HEALTH_CONDITIONS in src/nutrition/health-conditions.ts.

ALTER TABLE "app"."health_profiles"
  DROP CONSTRAINT "health_profiles_conditions_check",
  ADD CONSTRAINT "health_profiles_conditions_check"
    CHECK ("conditions" <@ ARRAY[
      'hypertension', 'high_blood_lipids', 'cardiovascular', 'type2_diabetes',
      'iron_deficiency', 'osteoporosis', 'lactose_intolerance', 'chronic_kidney_disease',
      'gout', 'fatty_liver', 'reflux_gastritis', 'kidney_stones', 'calcium_oxalate_stones',
      'uric_acid_stones', 'ckd_stage_1_2', 'ckd_stage_3_5', 'ckd_dialysis',
      'ckd_limit_potassium', 'ckd_limit_phosphorus'
    ]::VARCHAR(32)[]);
