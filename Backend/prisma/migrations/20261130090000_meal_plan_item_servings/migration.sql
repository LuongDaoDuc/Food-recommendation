-- Flexible portions (chapter 52): each plan item is eaten as 0.5, 1, 1.5 or 2
-- Food.com servings. calories and the %DV columns stay per serving; existing
-- items become 1 serving (what they were planned as).

ALTER TABLE "app"."meal_plan_items"
  ADD COLUMN "servings" DOUBLE PRECISION NOT NULL DEFAULT 1;

ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_servings_check" CHECK ("servings" IN (0.5, 1, 1.5, 2));
