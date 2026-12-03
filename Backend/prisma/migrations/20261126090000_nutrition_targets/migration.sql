-- Macro-aware meal planning: nutrient %DV per plan item, the targets used for
-- a plan, two new goals and the 18-45 age range of the target users.

ALTER TABLE "app"."meal_plan_items"
  ADD COLUMN "fat_pdv" DOUBLE PRECISION,
  ADD COLUMN "carbohydrates_pdv" DOUBLE PRECISION,
  ADD COLUMN "saturated_fat_pdv" DOUBLE PRECISION,
  ADD COLUMN "sodium_pdv" DOUBLE PRECISION;

ALTER TABLE "app"."meal_plans"
  ADD COLUMN "nutrition_targets" JSONB;

ALTER TABLE "app"."health_profiles"
  DROP CONSTRAINT "health_profiles_goal_check",
  ADD CONSTRAINT "health_profiles_goal_check"
    CHECK ("goal" IN ('lose_weight', 'lose_weight_mild', 'maintain', 'gain_weight_mild', 'gain_weight')),
  DROP CONSTRAINT "health_profiles_age_check",
  ADD CONSTRAINT "health_profiles_age_check" CHECK ("age" BETWEEN 18 AND 45);
