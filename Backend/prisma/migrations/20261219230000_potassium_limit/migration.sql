-- The most potassium a day a person's doctor gave (chapter 129), used only with
-- the condition ckd_limit_potassium. NULL = no amount; stored profiles are not
-- changed. The bounds are those of POTASSIUM_LIMIT_MG in src/nutrition/health-conditions.ts.

ALTER TABLE "app"."health_profiles"
  ADD COLUMN "potassium_limit_mg" INTEGER,
  ADD CONSTRAINT "health_profiles_potassium_limit_mg_check"
    CHECK ("potassium_limit_mg" BETWEEN 1000 AND 5000);
