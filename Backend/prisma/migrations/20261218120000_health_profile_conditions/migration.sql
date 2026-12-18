-- Health conditions the person ticked (chapter 122). Existing profiles get an
-- empty list, so nothing changes for them. The allowed values are those of
-- HEALTH_CONDITIONS in src/nutrition/health-conditions.ts.

ALTER TABLE "app"."health_profiles"
  ADD COLUMN "conditions" VARCHAR(32)[] NOT NULL DEFAULT ARRAY[]::VARCHAR(32)[],
  ADD CONSTRAINT "health_profiles_conditions_check"
    CHECK ("conditions" <@ ARRAY[
      'hypertension', 'high_blood_lipids', 'cardiovascular', 'type2_diabetes',
      'iron_deficiency', 'osteoporosis', 'lactose_intolerance', 'chronic_kidney_disease',
      'gout', 'fatty_liver', 'reflux_gastritis', 'kidney_stones'
    ]::VARCHAR(32)[]);
