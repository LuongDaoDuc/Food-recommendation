-- Fibre and sugar of plan items (chapter 98): grams per serving as published
-- by Food.com, shown with the plan as advice only (not plan targets).
-- Nullable: items stored before this migration, and recipes without published
-- grams, have no value. No existing row changes.

ALTER TABLE "app"."meal_plan_items"
  ADD COLUMN "fiber_g" DOUBLE PRECISION,
  ADD COLUMN "sugar_g" DOUBLE PRECISION;

ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_fiber_sugar_check"
  CHECK (("fiber_g" IS NULL OR "fiber_g" >= 0) AND ("sugar_g" IS NULL OR "sugar_g" >= 0));
