-- Suggested servings of plan items (chapter 108): the portions the planner
-- chose when the plan was made or the dish was swapped. Changing the servings
-- keeps this value, so the plan page can warn on the days whose servings
-- differ from the suggestion and stop warning once they are back.
-- Nullable: items stored before this migration have no value; the API treats
-- their current servings as the suggestion. No existing row changes.

ALTER TABLE "app"."meal_plan_items"
  ADD COLUMN "suggested_servings" DOUBLE PRECISION;

ALTER TABLE "app"."meal_plan_items"
  ADD CONSTRAINT "meal_plan_items_suggested_servings_check"
  CHECK ("suggested_servings" IS NULL OR "suggested_servings" IN (0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2));
